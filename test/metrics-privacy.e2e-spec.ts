import { hashRefreshToken } from './../src/auth/refresh-token.js';
import { Role } from './../src/generated/prisma/client.js';
import { PasswordHasher } from './../src/users/password-hasher.js';
import {
  cleanDatabase,
  createLoggedApp,
  LoggedApp,
  requestIdOf,
} from './support/log-capture.js';
import { Metrics, openMetrics, waitFor } from './support/metrics.js';

const DURATION_COUNT = 'http_request_duration_seconds_count';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// Um valor único por campo: se aparecer em qualquer lugar, é vazamento.
const SECRETS = {
  name: 'Nome-Zq1',
  email: 'email-zq2@teste.com',
  password: 'senha-Zq3-forte',
  wrongPassword: 'senha-Zq4-errada',
  category: 'Categoria-Zq5',
  title: 'Titulo-Zq6 do ticket',
  description: 'Descricao-Zq7 do ticket',
  comment: 'Comentario-Zq8',
  query: 'query-Zq9',
  path: 'caminho-Zq10',
  forwarded: '203.0.113.77',
  requestId: 'requisicao-Zq11',
  userAgent: 'agente-Zq12',
  badToken: 'token-Zq13-invalido',
  unknownEmail: 'desconhecido-zq14@teste.com',
};

// Spec application-metrics, "Dados proibidos nas métricas".
describe('Privacidade das métricas (e2e)', () => {
  let t: LoggedApp;
  let metrics: Metrics;

  beforeAll(async () => {
    t = await createLoggedApp({ level: 'fatal' });
    metrics = await openMetrics(t);
    await cleanDatabase(t.prisma);
  });

  afterAll(async () => {
    await cleanDatabase(t.prisma);
    await t.app.close();
  });

  it('Fluxo completo sem dados proibidos', async () => {
    const hasher = t.app.get(PasswordHasher);
    const passwordHash = await hasher.hash(SECRETS.password);
    for (const [key, role] of [
      ['admin', Role.ADMIN],
      ['suporte', Role.SUPPORT],
    ] as const) {
      await t.prisma.user.create({
        data: {
          name: SECRETS.name,
          email: `${key}-${SECRETS.email}`,
          passwordHash,
          role,
        },
      });
    }
    const requestIds: string[] = [];
    const tokens: string[] = [];
    const before = await metrics.read();
    let sent = 0;

    const send = async (
      method: 'get' | 'post' | 'patch',
      path: string,
      status: number,
      body?: object,
      token?: string,
    ) => {
      let req = t
        .http()
        [method](`${path}?q=${SECRETS.query}`)
        .set('X-Forwarded-For', SECRETS.forwarded)
        .set('User-Agent', SECRETS.userAgent);
      if (token) req = req.set('Authorization', `Bearer ${token}`);
      const res = await req.send(body);
      expect({ path, status: res.status }).toEqual({ path, status });
      requestIds.push(requestIdOf(res));
      sent++;
      return res;
    };
    const { email, password } = SECRETS;
    const login = async (address: string) => {
      const { body } = await send('post', '/auth/login', 200, {
        email: address,
        password,
      });
      tokens.push(body.accessToken, body.refreshToken);
      tokens.push(hashRefreshToken(body.refreshToken));
      return body as { accessToken: string; refreshToken: string };
    };

    await send('post', '/users', 201, { name: SECRETS.name, email, password });
    await send('post', '/users', 409, { name: SECRETS.name, email, password });
    await send('post', '/auth/login', 401, {
      email,
      password: SECRETS.wrongPassword,
    });
    await send('post', '/auth/login', 401, {
      email: SECRETS.unknownEmail,
      password,
    });
    const customer = await login(email);
    const admin = await login(`admin-${email}`);
    const support = await login(`suporte-${email}`);
    const refreshed = await send('post', '/auth/refresh', 200, {
      refreshToken: customer.refreshToken,
    });
    tokens.push(refreshed.body.accessToken, refreshed.body.refreshToken);
    await send('post', '/auth/refresh', 401, {
      refreshToken: customer.refreshToken,
    });

    const category = await send(
      'post',
      '/categories',
      201,
      { name: SECRETS.category },
      admin.accessToken,
    );
    await send(
      'patch',
      `/categories/${category.body.id}`,
      200,
      { name: `${SECRETS.category}-b` },
      admin.accessToken,
    );
    const ticket = await send(
      'post',
      '/tickets',
      201,
      {
        title: SECRETS.title,
        description: SECRETS.description,
        priority: 'LOW',
        categoryId: category.body.id,
      },
      customer.accessToken,
    );
    const path = `/tickets/${ticket.body.id}`;
    await send('patch', `${path}/assign`, 200, {}, support.accessToken);
    await send(
      'post',
      `${path}/comments`,
      201,
      { body: SECRETS.comment },
      support.accessToken,
    );
    await send('get', path, 200, undefined, customer.accessToken);
    await send(
      'patch',
      `${path}/status`,
      200,
      { status: 'RESOLVED' },
      support.accessToken,
    );
    await send(
      'patch',
      `${path}/status`,
      200,
      { status: 'CLOSED' },
      customer.accessToken,
    );
    await send(
      'post',
      `${path}/comments`,
      422,
      { body: SECRETS.comment },
      customer.accessToken,
    );
    await send('get', '/tickets', 401, undefined, SECRETS.badToken);
    await send('get', `/${SECRETS.path}`, 404);
    await t.http().get('/health/live').set('X-Request-Id', SECRETS.requestId);

    let after = before;
    await waitFor(async () => {
      after = await metrics.read();
      return after.since(before, DURATION_COUNT) >= sent;
    }, 'Nem todas as requisições foram contadas');

    const users = await t.prisma.user.findMany();
    const forbidden = [
      ...Object.values(SECRETS),
      ...tokens,
      ...requestIds,
      ...users.flatMap((user) => [user.id, user.email, user.passwordHash]),
      ticket.body.id as string,
      category.body.id as string,
    ];
    const output = after.text.toLowerCase();

    // O fluxo foi contado: a ausência não é por falta de métricas.
    expect(after.since(before, 'treinadesk_ticket_close_seconds_count')).toBe(
      1,
    );
    expect(after.since(before, DURATION_COUNT)).toBe(sent);
    for (const value of forbidden) {
      expect({ value, leaked: output.includes(value.toLowerCase()) }).toEqual({
        value,
        leaked: false,
      });
    }
    expect(UUID.exec(after.text)).toBeNull();
    expect(after.text).not.toContain('@');
  });

  it('Entradas arbitrárias não criam séries', async () => {
    const before = await metrics.read();

    for (let i = 0; i < 50; i++) {
      await t.http().get(`/nao-existe-${i}/${i}`).expect(404);
    }

    let after = before;
    await waitFor(async () => {
      after = await metrics.read();
      return after.since(before, DURATION_COUNT) === 50;
    }, 'Nem todas as requisições foram contadas');
    expect(
      after.find(DURATION_COUNT).length - before.find(DURATION_COUNT).length,
    ).toBeLessThanOrEqual(1);
  });
});
