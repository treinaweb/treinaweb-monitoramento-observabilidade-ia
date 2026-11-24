import type { Logger } from '@nestjs/common';
import { countEvent } from '../metrics/domain-metrics.js';

type EventLevel = 'info' | 'warn' | 'error';

// Campos de cada evento: a lista do que pode ser registrado. Só ids, papéis,
// status, contadores e motivos fixos. Nunca nome, e-mail, título, texto, senha
// ou token. Ao acrescentar um campo, o compilador cobra o EVENT_FIELDS.
export interface EventFields {
  'auth.login.succeeded': { userId: string; role: string };
  'auth.login.failed':
    | { reason: 'unknown_account' }
    | { reason: 'wrong_password'; userId: string };
  'auth.refresh.succeeded': { userId: string };
  'auth.refresh.rejected':
    { reason: 'unknown' } | { reason: 'expired'; userId: string };
  'auth.refresh.reused': { userId: string; revokedCount: number };
  'auth.logout': { userId: string };
  'user.created': { targetUserId: string; targetRole: string };
  'user.role_changed': {
    targetUserId: string;
    targetRole: string;
    revokedCount: number;
  };
  'category.created': { categoryId: string; active: boolean };
  'category.updated': { categoryId: string; active: boolean };
  'ticket.created': { ticketId: string; categoryId: string; priority: string };
  'ticket.assigned': { ticketId: string; from: string | null; to: string };
  'ticket.status_changed': {
    ticketId: string;
    from: string;
    to: string;
    trigger: 'manual' | 'assignment' | 'customer_comment';
  };
  'ticket.write_conflict': {
    ticketId: string;
    operation: 'assign' | 'status' | 'comment';
  };
  'comment.created': {
    ticketId: string;
    commentId: string;
    isInternal: boolean;
  };
  'health.database.down': { code: string };
  'health.database.up': Record<never, never>;
}

export type EventName = keyof EventFields;

// Todas as chaves possíveis, inclusive as que só existem em um dos casos.
type AnyKey<T> = T extends unknown ? keyof T : never;

export const EVENT_LEVELS: Record<EventName, EventLevel> = {
  'auth.login.succeeded': 'info',
  'auth.login.failed': 'warn',
  'auth.refresh.succeeded': 'info',
  'auth.refresh.rejected': 'warn',
  'auth.refresh.reused': 'error',
  'auth.logout': 'info',
  'user.created': 'info',
  'user.role_changed': 'warn',
  'category.created': 'info',
  'category.updated': 'info',
  'ticket.created': 'info',
  'ticket.assigned': 'info',
  'ticket.status_changed': 'info',
  'ticket.write_conflict': 'warn',
  'comment.created': 'info',
  'health.database.down': 'error',
  'health.database.up': 'info',
};

const EVENT_FIELDS: {
  [E in EventName]: Record<AnyKey<EventFields[E]>, true>;
} = {
  'auth.login.succeeded': { userId: true, role: true },
  'auth.login.failed': { reason: true, userId: true },
  'auth.refresh.succeeded': { userId: true },
  'auth.refresh.rejected': { reason: true, userId: true },
  'auth.refresh.reused': { userId: true, revokedCount: true },
  'auth.logout': { userId: true },
  'user.created': { targetUserId: true, targetRole: true },
  'user.role_changed': {
    targetUserId: true,
    targetRole: true,
    revokedCount: true,
  },
  'category.created': { categoryId: true, active: true },
  'category.updated': { categoryId: true, active: true },
  'ticket.created': { ticketId: true, categoryId: true, priority: true },
  'ticket.assigned': { ticketId: true, from: true, to: true },
  'ticket.status_changed': {
    ticketId: true,
    from: true,
    to: true,
    trigger: true,
  },
  'ticket.write_conflict': { ticketId: true, operation: true },
  'comment.created': { ticketId: true, commentId: true, isInternal: true },
  'health.database.down': { code: true },
  'health.database.up': {},
};

const LOGGER_METHOD = { info: 'log', warn: 'warn', error: 'error' } as const;

// Única forma de registrar um fato de negócio ou de segurança: alimenta o log
// e o contador do evento (que não depende do LOG_LEVEL). Chame só depois
// que a escrita foi efetivada (fora do callback da transação). O TypeScript
// aceita campos a mais em objetos que não são literais, então a lista também
// é aplicada em execução.
export function logEvent<E extends EventName>(
  logger: Logger,
  event: E,
  fields: EventFields[E],
): void {
  countEvent(event, fields);
  const allowed = Object.fromEntries(
    Object.entries(fields).filter(([key]) => key in EVENT_FIELDS[event]),
  );
  logger[LOGGER_METHOD[EVENT_LEVELS[event]]](event, { event, ...allowed });
}
