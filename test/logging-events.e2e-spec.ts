import { hashRefreshToken } from './../src/auth/refresh-token.js';
import { Role } from './../src/generated/prisma/client.js';
import { PasswordHasher } from './../src/users/password-hasher.js';
import {
  cleanDatabase,
  createLoggedApp,
  Line,
  LoggedApp,
  requestIdOf,
} from './support/log-capture.js';

const PASSWORD = 'senha-forte-123';

type Method = 'get' | 'post' | 'patch';
type Session = { accessToken: string; refreshToken: string };

// Spec structured-logging: eventos de negócio e de segurança.
describe('Eventos nos logs (e2e)', () => {
  let t: LoggedApp;
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const createUser = async (key: string, role: Role) => {
    const user = await t.prisma.user.create({
      data: {
        name: key,
        email: `${key}@teste.com`,
        passwordHash: await t.app.get(PasswordHasher).hash(PASSWORD),
        role,
      },
    });
    ids[key] = user.id;
    return user.id;
  };

  const login = async (key: string): Promise<Session> => {
    const res = await t
      .http()
      .post('/auth/login')
      .send({ email: `${key}@teste.com`, password: PASSWORD })
      .expect(200);
    return res.body as Session;
  };

  // Faz a requisição e devolve a resposta com os eventos dela.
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
    return { res, events: await t.eventsOf(requestIdOf(res)) };
  };

  const names = (events: Line[]) => events.map((event) => event.event);

  beforeAll(async () => {
    t = await createLoggedApp();
    await cleanDatabase(t.prisma);
    for (const [key, role] of [
      ['ana', Role.CUSTOMER],
      ['bruno', Role.CUSTOMER],
      ['bia', Role.SUPPORT],
      ['carla', Role.SUPPORT],
      ['diego', Role.ADMIN],
    ] as const) {
      await createUser(key, role);
      tokens[key] = (await login(key)).accessToken;
    }
  });

  beforeEach(() => t.clear());

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await cleanDatabase(t.prisma);
    await t.app.close();
  });

  describe('Eventos de login e logout', () => {
    it('Login válido', async () => {
      const { events } = await call('post', '/auth/login', {
        body: { email: 'ana@teste.com', password: PASSWORD },
        expect: 200,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.login.succeeded',
        level: 'info',
        userId: ids.ana,
        role: Role.CUSTOMER,
      });
    });

    it('Senha errada', async () => {
      const { events } = await call('post', '/auth/login', {
        body: { email: 'ana@teste.com', password: 'senha-errada-000' },
        expect: 401,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.login.failed',
        level: 'warn',
        reason: 'wrong_password',
        userId: ids.ana,
      });
    });

    it('Conta inexistente: sem userId e sem o e-mail; resposta igual', async () => {
      const unknown = await call('post', '/auth/login', {
        body: { email: 'ninguem-unico@teste.com', password: PASSWORD },
        expect: 401,
      });
      const wrong = await call('post', '/auth/login', {
        body: { email: 'ana@teste.com', password: 'senha-errada-000' },
        expect: 401,
      });

      expect(unknown.events).toHaveLength(1);
      expect(unknown.events[0]).toMatchObject({
        event: 'auth.login.failed',
        reason: 'unknown_account',
      });
      expect(unknown.events[0]).not.toHaveProperty('userId');
      expect(t.raw.join('')).not.toContain('ninguem-unico');
      expect(unknown.res.body).toEqual(wrong.res.body);
    });

    it('Senha digitada no campo de e-mail: não aparece', async () => {
      await call('post', '/auth/login', {
        body: { email: 'minha-senha-unica', password: PASSWORD },
        expect: 401,
      });
      await call('post', '/auth/login', {
        body: { email: 'minha-senha-unica@x.com', password: PASSWORD },
        expect: 401,
      });

      expect(t.raw.join('')).not.toContain('minha-senha-unica');
    });

    it('Logout efetivo', async () => {
      const session = await login('ana');
      const { events } = await call('post', '/auth/logout', {
        as: 'ana',
        body: { refreshToken: session.refreshToken },
        expect: 204,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.logout',
        level: 'info',
        userId: ids.ana,
      });
    });

    it('Logout sem efeito: token de outro usuário', async () => {
      const session = await login('bruno');
      const { events } = await call('post', '/auth/logout', {
        as: 'ana',
        body: { refreshToken: session.refreshToken },
        expect: 204,
      });

      expect(events).toEqual([]);
    });
  });

  describe('Eventos de renovação de sessão', () => {
    let userId: string;
    let session: Session;

    beforeEach(async () => {
      userId = await createUser('renova', Role.CUSTOMER);
      session = await login('renova');
    });

    afterEach(async () => {
      await t.prisma.user.delete({ where: { id: userId } });
    });

    const refresh = (refreshToken: string, status: number) =>
      call('post', '/auth/refresh', { body: { refreshToken }, expect: status });

    it('Renovação válida', async () => {
      const { events } = await refresh(session.refreshToken, 200);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.refresh.succeeded',
        level: 'info',
        userId,
      });
    });

    it('Token desconhecido', async () => {
      const { events } = await refresh('x'.repeat(86), 401);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.refresh.rejected',
        level: 'warn',
        reason: 'unknown',
      });
      expect(events[0]).not.toHaveProperty('userId');
    });

    it('Token expirado', async () => {
      await t.prisma.refreshToken.update({
        where: { tokenHash: hashRefreshToken(session.refreshToken) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const { events } = await refresh(session.refreshToken, 401);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.refresh.rejected',
        reason: 'expired',
        userId,
      });
    });

    it('Reutilização: error com o número de sessões revogadas', async () => {
      await refresh(session.refreshToken, 200);

      const { events } = await refresh(session.refreshToken, 401);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'auth.refresh.reused',
        level: 'error',
        userId,
        revokedCount: 1,
      });
    });

    it('Reutilização concorrente: um sucesso e um reused', async () => {
      const responses = await Promise.all(
        [1, 2].map(() =>
          t
            .http()
            .post('/auth/refresh')
            .send({ refreshToken: session.refreshToken }),
        ),
      );
      const events = (
        await Promise.all(responses.map((res) => t.eventsOf(requestIdOf(res))))
      ).flat();

      expect(names(events).sort()).toEqual([
        'auth.refresh.reused',
        'auth.refresh.succeeded',
      ]);
    });
  });

  describe('Eventos de usuários e categorias', () => {
    it('Cadastro público: sem ator, sem nome e e-mail', async () => {
      const { res, events } = await call('post', '/users', {
        body: {
          name: 'Nome Unico',
          email: 'email-unico@teste.com',
          password: PASSWORD,
        },
        expect: 201,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'user.created',
        level: 'info',
        targetUserId: res.body.id,
        targetRole: Role.CUSTOMER,
      });
      expect(events[0]).not.toHaveProperty('userId');
      expect(t.raw.join('')).not.toMatch(/Nome Unico|email-unico/);
    });

    it('Cadastro de atendente: o ator é o administrador', async () => {
      const { res, events } = await call('post', '/users/staff', {
        as: 'diego',
        body: {
          name: 'Atendente',
          email: 'atendente@teste.com',
          password: PASSWORD,
          role: Role.SUPPORT,
        },
        expect: 201,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'user.created',
        userId: ids.diego,
        targetUserId: res.body.id,
        targetRole: Role.SUPPORT,
      });
    });

    it('e-mail repetido (409): nenhum evento', async () => {
      const { events } = await call('post', '/users', {
        body: { name: 'Ana', email: 'ana@teste.com', password: PASSWORD },
        expect: 409,
      });

      expect(events).toEqual([]);
    });

    it('Papel alterado: warn com as sessões revogadas', async () => {
      const targetUserId = await createUser('promovido', Role.CUSTOMER);
      await login('promovido');
      await login('promovido');

      const { events } = await call('patch', `/users/${targetUserId}/role`, {
        as: 'diego',
        body: { role: Role.SUPPORT },
        expect: 200,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'user.role_changed',
        level: 'warn',
        userId: ids.diego,
        targetUserId,
        targetRole: Role.SUPPORT,
        revokedCount: 2,
      });
    });

    it('Evento com ator: categoria criada, sem o nome', async () => {
      const { res, events } = await call('post', '/categories', {
        as: 'diego',
        body: { name: 'Categoria Unica' },
        expect: 201,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'category.created',
        msg: 'category.created',
        level: 'info',
        userId: ids.diego,
        categoryId: res.body.id,
        active: true,
      });
      expect(t.raw.join('')).not.toContain('Categoria Unica');
    });

    it('Categoria desativada', async () => {
      const category = await t.prisma.category.create({
        data: { name: 'A desativar' },
      });

      const { events } = await call('patch', `/categories/${category.id}`, {
        as: 'diego',
        body: { active: false },
        expect: 200,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'category.updated',
        categoryId: category.id,
        active: false,
      });
    });
  });

  describe('Eventos do ciclo do ticket e de comentários', () => {
    let categoryId: string;

    beforeAll(async () => {
      const category = await t.prisma.category.create({
        data: { name: 'Financeiro' },
      });
      categoryId = category.id;
    });

    afterEach(async () => {
      await t.prisma.ticket.deleteMany();
    });

    const newTicket = (
      status: 'OPEN' | 'IN_PROGRESS' | 'WAITING_CUSTOMER',
      assignee?: string,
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
        },
      });

    const ticketBody = () => ({
      title: 'Título do ticket',
      description: 'Descrição do ticket',
      priority: 'HIGH',
      categoryId,
    });

    it('Ticket criado; Registros da mesma requisição', async () => {
      const { res, events } = await call('post', '/tickets', {
        as: 'ana',
        body: ticketBody(),
        expect: 201,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'ticket.created',
        level: 'info',
        userId: ids.ana,
        requestId: requestIdOf(res),
        ticketId: res.body.id,
        categoryId,
        priority: 'HIGH',
      });
      expect((await t.requestLine(requestIdOf(res))).requestId).toBe(
        events[0].requestId,
      );
    });

    it('Requisições simultâneas: cada evento com o seu requestId e userId', async () => {
      const authors = ['ana', 'bruno', 'ana', 'bruno', 'ana', 'bruno'];
      const responses = await Promise.all(
        authors.map((key) =>
          t
            .http()
            .post('/tickets')
            .set('Authorization', `Bearer ${tokens[key]}`)
            .send(ticketBody())
            .expect(201),
        ),
      );

      for (const [i, res] of responses.entries()) {
        const events = await t.eventsOf(requestIdOf(res));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          event: 'ticket.created',
          ticketId: res.body.id,
          userId: ids[authors[i]],
        });
      }
    });

    it('Atendente assume da fila: assigned e status_changed', async () => {
      const ticket = await newTicket('OPEN');

      const { events } = await call('patch', `/tickets/${ticket.id}/assign`, {
        as: 'bia',
        body: {},
        expect: 200,
      });

      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        event: 'ticket.assigned',
        ticketId: ticket.id,
        from: null,
        to: ids.bia,
        userId: ids.bia,
      });
      expect(events[1]).toMatchObject({
        event: 'ticket.status_changed',
        ticketId: ticket.id,
        from: 'OPEN',
        to: 'IN_PROGRESS',
        trigger: 'assignment',
      });
    });

    it('ADMIN atribui um ticket OPEN: assigned e status_changed', async () => {
      const ticket = await newTicket('OPEN');

      const { events } = await call('patch', `/tickets/${ticket.id}/assign`, {
        as: 'diego',
        body: { assigneeId: ids.bia },
        expect: 200,
      });

      expect(names(events)).toEqual([
        'ticket.assigned',
        'ticket.status_changed',
      ]);
    });

    it('Reatribuição: só assigned, com os dois ids', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia');

      const { events } = await call('patch', `/tickets/${ticket.id}/assign`, {
        as: 'diego',
        body: { assigneeId: ids.carla },
        expect: 200,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'ticket.assigned',
        from: ids.bia,
        to: ids.carla,
        userId: ids.diego,
      });
    });

    it('Mudança de status', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia');

      const { events } = await call('patch', `/tickets/${ticket.id}/status`, {
        as: 'bia',
        body: { status: 'RESOLVED' },
        expect: 200,
      });

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'ticket.status_changed',
        level: 'info',
        ticketId: ticket.id,
        from: 'IN_PROGRESS',
        to: 'RESOLVED',
        trigger: 'manual',
      });
    });

    it('transição recusada (422): nenhum evento', async () => {
      const ticket = await newTicket('OPEN');

      const { events } = await call('patch', `/tickets/${ticket.id}/status`, {
        as: 'diego',
        body: { status: 'IN_PROGRESS' },
        expect: 422,
      });

      expect(events).toEqual([]);
    });

    it('Nota interna: isInternal, sem o texto', async () => {
      const ticket = await newTicket('IN_PROGRESS', 'bia');

      const { res, events } = await call(
        'post',
        `/tickets/${ticket.id}/comments`,
        {
          as: 'bia',
          body: { body: 'texto-unico-da-nota', isInternal: true },
          expect: 201,
        },
      );

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event: 'comment.created',
        level: 'info',
        ticketId: ticket.id,
        commentId: res.body.id,
        isInternal: true,
        userId: ids.bia,
      });
      expect(t.raw.join('')).not.toContain('texto-unico-da-nota');
    });

    it('Retomada pelo cliente: comment.created e status_changed', async () => {
      const ticket = await newTicket('WAITING_CUSTOMER', 'bia');

      const { res, events } = await call(
        'post',
        `/tickets/${ticket.id}/comments`,
        { as: 'ana', body: { body: 'Segue a resposta' }, expect: 201 },
      );

      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        event: 'comment.created',
        commentId: res.body.id,
        isInternal: false,
      });
      expect(events[1]).toMatchObject({
        event: 'ticket.status_changed',
        ticketId: ticket.id,
        from: 'WAITING_CUSTOMER',
        to: 'IN_PROGRESS',
        trigger: 'customer_comment',
        userId: ids.ana,
      });
    });
  });
});
