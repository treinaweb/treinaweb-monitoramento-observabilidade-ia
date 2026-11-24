import { Logger } from '@nestjs/common';
import { Role, TicketPriority } from '../generated/prisma/client.js';
import type { EventFields, EventName } from '../logging/events.js';
import { TRANSITIONS } from '../tickets/ticket-transitions.js';
import { createCounter, createGauge, createHistogram } from './registry.js';

// Labels só com valores finitos e conhecidos: nunca id, e-mail, nome, texto ou
// nome de categoria. As combinações listadas nascem em zero.
const logins = createCounter(
  'treinadesk_login_attempts_total',
  'Logins, por resultado.',
  labels('result', ['succeeded', 'unknown_account', 'wrong_password']),
);
const refreshes = createCounter(
  'treinadesk_refresh_attempts_total',
  'Renovações de sessão, por resultado.',
  labels('result', ['succeeded', 'unknown', 'expired', 'reused']),
);
const logouts = createCounter(
  'treinadesk_logouts_total',
  'Logouts que revogaram uma sessão.',
);
const usersCreated = createCounter(
  'treinadesk_users_created_total',
  'Usuários criados, por papel.',
  labels('role', Object.values(Role)),
);
const roleChanges = createCounter(
  'treinadesk_user_role_changes_total',
  'Trocas de papel, pelo novo papel.',
  labels('role', Object.values(Role)),
);
const categoryWrites = createCounter(
  'treinadesk_category_writes_total',
  'Categorias criadas e alteradas.',
  labels('operation', ['created', 'updated']),
);
const ticketsCreated = createCounter(
  'treinadesk_tickets_created_total',
  'Tickets abertos, por prioridade.',
  labels('priority', Object.values(TicketPriority)),
);
const ticketAssignments = createCounter(
  'treinadesk_ticket_assignments_total',
  'Atribuições de ticket: primeira (first) ou troca de atendente.',
  labels('kind', ['first', 'reassignment']),
);
const ticketTransitions = createCounter(
  'treinadesk_ticket_transitions_total',
  'Mudanças de status de ticket, pelo que as causou.',
  [
    ...TRANSITIONS.map(({ from, to }) => ({ from, to, trigger: 'manual' })),
    { from: 'OPEN', to: 'IN_PROGRESS', trigger: 'assignment' },
    {
      from: 'WAITING_CUSTOMER',
      to: 'IN_PROGRESS',
      trigger: 'customer_comment',
    },
  ],
);
const ticketWriteConflicts = createCounter(
  'treinadesk_ticket_write_conflicts_total',
  'Escritas em ticket perdidas para outra requisição (409).',
  labels('operation', ['assign', 'status', 'comment']),
);
const commentsCreated = createCounter(
  'treinadesk_comments_created_total',
  'Comentários criados: públicos ou notas internas.',
  labels('visibility', ['public', 'internal']),
);
const databaseUp = createGauge(
  'treinadesk_database_up',
  'Última verificação de prontidão: 1 = o banco respondeu; 0 = falhou.',
);
databaseUp.set(1);

// O que cada evento conta. Um evento novo no catálogo só compila com uma
// entrada aqui; se não deve ser contado, use uma função vazia.
export const COUNTERS: {
  [E in EventName]: (fields: EventFields[E]) => void;
} = {
  'auth.login.succeeded': () => logins.inc({ result: 'succeeded' }),
  'auth.login.failed': ({ reason }) => logins.inc({ result: reason }),
  'auth.refresh.succeeded': () => refreshes.inc({ result: 'succeeded' }),
  'auth.refresh.rejected': ({ reason }) => refreshes.inc({ result: reason }),
  'auth.refresh.reused': () => refreshes.inc({ result: 'reused' }),
  'auth.logout': () => logouts.inc(),
  'user.created': ({ targetRole }) => usersCreated.inc({ role: targetRole }),
  'user.role_changed': ({ targetRole }) =>
    roleChanges.inc({ role: targetRole }),
  'category.created': () => categoryWrites.inc({ operation: 'created' }),
  'category.updated': () => categoryWrites.inc({ operation: 'updated' }),
  'ticket.created': ({ priority }) => ticketsCreated.inc({ priority }),
  'ticket.assigned': ({ from }) =>
    ticketAssignments.inc({ kind: from === null ? 'first' : 'reassignment' }),
  'ticket.status_changed': ({ from, to, trigger }) =>
    ticketTransitions.inc({ from, to, trigger }),
  'ticket.write_conflict': ({ operation }) =>
    ticketWriteConflicts.inc({ operation }),
  'comment.created': ({ isInternal }) =>
    commentsCreated.inc({ visibility: isInternal ? 'internal' : 'public' }),
  'health.database.down': () => databaseUp.set(0),
  'health.database.up': () => databaseUp.set(1),
};

const logger = new Logger('Metrics');

// Chamado só pelo logEvent.
export function countEvent<E extends EventName>(
  event: E,
  fields: EventFields[E],
): void {
  safely(event, () => COUNTERS[event](fields));
}

// O fato já foi efetivado: um erro de métrica não pode virar erro da
// requisição.
function safely(what: string, record: () => void): void {
  try {
    record();
  } catch {
    logger.warn(`Falha ao registrar a métrica de ${what}`);
  }
}

// De segundos (simulador) a uma semana (uso real).
const TICKET_BUCKETS = [
  5, 15, 30, 60, 300, 900, 3600, 14_400, 28_800, 86_400, 259_200, 604_800,
];

const firstAssignment = createHistogram(
  'treinadesk_ticket_first_assignment_seconds',
  'Tempo da criação do ticket até a primeira atribuição.',
  ['priority'],
  TICKET_BUCKETS,
);
const close = createHistogram(
  'treinadesk_ticket_close_seconds',
  'Tempo da criação do ticket até o fechamento.',
  ['priority'],
  TICKET_BUCKETS,
);

interface TimedTicket {
  priority: TicketPriority;
  createdAt: Date;
}

// Fora do logEvent: os eventos não têm datas.
export function observeFirstAssignment(
  ticket: TimedTicket,
  at = new Date(),
): void {
  safely('primeira atribuição', () =>
    firstAssignment.observe({ priority: ticket.priority }, elapsed(ticket, at)),
  );
}

export function observeClose(ticket: TimedTicket, at = new Date()): void {
  safely('fechamento', () =>
    close.observe({ priority: ticket.priority }, elapsed(ticket, at)),
  );
}

// Nunca negativo: o createdAt pode vir de outra réplica, com outro relógio.
function elapsed({ createdAt }: TimedTicket, at: Date): number {
  return Math.max(0, (at.getTime() - createdAt.getTime()) / 1000);
}

function labels<L extends string>(name: L, values: readonly string[]) {
  return values.map((value) => ({ [name]: value }) as Record<L, string>);
}
