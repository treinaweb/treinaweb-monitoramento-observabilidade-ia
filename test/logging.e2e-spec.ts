import type { Server } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { CategoriesService } from './../src/categories/categories.service.js';
import { Role } from './../src/generated/prisma/client.js';
import { PasswordHasher } from './../src/users/password-hasher.js';
import {
  cleanDatabase,
  createLoggedApp,
  isRequestLine,
  LoggedApp,
  requestIdOf,
} from './support/log-capture.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PASSWORD = 'senha-forte-123';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Spec structured-logging: identificador, linha por requisição e erros.
describe('Logs de requisição (e2e)', () => {
  let t: LoggedApp;
  let userId: string;
  let token: string;
  let categoryId: string;

  const bearer = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createLoggedApp();
    await cleanDatabase(t.prisma);
    const signUp = await t
      .http()
      .post('/users')
      .send({ name: 'Ana', email: 'ana@teste.com', password: PASSWORD })
      .expect(201);
    userId = signUp.body.id;
    const login = await t
      .http()
      .post('/auth/login')
      .send({ email: 'ana@teste.com', password: PASSWORD })
      .expect(200);
    token = login.body.accessToken;
    const category = await t.prisma.category.create({
      data: { name: 'Financeiro' },
    });
    categoryId = category.id;
  });

  beforeEach(() => t.clear());

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await cleanDatabase(t.prisma);
    await t.app.close();
  });

  describe('Identificador de requisição', () => {
    it('Identificador gerado: UUID na resposta', async () => {
      const res = await t.http().get('/health/live').expect(200);

      expect(requestIdOf(res)).toMatch(UUID);
    });

    it('Identificador recebido: mantido na resposta e no registro', async () => {
      const res = await t
        .http()
        .get('/tickets')
        .set('X-Request-Id', 'aula-01.teste_A');

      expect(requestIdOf(res)).toBe('aula-01.teste_A');
      expect((await t.requestLine('aula-01.teste_A')).requestId).toBe(
        'aula-01.teste_A',
      );
    });

    it('aceita 64 caracteres', async () => {
      const id = 'a'.repeat(64);
      const res = await t.http().get('/tickets').set('X-Request-Id', id);

      expect(requestIdOf(res)).toBe(id);
    });

    it.each(['b'.repeat(65), 'com espaco unico', 'a/b', ''])(
      'Identificador inválido (%j): UUID, e o valor não aparece',
      async (id) => {
        const res = await t.http().get('/tickets').set('X-Request-Id', id);

        expect(requestIdOf(res)).toMatch(UUID);
        await t.requestLine(requestIdOf(res));
        if (id) expect(t.raw.join('')).not.toContain(id);
      },
    );
  });

  describe('Registro de cada requisição', () => {
    it('Requisição autenticada: template da rota, sem a query string', async () => {
      const ticket = await t.prisma.ticket.create({
        data: {
          title: 'Um ticket',
          description: 'Descrição do ticket',
          priority: 'LOW',
          customerId: userId,
          categoryId,
        },
      });

      const res = await t
        .http()
        .get(`/tickets/${ticket.id}?x=segredo`)
        .set(bearer())
        .set('User-Agent', 'agente-teste/1.0')
        .expect(200);

      const line = await t.requestLine(requestIdOf(res));
      expect(line).toEqual({
        time: expect.any(String),
        level: 'info',
        instance: expect.any(String),
        context: 'HTTP',
        msg: 'request completed',
        requestId: requestIdOf(res),
        method: 'GET',
        route: '/tickets/:id',
        status: 200,
        durationMs: expect.any(Number),
        userAgent: 'agente-teste/1.0',
        userId,
        role: Role.CUSTOMER,
      });
      expect(t.raw.join('')).not.toContain('segredo');
      await t.prisma.ticket.deleteMany();
    });

    it('userAgent: cortado em 200 caracteres e ausente se não enviado', async () => {
      const long = await t.http().get('/').set('User-Agent', 'u'.repeat(300));
      const none = await t.http().get('/').unset('User-Agent');

      expect((await t.requestLine(requestIdOf(long))).userAgent).toBe(
        'u'.repeat(200),
      );
      expect(await t.requestLine(requestIdOf(none))).not.toHaveProperty(
        'userAgent',
      );
    });

    it('Recusa por falta de token: 401 com a rota e sem userId', async () => {
      const res = await t.http().get('/tickets').expect(401);

      const line = await t.requestLine(requestIdOf(res));
      expect(line).toMatchObject({ route: '/tickets', status: 401 });
      expect(line).not.toHaveProperty('userId');
    });

    it('Recusa por papel: 403 com o userId', async () => {
      const res = await t.http().get('/users').set(bearer()).expect(403);

      expect(await t.requestLine(requestIdOf(res))).toMatchObject({
        route: '/users',
        status: 403,
        userId,
      });
    });

    it('Rota inexistente: unmatched, sem a URL', async () => {
      const res = await t.http().get('/nao-existe/123').expect(404);

      expect(await t.requestLine(requestIdOf(res))).toMatchObject({
        route: 'unmatched',
        status: 404,
      });
      expect(t.raw.join('')).not.toContain('/nao-existe');
    });

    it('JSON malformado: 400 registrado, sem o corpo', async () => {
      const res = await t
        .http()
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"password": corpo-unico')
        .expect(400);

      expect(await t.requestLine(requestIdOf(res))).toMatchObject({
        method: 'POST',
        route: 'unmatched',
        status: 400,
      });
      expect(t.raw.join('')).not.toContain('corpo-unico');
    });

    it('Documentação: /docs-json registrada', async () => {
      const res = await t.http().get('/docs-json').expect(200);

      expect(await t.requestLine(requestIdOf(res))).toMatchObject({
        route: '/docs-json',
        status: 200,
      });
    });

    it('requisições concluídas não têm o campo aborted', async () => {
      const res = await t.http().get('/').set(bearer());

      expect(await t.requestLine(requestIdOf(res))).not.toHaveProperty(
        'aborted',
      );
    });

    it('Token inválido: o valor não aparece em nenhum registro', async () => {
      const res = await t
        .http()
        .get('/tickets')
        .set('Authorization', 'Bearer valor-unico-123')
        .expect(401);

      await t.requestLine(requestIdOf(res));
      expect(t.raw.join('')).not.toContain('valor-unico-123');
    });
  });

  describe('Nível do registro de requisição', () => {
    it('Sucesso: info', async () => {
      const res = await t
        .http()
        .post('/users')
        .send({ name: 'Bia', email: 'bia@teste.com', password: PASSWORD })
        .expect(201);

      expect((await t.requestLine(requestIdOf(res))).level).toBe('info');
    });

    it('Erro do cliente: warn', async () => {
      const res = await t
        .http()
        .post('/tickets')
        .set(bearer())
        .send({
          title: 'Título válido',
          description: 'Descrição válida do ticket',
          priority: 'LOW',
          categoryId: MISSING_ID,
        })
        .expect(422);

      expect((await t.requestLine(requestIdOf(res))).level).toBe('warn');
    });

    it('Sonda com sucesso: nenhum registro no nível padrão', async () => {
      await t.http().get('/health/live').expect(200);
      await t.http().get('/health/ready').expect(200);
      await pause(100);

      expect(t.raw).toEqual([]);
    });

    it('Sonda com falha: 503 em nível error', async () => {
      jest
        .spyOn(t.prisma, '$queryRaw')
        .mockRejectedValue(new Error('fora do ar') as never);

      const res = await t.http().get('/health/ready').expect(503);

      expect(await t.requestLine(requestIdOf(res))).toMatchObject({
        route: '/health/ready',
        status: 503,
        level: 'error',
      });
    });
  });
});

