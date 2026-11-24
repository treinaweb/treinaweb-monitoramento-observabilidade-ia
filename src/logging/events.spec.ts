import { Logger } from '@nestjs/common';
import { AppLogger } from './app-logger.js';
import { createLogger } from './create-logger.js';
import { EVENT_LEVELS, logEvent } from './events.js';
import { runWithRequestContext } from './request-context.js';

describe('logEvent', () => {
  const raw: string[] = [];
  const lines = () =>
    raw.map((line) => JSON.parse(line) as Record<string, unknown>);
  const logger = new Logger('TicketsService');

  beforeAll(() => {
    Logger.overrideLogger(
      new AppLogger(
        createLogger({
          level: 'trace',
          destination: { write: (line) => raw.push(line) },
        }),
      ),
    );
  });

  beforeEach(() => raw.splice(0));

  afterAll(() => Logger.overrideLogger(['error']));

  it('event e msg iguais ao nome, com o nível do catálogo e o contexto', () => {
    logEvent(logger, 'ticket.assigned', {
      ticketId: 't1',
      from: null,
      to: 's1',
    });

    expect(lines()[0]).toMatchObject({
      event: 'ticket.assigned',
      msg: 'ticket.assigned',
      level: 'info',
      context: 'TicketsService',
      ticketId: 't1',
      from: null,
      to: 's1',
    });
  });

  it('catálogo da spec, com os níveis', () => {
    expect(EVENT_LEVELS).toEqual({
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
    });
  });

  it('userId do evento prevalece sobre o do contexto', () => {
    runWithRequestContext(
      { requestId: 'r', req: { user: { id: 'u1', role: 'ADMIN' } } },
      () => logEvent(logger, 'auth.refresh.succeeded', { userId: 'u2' }),
    );

    expect(lines()[0]).toMatchObject({ userId: 'u2', requestId: 'r' });
  });

  it('campo fora do catálogo não compila', () => {
    logEvent(logger, 'comment.created', {
      ticketId: 't1',
      commentId: 'c1',
      isInternal: true,
      // @ts-expect-error o texto do comentário não é um campo do evento
      body: 'texto',
    });

    expect(lines()).toHaveLength(1);
  });

  it('em execução, um campo fora do catálogo também é descartado', () => {
    const ticket = { ticketId: 't1', from: null, to: 's1', title: 'segredo' };

    logEvent(logger, 'ticket.assigned', ticket);

    expect(raw.join('')).not.toContain('segredo');
  });
});
