// Jornada do atendente (design D4): equipe fixa que trabalha os próprios
// tickets e disputa a fila de tickets abertos. Dois atendentes no mesmo
// ticket geram 409 (escrita concorrente) ou 404 (o ticket deixou de ser
// visível para quem perdeu); os dois são esperados.
import exec from 'k6/execution';
import { json } from '../api.js';
import { config } from '../config.js';
import {
  chance,
  internalNote,
  pause,
  pick,
  staffReply,
} from '../data.js';
import { authed } from '../session.js';

function workOwnTicket(request, ticket) {
  request('GET', `/tickets/${ticket.id}`, { name: 'GET /tickets/:id' });
  request('GET', `/tickets/${ticket.id}/comments`, {
    name: 'GET /tickets/:id/comments',
  });
  pause(0.5, 1.5);
  const internal = chance(0.3);
  request('POST', `/tickets/${ticket.id}/comments`, {
    name: 'POST /tickets/:id/comments',
    body: { body: internal ? internalNote() : staffReply(), isInternal: internal },
    expect: [201, 404, 409, 422],
  });
  pause(0.3, 1);
  request('PATCH', `/tickets/${ticket.id}/status`, {
    name: 'PATCH /tickets/:id/status',
    body: { status: chance(0.4) ? 'WAITING_CUSTOMER' : 'RESOLVED' },
    expect: [200, 404, 409, 422],
  });
}

function takeFromQueue(request) {
  const res = request('GET', '/tickets?status=OPEN&limit=10', {
    name: 'GET /tickets',
  });
  const queue = (res && json(res)?.data) || [];
  if (queue.length === 0) return;
  pause(0.2, 0.8);
  // Sortear da mesma primeira página faz atendentes colidirem às vezes.
  const ticket = pick(queue);
  request('PATCH', `/tickets/${ticket.id}/assign`, {
    name: 'PATCH /tickets/:id/assign',
    body: {},
    expect: [200, 404, 409, 422],
  });
}

export function supportJourney(data) {
  const index = (exec.vu.idInTest - 1) % data.supportEmails.length;
  const email = data.supportEmails[index];
  const request = (method, path, opts) =>
    authed(email, config.simPassword, method, path, opts);

  const res = request('GET', '/tickets?status=IN_PROGRESS&limit=10', {
    name: 'GET /tickets',
  });
  const mine = (res && json(res)?.data) || [];
  if (mine.length > 0 && chance(0.7)) {
    workOwnTicket(request, pick(mine));
  } else {
    takeFromQueue(request);
  }
  pause(1, 3);
}
