import type { Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { MetricsServer } from './../src/metrics/metrics-server.js';
import { PasswordHasher } from './../src/users/password-hasher.js';
import {
  cleanDatabase,
  createLoggedApp,
  isRequestLine,
  LoggedApp,
} from './support/log-capture.js';
import { Metrics, openMetrics, Snapshot, waitFor } from './support/metrics.js';

const PASSWORD = 'senha-forte-123';
const DURATION_COUNT = 'http_request_duration_seconds_count';
const IN_FLIGHT = 'http_requests_in_flight';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Spec application-metrics: exposição, requisições e processo.
describe('Métricas (e2e)', () => {
  let t: LoggedApp;
  let metrics: Metrics;
  let token: string;
  let customerId: string;
  // Segura a verificação da senha enquanto um teste quiser.
  let hold: { reached: () => void; release: Promise<void> } | null = null;

  const bearer = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const real = new PasswordHasher();
    t = await createLoggedApp({
      configure: (builder) =>
        builder.overrideProvider(PasswordHasher).useValue({
          hash: (password: string) => real.hash(password),
          verify: async (hash: string, password: string) => {
            const ok = await real.verify(hash, password);
            if (hold) {
              hold.reached();
              await hold.release;
            }
            return ok;
          },
        }),
    });
    metrics = await openMetrics(t);
    await cleanDatabase(t.prisma);
    const user = await t
      .http()
      .post('/users')
      .send({ name: 'Ana', email: 'ana@teste.com', password: PASSWORD })
      .expect(201);
    customerId = user.body.id;
    const login = await t
      .http()
      .post('/auth/login')
      .send({ email: 'ana@teste.com', password: PASSWORD })
      .expect(200);
    token = login.body.accessToken;
  });

  beforeEach(() => t.clear());

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await cleanDatabase(t.prisma);
    await t.app.close();
  });

  // Espera a contagem da requisição aparecer e devolve a leitura.
  const readAfter = async (
    before: Snapshot,
    labels: Record<string, string>,
    count = 1,
  ) => {
    let after = before;
    await waitFor(
      async () => {
        after = await metrics.read();
        return after.since(before, DURATION_COUNT, labels) >= count;
      },
      `Nenhuma contagem de ${JSON.stringify(labels)}`,
    );
    return after;
  };

  // Deixa um login preso na verificação da senha.
  const holdLogin = () => {
    let release!: () => void;
    let reached!: () => void;
    const inVerify = new Promise<void>((resolve) => (reached = resolve));
    hold = {
      reached,
      release: new Promise<void>((resolve) => (release = resolve)),
    };
    return {
      inVerify,
      release: () => {
        hold = null;
        release();
      },
    };
  };

  const rawLogin = (): Socket => {
    const body = JSON.stringify({ email: 'ana@teste.com', password: PASSWORD });
    const { port } = (t.app.getHttpServer() as Server).address() as AddressInfo;
    const socket = connect(port, '127.0.0.1');
    socket.write(
      'POST /auth/login HTTP/1.1\r\nHost: localhost\r\n' +
        'Content-Type: application/json\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
    return socket;
  };

  describe('Exposição em porta própria', () => {
    it('Leitura das métricas: 200, texto, sem token', async () => {
      const res = await metrics.fetch();

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
      expect(await res.text()).toContain('http_request_duration_seconds');
    });

    it('Métricas desligadas: a aplicação não abre a porta sozinha', async () => {
      const before = process.env.METRICS_PORT;
      const port = metrics.port + 1;
      process.env.METRICS_PORT = String(port);
      const other = await createLoggedApp();
      try {
        await other.http().get('/health/live').expect(200);
        await expect(
          fetch(`http://127.0.0.1:${port}/metrics`),
        ).rejects.toThrow();
      } finally {
        await other.app.close();
        if (before === undefined) delete process.env.METRICS_PORT;
        else process.env.METRICS_PORT = before;
      }
    });

    it('Métricas fora da porta da API: 404', async () => {
      await t.http().get('/metrics').expect(404);
    });

    it.each(['/health/live', '/', '/docs-json', '/metrics/x'])(
      'Rotas da API fora da porta de métricas: %s responde 404',
      async (path) => {
        expect((await metrics.fetch(path)).status).toBe(404);
      },
    );

    it('outros métodos em /metrics: 404', async () => {
      const res = await fetch(`http://127.0.0.1:${metrics.port}/metrics`, {
        method: 'POST',
      });

      expect(res.status).toBe(404);
    });

    it('porta em uso: rejeita em vez de subir sem métricas', async () => {
      await expect(
        new MetricsServer().listen(metrics.port),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    });
  });

  describe('Leitura sem efeito sobre a API', () => {
    it('Leitura não contada nem registrada', async () => {
      await pause(50);
      t.clear();
      const first = await metrics.read();
      const second = await metrics.read();

      expect(second.since(first, DURATION_COUNT)).toBe(0);
      expect(t.lines().filter(isRequestLine)).toEqual([]);
    });

    it('Leitura com o banco indisponível: 200', async () => {
      jest
        .spyOn(t.prisma, '$queryRaw')
        .mockRejectedValue(new Error('fora do ar') as never);
      await t.http().get('/health/ready').expect(503);

      expect((await metrics.fetch()).status).toBe(200);
      jest.restoreAllMocks();
      await t.http().get('/health/ready').expect(200);
    });

    it('fora do documento OpenAPI', async () => {
      const res = await t.http().get('/docs-json').expect(200);

      expect(Object.keys(res.body.paths)).not.toContain('/metrics');
    });
  });

  it.each([
    'process_cpu_seconds_total',
    'process_resident_memory_bytes',
    'process_start_time_seconds',
    'nodejs_eventloop_lag_p99_seconds',
    'nodejs_heap_size_used_bytes',
    'nodejs_gc_duration_seconds',
  ])('Métricas do processo presentes: %s', async (name) => {
    expect(await metrics.text()).toMatch(new RegExp(`^# TYPE ${name} `, 'm'));
  });

  describe('Duração das requisições', () => {
    it('Rota com id: template, sem o id', async () => {
      const category = await t.prisma.category.create({
        data: { name: 'Financeiro' },
      });
      const tickets = await Promise.all(
        ['Um', 'Dois'].map((title) =>
          t.prisma.ticket.create({
            data: {
              title,
              description: 'Descrição do ticket',
              priority: 'LOW',
              customerId,
              categoryId: category.id,
            },
          }),
        ),
      );
      const before = await metrics.read();

      for (const { id } of tickets) {
        await t
          .http()
          .get(`/tickets/${id}?x=segredo`)
          .set(bearer())
          .expect(200);
      }

      const labels = { method: 'GET', route: '/tickets/:id', status: '200' };
      const after = await readAfter(before, labels, 2);
      expect(after.since(before, DURATION_COUNT, labels)).toBe(2);
      expect(after.text).not.toContain(tickets[0].id);
      expect(after.text).not.toContain('segredo');
      await t.prisma.ticket.deleteMany();
      await t.prisma.category.deleteMany();
    });

    it('a duração observada fica entre 0 e o tempo real', async () => {
      const before = await metrics.read();
      const start = performance.now();
      await t.http().get('/docs-json').expect(200);
      const elapsed = (performance.now() - start) / 1000;

      const labels = { route: '/docs-json', status: '200' };
      const after = await readAfter(before, labels);
      const seconds = after.since(
        before,
        'http_request_duration_seconds_sum',
        labels,
      );
      expect(seconds).toBeGreaterThan(0);
      expect(seconds).toBeLessThan(elapsed + 0.05);
    });

    it('limites de 0.005 a 30 segundos', async () => {
      const before = await metrics.read();
      await t.http().get('/docs-json').expect(200);
      const after = await readAfter(before, { route: '/docs-json' });

      const limits = after
        .find('http_request_duration_seconds_bucket', { route: '/docs-json' })
        .map((s) => s.labels.le);
      expect(limits[0]).toBe('0.005');
      expect(limits.slice(-2)).toEqual(['30', '+Inf']);
    });

    it('Recusa por falta de token: 401 com a rota', async () => {
      const before = await metrics.read();
      await t.http().get('/tickets').expect(401);

      const labels = { method: 'GET', route: '/tickets', status: '401' };
      const after = await readAfter(before, labels);
      expect(after.since(before, DURATION_COUNT, labels)).toBe(1);
      expect(after.since(before, DURATION_COUNT)).toBe(1);
    });

    it('Recusa por papel: 403 com a rota', async () => {
      const before = await metrics.read();
      await t.http().get('/users').set(bearer()).expect(403);

      const labels = { route: '/users', status: '403' };
      const after = await readAfter(before, labels);
      expect(after.since(before, DURATION_COUNT, labels)).toBe(1);
    });

    it('Rota inexistente: unmatched, sem a URL', async () => {
      const before = await metrics.read();
      await t.http().get('/nao-existe/123').expect(404);

      const labels = { route: 'unmatched', status: '404' };
      const after = await readAfter(before, labels);
      expect(after.since(before, DURATION_COUNT, labels)).toBe(1);
      expect(after.text).not.toContain('nao-existe');
    });

    it('JSON malformado: 400 contado', async () => {
      const before = await metrics.read();
      await t
        .http()
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"password": corpo')
        .expect(400);

      const after = await readAfter(before, { status: '400' });
      expect(after.since(before, DURATION_COUNT, { status: '400' })).toBe(1);
    });

    it('Cliente desiste: aborted, contado uma vez', async () => {
      const before = await metrics.read();
      const login = holdLogin();
      const socket = rawLogin();
      await login.inVerify;
      socket.destroy();

      const labels = { route: '/auth/login', status: 'aborted' };
      const after = await readAfter(before, labels);
      login.release();
      await pause(50);
      expect(after.since(before, DURATION_COUNT, labels)).toBe(1);
      expect((await metrics.read()).since(before, DURATION_COUNT)).toBe(1);
    });

    it('Log restrito: com LOG_LEVEL=error, a requisição é contada', async () => {
      const other = await createLoggedApp({ level: 'error' });
      try {
        const before = await metrics.read();
        await other.http().get('/docs-json').expect(200);

        const labels = { route: '/docs-json', status: '200' };
        const after = await readAfter(before, labels);
        expect(after.since(before, DURATION_COUNT, labels)).toBe(1);
        expect(other.raw).toEqual([]);
      } finally {
        await other.app.close();
      }
    });
  });

  it('Sonda não contada: nenhuma série de /health, com qualquer status', async () => {
    const before = await metrics.read();
    await t.http().get('/health/live').expect(200);
    await t.http().get('/health/ready').expect(200);
    jest
      .spyOn(t.prisma, '$queryRaw')
      .mockRejectedValue(new Error('fora do ar') as never);
    await t.http().get('/health/ready').expect(503);
    jest.restoreAllMocks();
    await t.http().get('/health/ready').expect(200);
    await pause(50);

    const after = await metrics.read();
    expect(after.since(before, DURATION_COUNT)).toBe(0);
    expect(
      after
        .find(DURATION_COUNT)
        .filter((s) => s.labels.route.startsWith('/health')),
    ).toEqual([]);
  });

  describe('Requisições em andamento', () => {
    const inFlight = async () => (await metrics.read()).value(IN_FLIGHT);
    const idle = () =>
      waitFor(async () => (await inFlight()) === 0, 'Há requisições presas');

    it('Requisição lenta: 1 durante e 0 depois', async () => {
      await idle();
      const login = holdLogin();
      const response = t
        .http()
        .post('/auth/login')
        .send({ email: 'ana@teste.com', password: PASSWORD })
        .then((res) => res);
      await login.inVerify;

      expect(await inFlight()).toBe(1);

      login.release();
      expect((await response).status).toBe(200);
      await idle();
    });

    it('Requisição cancelada: volta a 0', async () => {
      await idle();
      const login = holdLogin();
      const socket = rawLogin();
      await login.inVerify;
      expect(await inFlight()).toBe(1);

      socket.destroy();

      await idle();
      login.release();
      await pause(50);
      expect(await inFlight()).toBe(0);
    });
  });

  describe('Pool de conexões', () => {
    const pool = async () => {
      const read = await metrics.read();
      const connections = 'treinadesk_db_pool_connections';
      return {
        active: read.value(connections, { state: 'active' }),
        idle: read.value(connections, { state: 'idle' }),
        waiting: read.value('treinadesk_db_pool_waiting_requests'),
        max: read.value('treinadesk_db_pool_max_connections'),
      };
    };

    it('Pool ocioso: nada em uso nem à espera', async () => {
      await t.prisma.$queryRaw`SELECT 1`;

      const state = await pool();
      expect(state).toMatchObject({ active: 0, waiting: 0, max: 10 });
      expect(state.idle).toBeGreaterThan(0);
    });

    it('Pool esgotado: todas em uso e uma operação à espera', async () => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let started = 0;
      const holders = Array.from({ length: 10 }, () =>
        t.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1`;
          started++;
          await released;
        }),
      );
      await waitFor(async () => started === 10, 'Transações não iniciaram');
      // O then dispara a consulta: a promessa do Prisma é preguiçosa.
      const waiting = t.prisma.user.count().then((total) => total);

      await waitFor(
        async () => (await pool()).waiting === 1,
        'Nenhuma operação à espera',
      );
      expect(await pool()).toEqual({
        active: 10,
        idle: 0,
        waiting: 1,
        max: 10,
      });

      release();
      await Promise.all([...holders, waiting]);
      expect(await pool()).toMatchObject({ active: 0, waiting: 0 });
    });
  });
});
