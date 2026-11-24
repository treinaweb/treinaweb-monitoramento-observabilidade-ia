import { hashRefreshToken } from './../src/auth/refresh-token.js';
import { Role } from './../src/generated/prisma/client.js';
import { PasswordHasher } from './../src/users/password-hasher.js';
import {
  cleanDatabase,
  createLoggedApp,
  LoggedApp,
  requestIdOf,
} from './support/log-capture.js';

type Session = { accessToken: string; refreshToken: string };

// Um valor único por campo: se aparecer em qualquer linha, é vazamento.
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
  cookie: 'cookie-Zq10',
  forwarded: '203.0.113.77',
  unknownEmail: 'desconhecido-zq11@teste.com',
  badToken: 'token-Zq12-invalido',
  malformed: 'corpo-Zq13',
};

// Spec structured-logging, "Dados proibidos nos logs".
describe('Privacidade dos logs (e2e)', () => {
  let t: LoggedApp;

  beforeAll(async () => {
    t = await createLoggedApp({ level: 'trace' });
    await cleanDatabase(t.prisma);
  });

  afterAll(async () => {
    await cleanDatabase(t.prisma);
    await t.app.close();
  });

  it('Fluxo completo sem dados proibidos, com LOG_LEVEL=trace', async () => {
    const category = await t.prisma.category.create({
      data: { name: SECRETS.category },
    });
    const admin = await t.prisma.user.create({
      data: {
        name: SECRETS.name,
        email: 'admin-zq14@teste.com',
        passwordHash: await t.app.get(PasswordHasher).hash(SECRETS.password),
        role: Role.ADMIN,
      },
    });
    t.clear();
    const requestIds: string[] = [];
    const sessions: Session[] = [];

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
        .set('Cookie', `sessao=${SECRETS.cookie}`)
        .set('X-Forwarded-For', SECRETS.forwarded);
      if (token) req = req.set('Authorization', `Bearer ${token}`);
      const res = await req.send(body);
      expect(res.status).toBe(status);
      requestIds.push(requestIdOf(res));
      return res;
    };
    const { email, password } = SECRETS;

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
    await send('post', '/auth/login', 400, {
      email,
      password,
      extra: password,
    });

    const login = await send('post', '/auth/login', 200, { email, password });
    sessions.push(login.body as Session);
    const refresh = await send('post', '/auth/refresh', 200, {
      refreshToken: sessions[0].refreshToken,
    });
    sessions.push(refresh.body as Session);
    const token = sessions[1].accessToken;

    const ticket = await send(
      'post',
      '/tickets',
      400,
      { title: SECRETS.title },
      token,
    ).then(() =>
      t
        .http()
        .post('/tickets')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: SECRETS.title,
          description: SECRETS.description,
          priority: 'LOW',
          categoryId: category.id,
        })
        .expect(201),
    );
    requestIds.push(requestIdOf(ticket));
    const ticketPath = `/tickets/${ticket.body.id}`;
    const comment = await t
      .http()
      .post(`${ticketPath}/comments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ body: SECRETS.comment })
      .expect(201);
    requestIds.push(requestIdOf(comment));
    const detail = await t
      .http()
      .get(ticketPath)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    requestIds.push(requestIdOf(detail));

    const adminLogin = await send('post', '/auth/login', 200, {
      email: admin.email,
      password,
    });
    sessions.push(adminLogin.body as Session);
    await send(
      'patch',
      `/categories/${category.id}`,
      200,
      { name: `${SECRETS.category}-b` },
      sessions[2].accessToken,
    );

    await send(
      'post',
      '/auth/logout',
      204,
      { refreshToken: sessions[1].refreshToken },
      token,
    );
    await send('post', '/auth/refresh', 401, {
      refreshToken: sessions[0].refreshToken,
    });
    await send('get', '/tickets', 401, undefined, SECRETS.badToken);
    await send('get', `/${SECRETS.query}`, 404);
    const malformed = await t
      .http()
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send(`{"password": ${SECRETS.malformed}`)
      .expect(400);
    requestIds.push(requestIdOf(malformed));
    // Corpo acima do limite: o erro do body parser não é uma HttpException.
    const tooLarge = await t
      .http()
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ password: password.repeat(20000) }));
    expect(tooLarge.status).toBe(413);
    requestIds.push(requestIdOf(tooLarge));

    await Promise.all(requestIds.map((id) => t.requestLine(id)));
    const hashes = (
      await t.prisma.user.findMany({ select: { passwordHash: true } })
    ).map((user) => user.passwordHash);
    const forbidden = [
      ...Object.values(SECRETS),
      'admin-zq14',
      ...hashes,
      ...sessions.flatMap((session) => [
        session.accessToken,
        session.accessToken.split('.')[2],
        session.refreshToken,
        hashRefreshToken(session.refreshToken),
      ]),
    ];
    const output = t.raw.join('').toLowerCase();

    // O fluxo gerou registros: a ausência não é por falta de log.
    expect(t.lines().filter((line) => line.event).length).toBeGreaterThan(8);
    for (const value of forbidden) {
      expect({ value, leaked: output.includes(value.toLowerCase()) }).toEqual({
        value,
        leaked: false,
      });
    }
  });
});
