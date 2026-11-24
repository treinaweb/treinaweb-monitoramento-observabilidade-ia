import { LoggerService } from '@nestjs/common';
import type { RootLogger } from './create-logger.js';
import { SerializedError, serializeError } from './error-serializer.js';
import type { LogLevel } from './log-level.js';

type Fields = Record<string, unknown>;

// Escritos só por esta camada: um campo com um destes nomes geraria uma chave
// duplicada no JSON ou falsificaria o registro.
const RESERVED_FIELDS = new Set([
  'time',
  'level',
  'instance',
  'msg',
  'context',
  'requestId',
]);

const UNHANDLED_ERROR = 'Erro não tratado';

// Logger do NestJS (o do framework e o de new Logger(X.name) dos services).
// O Nest chama (mensagem, ...campos, contexto), e em error() a segunda posição
// pode ser o stack.
export class AppLogger implements LoggerService {
  constructor(private readonly root: RootLogger) {}

  fatal(message: unknown, ...params: unknown[]): void {
    this.write('fatal', message, params);
  }

  error(message: unknown, ...params: unknown[]): void {
    this.write('error', message, params);
  }

  warn(message: unknown, ...params: unknown[]): void {
    this.write('warn', message, params);
  }

  log(message: unknown, ...params: unknown[]): void {
    this.write('info', message, params);
  }

  debug(message: unknown, ...params: unknown[]): void {
    this.write('debug', message, params);
  }

  verbose(message: unknown, ...params: unknown[]): void {
    this.write('trace', message, params);
  }

  private write(level: LogLevel, message: unknown, params: unknown[]): void {
    const { context, stack, fields } = parseParams(params);
    const isText = typeof message === 'string';

    let err: SerializedError | undefined;
    if (!isText) {
      err = serializeError(message);
    } else if (stack) {
      err = { stack };
    }

    this.root[level](
      { ...fields, ...(context && { context }), ...(err && { err }) },
      isText ? message : UNHANDLED_ERROR,
    );
  }
}

function parseParams(params: unknown[]) {
  const texts = params.filter((param) => typeof param === 'string');
  const fields: Fields = {};
  for (const param of params) {
    if (!isPlainObject(param)) continue;
    for (const [key, value] of Object.entries(param)) {
      if (!RESERVED_FIELDS.has(key)) fields[key] = value;
    }
  }
  // O contexto é o último texto; o que vier antes é o stack.
  return { context: texts.at(-1), stack: texts.at(-2), fields };
}

function isPlainObject(value: unknown): value is Fields {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
