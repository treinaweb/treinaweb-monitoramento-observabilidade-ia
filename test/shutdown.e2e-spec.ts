import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { once } from 'node:events';
import { Agent, get, type Server } from 'node:http';
import { connect } from 'node:net';
import { Client } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { MetricsServer } from './../src/metrics/metrics-server.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { PasswordHasher } from './../src/users/password-hasher.js';

const EMAIL = 'ana@teste.com';
const PASSWORD = 'senha-forte-123';

// Spec runtime-environment, requisito "Encerramento gracioso". O app.close()
// é o que o NestJS executa ao receber SIGTERM com enableShutdownHooks().
describe('Encerramento gracioso (e2e)', () => {
  let app: INestApplication<App>;
  let closed = false;

  // Segura o login entre a verificação da senha e a gravação do refresh
  // token, para o encerramento começar com a requisição em andamento.
  let reachedVerify: () => void;
  let releaseVerify: () => void;
  const inVerify = new Promise<void>((resolve) => (reachedVerify = resolve));
  const gate = new Promise<void>((resolve) => (releaseVerify = resolve));

  beforeAll(async () => {
    const real = new PasswordHasher();
    const hasher = {
      hash: (password: string) => real.hash(password),
      verify: async (hash: string, password: string) => {
        const ok = await real.verify(hash, password);
        reachedVerify();
        await gate;
        return ok;
      },
    };

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();

    app = moduleFixture.createNestApplication<INestApplication<App>>();
    await app.listen(0);

    const prisma = app.get(PrismaService);
    await prisma.ticket.deleteMany();
    await prisma.category.deleteMany();
    await prisma.user.deleteMany();
    await request(app.getHttpServer())
      .post('/users')
      .send({ name: 'Ana', email: EMAIL, password: PASSWORD })
      .expect(201);
  });

  afterAll(async () => {
    if (!closed) await app.close();
  });

  // Observação: o Prisma reconecta sozinho se uma consulta chega depois do
  // $disconnect(), então fechar o pool cedo demais não derruba o login: o efeito
  // é um pool reaberto que nunca fecha. Por isso o teste também verifica a
  // ordem: o pool só fecha depois que o servidor terminou de enviar a resposta
  // em andamento (registrado no próprio servidor, não no cliente, cuja
  // callback pode rodar depois do fechamento por ser o mesmo processo).
  it('Requisição em andamento durante o encerramento termina com 200', async () => {
    const events: string[] = [];
    (app.getHttpServer() as Server).on('request', (_req, res) =>
      res.on('finish', () => events.push('response')),
    );
    const prisma = app.get(PrismaService);
    const disconnect = prisma.$disconnect.bind(prisma);
    const disconnectSpy = jest
      .spyOn(prisma, '$disconnect')
      .mockImplementation(async () => {
        events.push('disconnect');
        await disconnect();
      });

    const response = request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: EMAIL, password: PASSWORD })
      .then((res) => res);

    await inVerify;
    const closing = app.close().then(() => (closed = true));
    // Dá tempo para os hooks de encerramento rodarem antes de liberar o login.
    await new Promise((resolve) => setTimeout(resolve, 200));
    releaseVerify();

    const res = await response;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    await expect(closing).resolves.toBe(true);
    expect(events).toEqual(['response', 'disconnect']);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });
});

const createApp = async () => {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  await app.listen(0);
  return app;
};

describe('Encerramento do banco (e2e)', () => {
  it('Conexões com o banco encerradas', async () => {
    const name = `treinadesk-encerramento-${process.pid}`;
    const original = process.env.DATABASE_URL!;
    const url = new URL(original);
    url.searchParams.set('application_name', name);
    const observer = new Client({ connectionString: original });
    await observer.connect();
    const connections = async () => {
      const { rows } = await observer.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM pg_stat_activity WHERE application_name = $1',
        [name],
      );
      return rows[0].total;
    };

    try {
      process.env.DATABASE_URL = url.toString();
      const app = await createApp();
      const prisma = app.get(PrismaService);
      await Promise.all([prisma.user.count(), prisma.ticket.count()]);
      expect(await connections()).toBeGreaterThan(0);

      await app.close();

      // O Postgres remove a conexão encerrada pouco depois.
      const deadline = Date.now() + 2000;
      while ((await connections()) > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(await connections()).toBe(0);
    } finally {
      process.env.DATABASE_URL = original;
      await observer.end();
    }
  });
});

// Spec application-metrics, "Métricas legíveis durante o encerramento".
describe('Encerramento da porta de métricas (e2e)', () => {
  it('Encerramento com a porta de métricas em uso: conexão mantida não atrasa', async () => {
    const app = await createApp();
    const port = await app.get(MetricsServer).listen(0);
    // Conexão keep-alive ociosa, como a do coletor.
    const agent = new Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      get({ port, path: '/metrics', agent }, (res) => {
        res.resume();
        res.on('end', resolve);
      }).on('error', reject);
    });

    // E outra aberta sem enviar a requisição: o close() sozinho a esperaria.
    const silent = connect(port, '127.0.0.1');
    await once(silent, 'connect');
    await new Promise((resolve) => setTimeout(resolve, 50));

    const start = Date.now();
    await app.close();

    expect(Date.now() - start).toBeLessThan(2000);
    await expect(fetch(`http://127.0.0.1:${port}/metrics`)).rejects.toThrow();
    agent.destroy();
    silent.destroy();
  });

  it('sem porta de métricas aberta, o encerramento é o mesmo', async () => {
    const app = await createApp();

    await expect(app.close()).resolves.toBeUndefined();
  });

  it('Leitura com requisição em drenagem', async () => {
    let reachedVerify!: () => void;
    let releaseVerify!: () => void;
    const inVerify = new Promise<void>((resolve) => (reachedVerify = resolve));
    const gate = new Promise<void>((resolve) => (releaseVerify = resolve));
    const real = new PasswordHasher();
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PasswordHasher)
      .useValue({
        hash: (password: string) => real.hash(password),
        verify: async () => {
          reachedVerify();
          await gate;
          return false;
        },
      })
      .compile();
    const app = moduleFixture.createNestApplication<INestApplication<App>>();
    await app.listen(0);
    const port = await app.get(MetricsServer).listen(0);
    const read = () => fetch(`http://127.0.0.1:${port}/metrics`);

    const response = request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'ninguem@teste.com', password: PASSWORD })
      .then((res) => res);
    await inVerify;
    const closing = app.close();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect((await read()).status).toBe(200);

    releaseVerify();
    expect((await response).status).toBe(401);
    await closing;
    await expect(read()).rejects.toThrow();
  });
});
