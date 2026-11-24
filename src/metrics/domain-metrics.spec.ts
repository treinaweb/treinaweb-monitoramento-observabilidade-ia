import { Logger } from '@nestjs/common';
import { Snapshot } from '../../test/support/metrics.js';
import { EVENT_LEVELS, logEvent, type EventName } from '../logging/events.js';
import {
  COUNTERS,
  observeClose,
  observeFirstAssignment,
} from './domain-metrics.js';
import { registry } from './registry.js';

const read = async () => new Snapshot(await registry.metrics());

// Spec application-metrics: contadores de domínio e tempos do ticket.
describe('métricas de domínio', () => {
  const logger = new Logger('Teste');

  beforeEach(() => {
    for (const method of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation();
    }
  });

  afterEach(() => jest.restoreAllMocks());

  // Antes de qualquer evento: precisa ser o primeiro teste do arquivo.
  describe('Primeira leitura', () => {
    const labelsOf = async (name: string, label: string) =>
      (await read())
        .find(name)
        .map((s) => s.labels[label])
        .sort();

    it('todos os contadores de domínio em zero', async () => {
      const counters = (await read()).series.filter(
        (s) => s.name.startsWith('treinadesk_') && s.name.endsWith('_total'),
      );

      expect(new Set(counters.map((s) => s.name))).toEqual(
        new Set([
          'treinadesk_login_attempts_total',
          'treinadesk_refresh_attempts_total',
          'treinadesk_logouts_total',
          'treinadesk_users_created_total',
          'treinadesk_user_role_changes_total',
          'treinadesk_category_writes_total',
          'treinadesk_tickets_created_total',
          'treinadesk_ticket_assignments_total',
          'treinadesk_ticket_transitions_total',
          'treinadesk_ticket_write_conflicts_total',
          'treinadesk_comments_created_total',
        ]),
      );
      expect(counters.filter((s) => s.value !== 0)).toEqual([]);
    });

    it.each([
      [
        'treinadesk_login_attempts_total',
        'result',
        ['succeeded', 'unknown_account', 'wrong_password'],
      ],
      [
        'treinadesk_refresh_attempts_total',
        'result',
        ['expired', 'reused', 'succeeded', 'unknown'],
      ],
      [
        'treinadesk_users_created_total',
        'role',
        ['ADMIN', 'CUSTOMER', 'SUPPORT'],
      ],
      [
        'treinadesk_user_role_changes_total',
        'role',
        ['ADMIN', 'CUSTOMER', 'SUPPORT'],
      ],
      ['treinadesk_category_writes_total', 'operation', ['created', 'updated']],
      [
        'treinadesk_tickets_created_total',
        'priority',
        ['HIGH', 'LOW', 'MEDIUM', 'URGENT'],
      ],
      [
        'treinadesk_ticket_assignments_total',
        'kind',
        ['first', 'reassignment'],
      ],
      [
        'treinadesk_ticket_write_conflicts_total',
        'operation',
        ['assign', 'comment', 'status'],
      ],
      [
        'treinadesk_comments_created_total',
        'visibility',
        ['internal', 'public'],
      ],
    ])('%s: uma série por %s', async (name, label, values) => {
      expect(await labelsOf(name, label)).toEqual(values);
    });

    it('transições: só as permitidas', async () => {
      const found = (await read())
        .find('treinadesk_ticket_transitions_total')
        .map(({ labels: l }) => `${l.from} ${l.to} ${l.trigger}`)
        .sort();

      expect(found).toEqual([
        'IN_PROGRESS RESOLVED manual',
        'IN_PROGRESS WAITING_CUSTOMER manual',
        'OPEN CLOSED manual',
        'OPEN IN_PROGRESS assignment',
        'RESOLVED CLOSED manual',
        'RESOLVED IN_PROGRESS manual',
        'WAITING_CUSTOMER IN_PROGRESS customer_comment',
        'WAITING_CUSTOMER RESOLVED manual',
      ]);
    });

    it('banco disponível enquanto não há verificação', async () => {
      expect((await read()).value('treinadesk_database_up')).toBe(1);
    });
  });

  it('todo evento do catálogo tem o seu contador', () => {
    expect(Object.keys(COUNTERS).sort()).toEqual(
      Object.keys(EVENT_LEVELS).sort(),
    );
  });

  const ids = { ticketId: 't1', userId: 'u1', targetUserId: 'u2' };

  it.each<[EventName, Record<string, unknown>, string, Record<string, string>]>(
    [
      [
        'auth.login.succeeded',
        { userId: 'u1', role: 'ADMIN' },
        'treinadesk_login_attempts_total',
        { result: 'succeeded' },
      ],
      [
        'auth.login.failed',
        { reason: 'unknown_account' },
        'treinadesk_login_attempts_total',
        { result: 'unknown_account' },
      ],
      [
        'auth.refresh.succeeded',
        { userId: 'u1' },
        'treinadesk_refresh_attempts_total',
        { result: 'succeeded' },
      ],
      [
        'auth.refresh.rejected',
        { reason: 'expired', userId: 'u1' },
        'treinadesk_refresh_attempts_total',
        { result: 'expired' },
      ],
      [
        'auth.refresh.reused',
        { userId: 'u1', revokedCount: 2 },
        'treinadesk_refresh_attempts_total',
        { result: 'reused' },
      ],
      ['auth.logout', { userId: 'u1' }, 'treinadesk_logouts_total', {}],
      [
        'user.created',
        { targetUserId: 'u2', targetRole: 'SUPPORT' },
        'treinadesk_users_created_total',
        { role: 'SUPPORT' },
      ],
      [
        'user.role_changed',
        { targetUserId: 'u2', targetRole: 'ADMIN', revokedCount: 3 },
        'treinadesk_user_role_changes_total',
        { role: 'ADMIN' },
      ],
      [
        'category.created',
        { categoryId: 'c1', active: true },
        'treinadesk_category_writes_total',
        { operation: 'created' },
      ],
      [
        'category.updated',
        { categoryId: 'c1', active: true },
        'treinadesk_category_writes_total',
        { operation: 'updated' },
      ],
      [
        'ticket.created',
        { ticketId: 't1', categoryId: 'c1', priority: 'URGENT' },
        'treinadesk_tickets_created_total',
        { priority: 'URGENT' },
      ],
      [
        'ticket.assigned',
        { ticketId: 't1', from: null, to: 'u1' },
        'treinadesk_ticket_assignments_total',
        { kind: 'first' },
      ],
      [
        'ticket.assigned',
        { ticketId: 't1', from: 'u1', to: 'u2' },
        'treinadesk_ticket_assignments_total',
        { kind: 'reassignment' },
      ],
      [
        'ticket.status_changed',
        {
          ticketId: 't1',
          from: 'OPEN',
          to: 'IN_PROGRESS',
          trigger: 'assignment',
        },
        'treinadesk_ticket_transitions_total',
        { from: 'OPEN', to: 'IN_PROGRESS', trigger: 'assignment' },
      ],
      [
        'ticket.write_conflict',
        { ticketId: 't1', operation: 'assign' },
        'treinadesk_ticket_write_conflicts_total',
        { operation: 'assign' },
      ],
      [
        'comment.created',
        { ticketId: 't1', commentId: 'c1', isInternal: true },
        'treinadesk_comments_created_total',
        { visibility: 'internal' },
      ],
      [
        'comment.created',
        { ticketId: 't1', commentId: 'c1', isInternal: false },
        'treinadesk_comments_created_total',
        { visibility: 'public' },
      ],
    ],
  )('%s %j → %s', async (event, fields, name, labels) => {
    const before = await read();

    logEvent(logger, event, fields as never);

    const after = await read();
    expect(after.since(before, name, labels)).toBe(1);
    // Nenhuma outra série, nova ou existente, mudou.
    const total = (s: Snapshot) =>
      s.series
        .filter((x) => x.name.endsWith('_total'))
        .reduce((sum, x) => sum + x.value, 0);
    expect(total(after) - total(before)).toBe(1);
    expect(after.series.length).toBe(before.series.length);
    for (const id of Object.values(ids)) {
      expect(after.text).not.toContain(`"${id}"`);
    }
  });

  it('erro no contador não propaga e o evento é registrado', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const log = jest.spyOn(Logger.prototype, 'log');
    jest.spyOn(COUNTERS, 'auth.logout').mockImplementation(() => {
      throw new Error('contador quebrado');
    });

    expect(() =>
      logEvent(logger, 'auth.logout', { userId: 'u1' }),
    ).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('auth.logout', {
      event: 'auth.logout',
      userId: 'u1',
    });
  });

  describe('Tempos do ticket', () => {
    const now = new Date('2026-01-01T12:00:00Z');
    const secondsAgo = (seconds: number) =>
      new Date(now.getTime() - seconds * 1000);

    it.each([
      ['treinadesk_ticket_first_assignment_seconds', observeFirstAssignment],
      ['treinadesk_ticket_close_seconds', observeClose],
    ])(
      '%s: segundos desde a criação, por prioridade',
      async (name, observe) => {
        const before = await read();
        const labels = { priority: 'URGENT' };

        observe({ priority: 'URGENT', createdAt: secondsAgo(90) }, now);

        const after = await read();
        expect(after.since(before, `${name}_count`, labels)).toBe(1);
        expect(after.since(before, `${name}_sum`, labels)).toBe(90);
        expect(
          after.since(before, `${name}_bucket`, { ...labels, le: '60' }),
        ).toBe(0);
        expect(
          after.since(before, `${name}_bucket`, { ...labels, le: '300' }),
        ).toBe(1);
      },
    );

    it('erro na observação não propaga', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const before = await read();

      expect(() => observeClose({ priority: 'LOW' } as never)).not.toThrow();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(
        (await read()).since(before, 'treinadesk_ticket_close_seconds_count'),
      ).toBe(0);
    });

    it('tempo negativo (relógios diferentes) vira 0', async () => {
      const before = await read();
      const name = 'treinadesk_ticket_close_seconds';

      observeClose({ priority: 'LOW', createdAt: secondsAgo(-5) }, now);

      const after = await read();
      expect(after.since(before, `${name}_count`)).toBe(1);
      expect(after.since(before, `${name}_sum`)).toBe(0);
    });
  });
});