describe('Nível de log configurável (e2e)', () => {
  it('Nível mais restrito: com warn, uma resposta 200 não gera registro', async () => {
    const t = await createLoggedApp({ level: 'warn' });
    try {
      await t.http().get('/docs-json').expect(200);
      await pause(100);

      expect(t.raw).toEqual([]);
    } finally {
      await t.app.close();
    }
  });

  it('com debug, as sondas com sucesso aparecem em debug', async () => {
    const t = await createLoggedApp({ level: 'debug' });
    try {
      const res = await t.http().get('/health/live').expect(200);

      expect(await t.requestLine(requestIdOf(res))).toMatchObject({
        level: 'debug',
        route: '/health/live',
      });
    } finally {
      await t.app.close();
    }
  });
});

describe('Registro de erros não tratados (e2e)', () => {
  const SECRET = '$argon2id$segredo-do-banco';

  async function failWith(error: Error) {
    const t = await createLoggedApp({
      configure: (builder) =>
        builder.overrideProvider(CategoriesService).useValue({
          findAll: () => Promise.reject(error),
        }),
    });
    await cleanDatabase(t.prisma);
    await t
      .http()
      .post('/users')
      .send({ name: 'Ana', email: 'ana@teste.com', password: PASSWORD })
      .expect(201);
    const login = await t
      .http()
      .post('/auth/login')
      .send({ email: 'ana@teste.com', password: PASSWORD })
      .expect(200);
    const res = await t
      .http()
      .get('/categories')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    const lines = await t.linesOf(requestIdOf(res));
    await cleanDatabase(t.prisma);
    await t.app.close();
    return { res, lines, raw: t.raw.join('') };
  }

  it('Erro inesperado: 500 sem detalhes, registro com err e requestId', async () => {
    const { res, lines } = await failWith(new TypeError('detalhe-interno'));

    expect(res.status).toBe(500);
    expect(res.text).not.toContain('detalhe-interno');
    expect(lines.find((line) => line.err)).toMatchObject({
      level: 'error',
      requestId: requestIdOf(res),
      context: 'ExceptionsHandler',
      err: {
        type: 'TypeError',
        stack: expect.stringContaining('detalhe-interno'),
      },
    });
    // Nível do registro de requisição, cenário "Erro do servidor".
    expect(lines.find(isRequestLine)).toMatchObject({
      status: 500,
      level: 'error',
    });
  });

  it('Erro do acesso a dados: sem os argumentos da consulta', async () => {
    const error = new Error(`Invalid invocation:\n passwordHash: "${SECRET}"`);
    error.name = 'PrismaClientValidationError';

    const { lines, raw } = await failWith(error);

    expect(lines.find((line) => line.err)).toMatchObject({
      err: {
        type: 'PrismaClientValidationError',
        stack: expect.stringMatching(/^\s+at /),
      },
    });
    expect(raw).not.toContain(SECRET);
  });
});

