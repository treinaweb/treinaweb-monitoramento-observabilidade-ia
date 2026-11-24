import { hostname } from 'node:os';
import { pino, type DestinationStream, type Logger } from 'pino';
import { serializeError } from './error-serializer.js';
import type { LogLevel } from './log-level.js';
import { logContext } from './request-context.js';

export interface CreateLoggerOptions {
  level: LogLevel;
  // Só para os testes; o padrão é o stdout.
  destination?: DestinationStream;
}

// Único arquivo que conhece o pino. Escrita síncrona no stdout, sem transports
// em worker: nenhuma linha se perde no encerramento, e funciona em serverless.
export function createLogger({
  level,
  destination = pino.destination({ dest: 1, sync: true }),
}: CreateLoggerOptions): Logger {
  return pino(
    {
      level,
      base: { instance: hostname() },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      // O serializador padrão do pino incluiria mensagem, cause e propriedades.
      serializers: {
        err: (err: unknown) =>
          err instanceof Error ? serializeError(err) : err,
      },
      mixin: () => logContext(),
    },
    destination,
  );
}

export type { Logger as RootLogger } from 'pino';
