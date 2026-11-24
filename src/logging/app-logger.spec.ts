import { Logger } from '@nestjs/common';
import { hostname } from 'node:os';
import { AppLogger } from './app-logger.js';
import { createLogger } from './create-logger.js';
import type { LogLevel } from './log-level.js';
import { runWithRequestContext } from './request-context.js';

type Line = Record<string, unknown>;

function setup(level: LogLevel = 'trace') {
  const raw: string[] = [];
  const logger = new AppLogger(
    createLogger({ level, destination: { write: (s) => raw.push(s) } }),
  );
  return {
    logger,
    raw,
    lines: () => raw.map((line) => JSON.parse(line) as Line),
  };
}

describe('AppLogger', () => {
  it('Campos comuns presentes', () => {
    const { logger, lines } = setup();

    logger.log('mensagem', 'MeuService');

    expect(lines()).toEqual([
      {
        time: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
        level: 'info',
        instance: hostname(),
        context: 'MeuService',
        msg: 'mensagem',
      },
    ]);
  });

  it.each([
    ['fatal', 'fatal'],
    ['error', 'error'],
    ['warn', 'warn'],
    ['log', 'info'],
    ['debug', 'debug'],
    ['verbose', 'trace'],
  ] as const)('%s do Nest vira %s', (method, level) => {
    const { logger, lines } = setup();

    logger[method]('m', 'Ctx');

    expect(lines()[0]).toMatchObject({ level, msg: 'm', context: 'Ctx' });
  });

  it('Nível padrão: info sai e debug não', () => {
    const { logger, lines } = setup('info');

    logger.debug('oculta');
    logger.log('visível');

    expect(lines().map((line) => line.msg)).toEqual(['visível']);
  });

  it('objeto simples vira campos na raiz', () => {
    const { logger, lines } = setup();

    logger.log('m', { ticketId: 't1', from: null }, 'Ctx');

    expect(lines()[0]).toMatchObject({
      ticketId: 't1',
      from: null,
      context: 'Ctx',
    });
  });

  it('Campo adicional com nome reservado: descartado, sem chave duplicada', () => {
    const { logger, raw, lines } = setup();

    runWithRequestContext({ requestId: 'req-1', req: {} }, () =>
      logger.log(
        'original',
        {
          level: 'x',
          time: 1,
          msg: 'outra',
          instance: 'y',
          context: 'z',
          requestId: 'falso',
          extra: 1,
        },
        'Ctx',
      ),
    );

    expect(lines()[0]).toMatchObject({
      level: 'info',
      msg: 'original',
      instance: hostname(),
      context: 'Ctx',
      requestId: 'req-1',
      extra: 1,
    });
    for (const key of [
      'level',
      'time',
      'msg',
      'instance',
      'context',
      'requestId',
    ]) {
      expect(raw[0].split(`"${key}":`)).toHaveLength(2);
    }
  });

  it('Texto com quebra de linha: uma única linha', () => {
    const { logger, raw, lines } = setup();

    logger.error(new Error('linha 1\nlinha 2'), undefined, 'ExceptionsHandler');

    expect(raw).toHaveLength(1);
    expect(raw[0].trimEnd()).not.toContain('\n');
    expect(lines()[0]).toMatchObject({
      level: 'error',
      context: 'ExceptionsHandler',
      msg: 'Erro não tratado',
      err: {
        type: 'Error',
        stack: expect.stringContaining('linha 1\nlinha 2'),
      },
    });
  });

  it('error(mensagem, stack, contexto): o stack vira err.stack', () => {
    const { logger, lines } = setup();

    logger.error('falhou', 'Error: x\n    at a.js:1:1', 'Ctx');

    expect(lines()[0]).toMatchObject({
      msg: 'falhou',
      context: 'Ctx',
      err: { stack: 'Error: x\n    at a.js:1:1' },
    });
  });

  it.each(['texto lançado', 'aviso'])(
    'mensagem de texto é mantida: %s',
    (message) => {
      const { logger, lines } = setup();

      logger.error(message, undefined, 'Ctx');

      expect(lines()[0].msg).toBe(message);
      expect(lines()[0]).not.toHaveProperty('err');
    },
  );

  it('objeto como mensagem não é serializado', () => {
    const { logger, raw, lines } = setup();

    logger.error({ senha: 'segredo-unico' }, undefined, 'ExceptionsHandler');

    expect(lines()[0]).toMatchObject({
      msg: 'Erro não tratado',
      err: { type: 'object' },
    });
    expect(raw[0]).not.toContain('segredo-unico');
  });

  it('Error passado como campo err usa o mesmo serializador', () => {
    const { logger, raw, lines } = setup();
    const err = Object.assign(new Error('x'), {
      name: 'PrismaClientValidationError',
      stack: 'segredo-unico\n    at f (a.js:1:1)',
      body: 'segredo-unico',
    });

    logger.error('falhou', { err }, 'Ctx');

    expect(lines()[0].err).toEqual({
      type: 'PrismaClientValidationError',
      stack: '    at f (a.js:1:1)',
    });
    expect(raw[0]).not.toContain('segredo-unico');
  });

  it('dois registros no mesmo contexto: os campos do primeiro não vazam', () => {
    const { logger, lines } = setup();

    runWithRequestContext({ requestId: 'req-1', req: {} }, () => {
      logger.log('um', { ticketId: 't1' }, 'A');
      logger.log('dois', 'B');
    });

    expect(lines()[0]).toMatchObject({ requestId: 'req-1', ticketId: 't1' });
    expect(lines()[1]).toMatchObject({ requestId: 'req-1', msg: 'dois' });
    expect(lines()[1]).not.toHaveProperty('ticketId');
  });

  it('do usuário autenticado, só id e role; lidos no momento do registro', () => {
    const { logger, raw, lines } = setup();
    const req: { user?: { id: string; role: string; email: string } } = {};

    runWithRequestContext({ requestId: 'req-1', req }, () => {
      logger.log('antes');
      req.user = { id: 'u1', role: 'ADMIN', email: 'unico@teste.com' };
      logger.log('depois');
    });

    expect(lines()[0]).not.toHaveProperty('userId');
    expect(lines()[1]).toMatchObject({ userId: 'u1', role: 'ADMIN' });
    expect(raw.join('')).not.toContain('unico@teste.com');
  });

  it('campo explícito userId prevalece sobre o do contexto', () => {
    const { logger, lines } = setup();

    runWithRequestContext(
      { requestId: 'r', req: { user: { id: 'u1', role: 'ADMIN' } } },
      () => logger.log('m', { userId: 'u2' }, 'Ctx'),
    );

    expect(lines()[0].userId).toBe('u2');
  });

  it('funciona como logger do Nest: new Logger(contexto)', () => {
    const { logger, lines } = setup();
    Logger.overrideLogger(logger);
    try {
      new Logger('AuthService').warn('evento', { reason: 'x' });
    } finally {
      Logger.overrideLogger(['error']);
    }

    expect(lines()[0]).toMatchObject({
      level: 'warn',
      msg: 'evento',
      reason: 'x',
      context: 'AuthService',
    });
  });
});