describe('Requisição cancelada pelo cliente (e2e)', () => {
  it('Cliente desiste: um registro warn, aborted, sem status', async () => {
    let reachedVerify: () => void;
    let releaseVerify: () => void;
    const inVerify = new Promise<void>((resolve) => (reachedVerify = resolve));
    const gate = new Promise<void>((resolve) => (releaseVerify = resolve));
    const t = await createLoggedApp({
      configure: (builder) =>
        builder.overrideProvider(PasswordHasher).useValue({
          hash: () => Promise.resolve('hash-de-teste'),
          verify: async () => {
            reachedVerify();
            await gate;
            return false;
          },
        }),
    });
    try {
      const { port } = (
        t.app.getHttpServer() as Server
      ).address() as AddressInfo;
      const body = JSON.stringify({ email: 'x@teste.com', password: PASSWORD });
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => undefined);
      socket.write(
        'POST /auth/login HTTP/1.1\r\nHost: localhost\r\n' +
          'X-Request-Id: cancelada-1\r\nContent-Type: application/json\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
      await inVerify;
      socket.destroy();

      const line = await t.requestLine('cancelada-1');
      releaseVerify!();
      await pause(100);

      expect(line).toMatchObject({
        level: 'warn',
        aborted: true,
        msg: 'request aborted',
        route: '/auth/login',
      });
      expect(line).not.toHaveProperty('status');
      expect(
        t
          .lines()
          .filter((l) => l.requestId === 'cancelada-1' && isRequestLine(l)),
      ).toHaveLength(1);
    } finally {
      releaseVerify!();
      await t.app.close();
    }
  });
});
