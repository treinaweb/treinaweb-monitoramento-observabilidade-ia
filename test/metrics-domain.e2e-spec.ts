import { Role } from './../src/generated/prisma/client.js';
import { PasswordHasher } from './../src/users/password-hasher.js';
import {
  cleanDatabase,
  createLoggedApp,
  LoggedApp,
} from './support/log-capture.js';
import { Metrics, openMetrics, Snapshot } from './support/metrics.js';

const PASSWORD = 'senha-forte-123';

type Method = 'get' | 'post' | 'patch';
type Session = { accessToken: string; refreshToken: string };

// Spec application-metrics: contadores de domínio e tempos do ticket. Com
// LOG_LEVEL=error ("Log restrito"): a contagem não depende do nível.
describe('Métricas de domínio (e2e)', () => {
  let t: LoggedApp;
  let metrics: Metrics;
  let before: Snapshot;
  let categoryId: string;
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const call = async (
    method: Method,
    path: string,
    options: { as?: string; body?: object; expect: number },
  ) => {
    let req = t.http()[method](path);
    if (options.as)
      req = req.set('Authorization', `Bearer ${tokens[options.as]}`);
    const res = await req.send(options.body);
    expect(res.status).toBe(options.expect);
    return res;
  };

  const login = async (key: string): Promise<Session> =>
    (
      await call('post', '/auth/login', {
        body: { email: `${key}@teste.com`, password: PASSWORD },
        expect: 200,
      })
    ).body as Session;

  // Aumento de cada série de contador desde o início do teste, sem as que não
  // mudaram.
  const increases = async () => {
    const after = await metrics.read();
    const changed: Record<string, number> = {};
    for (const { name, labels } of after.series) {
      if (!/^treinadesk_.*_total$/.test(name)) continue;
      const delta = after.since(before, name, labels);
      const key = `${name.slice('treinadesk_'.length, -'_total'.length)} ${Object.values(labels).join(' ')}`;
      if (delta) changed[key.trim()] = delta;
    }
    return changed;
  };

  const newTicket = (
    status: 'OPEN' | 'IN_PROGRESS' | 'WAITING_CUSTOMER' | 'RESOLVED',
    assignee?: string,
    ageSeconds = 0,
  ) =>
    t.prisma.ticket.create({
      data: {
        title: 'Título do ticket',
        description: 'Descrição do ticket',
        priority: 'LOW',
        status,
        customerId: ids.ana,
        categoryId,
        assigneeId: assignee ? ids[assignee] : null,
        createdAt: new Date(Date.now() - ageSeconds * 1000),
      },
    });

  beforeAll(async () => {
    t = await createLoggedApp({ level: 'error' });
    metrics = await openMetrics(t);
    await cleanDatabase(t.prisma);
    for (const [key, role] of [
      ['ana', Role.CUSTOMER],
      ['bia', Role.SUPPORT],
      ['carla', Role.SUPPORT],
      ['diego', Role.ADMIN],
    ] as const) {
      const user = await t.prisma.user.create({
        data: {
          name: key,
          email: `${key}@teste.com`,
          passwordHash: await t.app.get(PasswordHasher).hash(PASSWORD),
          role,
        },
      });
      ids[key] = user.id;
      tokens[key] = (await login(key)).accessToken;
    }
    const category = await t.prisma.category.create({
      data: { name: 'Financeiro' },
    });
    categoryId = category.id;
  });

  beforeEach(async () => {
    before = await metrics.read();
  });

  afterAll(async () => {
    await cleanDatabase(t.prisma);
    await t.app.close();
  });

  describe('Contadores de autenticação', () => {
    it('Login válido e senha errada', async () => {
      await login('ana');
      await call('post', '/auth/login', {
        body: { email: 'ana@teste.com', password: 'senha-errada-000' },
        expect: 401,
      });

      expect(await increases()).toEqual({
        'login_attempts succeeded': 1,
        'login_attempts wrong_password': 1,
      });
    });

    it('Conta inexistente', async () => {
      await call('post', '/auth/login', {
        body: { email: 'ninguem@teste.com', password: PASSWORD },
        expect: 401,
      });

      expect(await increases()).toEqual({
        'login_attempts unknown_account': 1,
      });
    });

    it('Reutilização de refresh token', async () => {
      const { refreshToken } = await login('ana');
      const body = { refreshToken };
      await call('post', '/auth/refresh', { body, expect: 200 });
      await call('post', '/auth/refresh', { body, expect: 401 });

      expect(await increases()).toEqual({
        'login_attempts succeeded': 1,
        'refresh_attempts succeeded': 1,
        'refresh_attempts reused': 1,
      });
    });

    it('token desconhecido e expirado', async () => {
      const { refreshToken } = await login('ana');
      await t.prisma.refreshToken.updateMany({
        data: { expiresAt: new Date(0) },
      });
      await call('post', '/auth/refresh', {
        body: { refreshToken },
        expect: 401,
      });
      await call('post', '/auth/refresh', {
        body: { refreshToken: 'nunca-emitido' },
        expect: 401,
      });

      expect(await increases()).toEqual({
        'login_attempts succeeded': 1,
        'refresh_attempts expired': 1,
        'refresh_attempts unknown': 1,
      });
    });

    it('logout: só o que teve efeito', async () => {
      const { refreshToken } = await login('ana');
      const options = { as: 'ana', body: { refreshToken }, expect: 204 };
      await call('post', '/auth/logout', options);
      await call('post', '/auth/logout', options);

      expect(await increases()).toEqual({
        'login_attempts succeeded': 1,
        logouts: 1,
      });
    });
  });

  describe('Contadores de usuários e categorias', () => {
    it('Cadastro público; e-mail repetido não conta', async () => {
      const body = {
        name: 'Novo',
        email: 'novo@teste.com',
        password: PASSWORD,
      };
      await call('post', '/users', { body, expect: 201 });
      await call('post', '/users', { body, expect: 409 });

      expect(await increases()).toEqual({ 'users_created CUSTOMER': 1 });
    });

    it('troca de papel', async () => {
      const user = await t.prisma.user.findUniqueOrThrow({
        where: { email: 'novo@teste.com' },
      });
      await call('patch', `/users/${user.id}/role`, {
        as: 'diego',
        body: { role: Role.SUPPORT },
        expect: 200,
      });

      expect(await increases()).toEqual({ 'user_role_changes SUPPORT': 1 });
    });

    it('Categoria criada e alterada', async () => {
      const res = await call('post', '/categories', {
        as: 'diego',
        body: { name: 'Nova' },
        expect: 201,
      });
      await call('patch', `/categories/${res.body.id}`, {
        as: 'diego',
        body: { active: false },
        expect: 200,
      });

      expect(await increases()).toEqual({
        'category_writes created': 1,
        'category_writes updated': 1,
      });
    });
  });

  describe('Contadores de tickets e comentários', () => {
    it('Ticket criado e assumido', async () => {
      const res = await call('post', '/tickets', {
        as: 'ana',
        body: {
          title: 'Título do ticket',
          description: 'Descrição do ticket',
          priority: 'HIGH',
          categoryId,
        },
        expect: 201,
      });
      await call('patch', `/tickets/${res.body.id}/assign`, {
        as: 'bia',
        body: {},
        expect: 200,
      });

      expect(await increases()).toEqual({
        'tickets_created HIGH': 1,
        'ticket_assignments first': 1,
        'ticket_transitions OPEN IN_PROGRESS assignment': 1,
      });
    });

    it('Reatribuição', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia');
      await call('patch', `/tickets/${ticket.id}/assign`, {
        as: 'diego',
        body: { assigneeId: ids.carla },
        expect: 200,
      });

      expect(await increases()).toEqual({
        'ticket_assignments reassignment': 1,
      });
    });

    it('Nota interna', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia');
      await call('post', `/tickets/${ticket.id}/comments`, {
        as: 'bia',
        body: { body: 'Nota', isInternal: true },
        expect: 201,
      });

      expect(await increases()).toEqual({ 'comments_created internal': 1 });
    });

    it('retomada pelo cliente', async () => {
      const ticket = await newTicket('WAITING_CUSTOMER', 'bia');
      await call('post', `/tickets/${ticket.id}/comments`, {
        as: 'ana',
        body: { body: 'Resposta' },
        expect: 201,
      });

      expect(await increases()).toEqual({
        'comments_created public': 1,
        'ticket_transitions WAITING_CUSTOMER IN_PROGRESS customer_comment': 1,
      });
    });

    it('transição recusada (422): nada muda', async () => {
      const ticket = await newTicket('OPEN');
      await call('patch', `/tickets/${ticket.id}/status`, {
        as: 'diego',
        body: { status: 'IN_PROGRESS' },
        expect: 422,
      });

      expect(await increases()).toEqual({});
    });
  });

  describe('Tempos do ticket', () => {
    const FIRST = 'treinadesk_ticket_first_assignment_seconds';
    const CLOSE = 'treinadesk_ticket_close_seconds';
    const observed = async (name: string) => {
      const after = await metrics.read();
      const labels = { priority: 'LOW' };
      return {
        count: after.since(before, `${name}_count`),
        seconds: after.since(before, `${name}_sum`, labels),
      };
    };

    it.each([
      ['atendente assume', 'bia', {}],
      ['ADMIN atribui', 'diego', null],
    ])('Primeira atribuição: %s um ticket de 60 s', async (_, as, body) => {
      const ticket = await newTicket('OPEN', undefined, 60);
      await call('patch', `/tickets/${ticket.id}/assign`, {
        as,
        body: body ?? { assigneeId: ids.bia },
        expect: 200,
      });

      const { count, seconds } = await observed(FIRST);
      expect(count).toBe(1);
      expect(seconds).toBeGreaterThanOrEqual(60);
      expect(seconds).toBeLessThan(65);
    });

    it('Reatribuição não observada', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia', 60);
      await call('patch', `/tickets/${ticket.id}/assign`, {
        as: 'diego',
        body: { assigneeId: ids.carla },
        expect: 200,
      });

      expect((await observed(FIRST)).count).toBe(0);
    });

    it.each(['RESOLVED', 'OPEN'] as const)(
      'Fechamento: vindo de %s',
      async (status) => {
        const ticket = await newTicket(
          status,
          status === 'OPEN' ? undefined : 'bia',
          3600,
        );
        await call('patch', `/tickets/${ticket.id}/status`, {
          as: 'ana',
          body: { status: 'CLOSED' },
          expect: 200,
        });

        const { count, seconds } = await observed(CLOSE);
        expect(count).toBe(1);
        expect(seconds).toBeGreaterThanOrEqual(3600);
        expect(seconds).toBeLessThan(3605);
        expect((await observed(FIRST)).count).toBe(0);
      },
    );

    it('mudança de status sem fechamento: nada observado', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia', 60);
      await call('patch', `/tickets/${ticket.id}/status`, {
        as: 'bia',
        body: { status: 'RESOLVED' },
        expect: 200,
      });

      expect((await observed(CLOSE)).count).toBe(0);
    });
  });

  it('Log restrito: nenhum dos fatos acima gerou linha de info ou warn', () => {
    expect(
      t.lines().filter((line) => ['info', 'warn'].includes(String(line.level))),
    ).toEqual([]);
  });
});
