import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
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
