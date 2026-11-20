// Erros de cliente injetados (design D7). A seleção é determinística pelo
// índice global da iteração de cliente: proporção exata de ERROR_RATE e todos
// os tipos cobertos em qualquer execução com ao menos 6 × step iterações.
import { Counter } from 'k6/metrics';
import { call, json } from './api.js';
import { config } from './config.js';
import { INACTIVE_CATEGORY, randomUuid, ticketPayload } from './data.js';

export const injectedErrors = new Counter('sim_injected_errors');

const step = config.errorRate > 0 ? Math.max(1, Math.round(1 / config.errorRate)) : 0;

export function shouldInject(iteration) {
  return step > 0 && iteration % step === 0;
}

function ownOpenTicket(request, data) {
  const res = request('GET', '/tickets?status=OPEN&limit=1', {
    name: 'GET /tickets',
  });
  const existing = res && json(res)?.data?.[0];
  if (existing) return existing;
  const created = request('POST', '/tickets', {
    name: 'POST /tickets',
    body: ticketPayload(data.categories.active[0]),
    expect: [201],
  });
  return created && created.status === 201 ? json(created) : null;
}

const KINDS = [
  {
    kind: 'bad_password',
    run: (request, email) =>
      call('POST', '/auth/login', {
        name: 'POST /auth/login',
        body: { email, password: 'senha-errada-do-simulador' },
        expect: [401],
        tags: { injected: 'bad_password' },
      }),
  },
  {
    kind: 'invalid_body',
    run: (request) =>
      request('POST', '/tickets', {
        name: 'POST /tickets',
        body: { title: 'x', inesperado: true },
        expect: [400],
        tags: { injected: 'invalid_body' },
      }),
  },
  {
    kind: 'forbidden_role',
    run: (request) =>
      request('PATCH', `/tickets/${randomUuid()}/assign`, {
        name: 'PATCH /tickets/:id/assign',
        body: {},
        expect: [403],
        tags: { injected: 'forbidden_role' },
      }),
  },
  {
    kind: 'not_found',
    run: (request) =>
      request('GET', `/tickets/${randomUuid()}`, {
        name: 'GET /tickets/:id',
        expect: [404],
        tags: { injected: 'not_found' },
      }),
  },
  {
    kind: 'inactive_category',
    run: (request, email, data) =>
      request('POST', '/tickets', {
        name: 'POST /tickets',
        body: ticketPayload(data.categories.inactive),
        expect: [422],
        tags: { injected: 'inactive_category', category: INACTIVE_CATEGORY },
      }),
  },
  {
    kind: 'invalid_transition',
    run: (request, email, data) => {
      const ticket = ownOpenTicket(request, data);
      if (!ticket) return null;
      // O dono não pode marcar o próprio ticket como resolvido.
      return request('PATCH', `/tickets/${ticket.id}/status`, {
        name: 'PATCH /tickets/:id/status',
        body: { status: 'RESOLVED' },
        expect: [409, 422],
        tags: { injected: 'invalid_transition' },
      });
    },
  },
];

export function injectError(request, email, data, iteration) {
  const { kind, run } = KINDS[Math.floor(iteration / step) % KINDS.length];
  run(request, email, data);
  injectedErrors.add(1, { kind });
}
