// Jornada do cliente (design D4): cada VU se cadastra uma vez e, a cada
// iteração, faz uma "visita" sorteada com pesos.
import exec from 'k6/execution';
import { call, json } from '../api.js';
import { config } from '../config.js';
import {
  chance,
  customerEmail,
  customerReply,
  pause,
  pick,
  ticketPayload,
} from '../data.js';
import { injectError, shouldInject } from '../errors.js';
import { authed } from '../session.js';

let registered = null; // e-mail do cliente deste VU

function ensureCustomer(data) {
  if (registered) return registered;
  const email = customerEmail(data.runId, exec.vu.idInTest);
  const res = call('POST', '/users', {
    name: 'POST /users',
    body: {
      name: `Cliente Sim ${exec.vu.idInTest}`,
      email,
      password: config.simPassword,
    },
    expect: [201, 409],
  });
  if (res.status === 201 || res.status === 409) registered = email;
  return registered;
}

const api = (email) => (method, path, opts) =>
  authed(email, config.simPassword, method, path, opts);

function listOwn(request, status) {
  const query = status ? `?status=${status}&limit=10` : '?limit=10';
  const res = request('GET', `/tickets${query}`, { name: 'GET /tickets' });
  return (res && json(res)?.data) || [];
}

function browse(request) {
  const page = chance(0.2) ? 2 : 1;
  const status = chance(0.3) ? pick(['OPEN', 'IN_PROGRESS', 'RESOLVED']) : null;
  const query = `?page=${page}&limit=10${status ? `&status=${status}` : ''}`;
  const res = request('GET', `/tickets${query}`, { name: 'GET /tickets' });
  const tickets = (res && json(res)?.data) || [];
  if (tickets.length === 0) return;
  pause(0.2, 0.8);
  const ticket = pick(tickets);
  request('GET', `/tickets/${ticket.id}`, { name: 'GET /tickets/:id' });
  request('GET', `/tickets/${ticket.id}/comments`, {
    name: 'GET /tickets/:id/comments',
  });
}

export function openTicket(request, data) {
  const res = request('GET', '/categories', { name: 'GET /categories' });
  const listed = ((res && json(res)) || []).filter((c) =>
    data.categories.active.includes(c.id),
  );
  const categoryId = listed.length
    ? pick(listed).id
    : pick(data.categories.active);
  pause(0.3, 1);
  const created = request('POST', '/tickets', {
    name: 'POST /tickets',
    body: ticketPayload(categoryId),
    expect: [201],
  });
  return created && created.status === 201 ? json(created) : null;
}

function reply(request, data) {
  const waiting = listOwn(request, 'WAITING_CUSTOMER');
  if (waiting.length === 0) return browse(request);
  const ticket = pick(waiting);
  pause(0.3, 1);
  // A API devolve o ticket para IN_PROGRESS na mesma transação do comentário.
  request('POST', `/tickets/${ticket.id}/comments`, {
    name: 'POST /tickets/:id/comments',
    body: { body: customerReply() },
    expect: [201, 409, 422],
  });
}

function conclude(request, data) {
  const resolved = listOwn(request, 'RESOLVED');
  if (resolved.length > 0) {
    const ticket = pick(resolved);
    pause(0.3, 1);
    request('PATCH', `/tickets/${ticket.id}/status`, {
      name: 'PATCH /tickets/:id/status',
      body: { status: chance(0.8) ? 'CLOSED' : 'IN_PROGRESS' },
      expect: [200, 409, 422],
    });
    return;
  }
  // Às vezes o cliente desiste de um ticket que ninguém assumiu.
  const open = listOwn(request, 'OPEN');
  if (open.length > 2 && chance(0.2)) {
    request('PATCH', `/tickets/${pick(open).id}/status`, {
      name: 'PATCH /tickets/:id/status',
      body: { status: 'CLOSED' },
      expect: [200, 409, 422],
    });
    return;
  }
  browse(request);
}

export function customerJourney(data) {
  const email = ensureCustomer(data);
  if (!email) return;
  const request = api(email);

  if (shouldInject(exec.scenario.iterationInTest)) {
    injectError(request, email, data, exec.scenario.iterationInTest);
  }

  const roll = Math.random();
  if (roll < 0.35) browse(request);
  else if (roll < 0.65) openTicket(request, data);
  else if (roll < 0.85) reply(request, data);
  else conclude(request, data);
}
