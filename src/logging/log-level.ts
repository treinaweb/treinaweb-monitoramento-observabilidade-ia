export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export const DEFAULT_LOG_LEVEL: LogLevel = 'info';

// Valor de LOG_LEVEL. Ausente ou vazia = info; inválida lança, para que a
// instância não suba com um nível diferente do que se quis configurar.
export function resolveLogLevel(raw: string | undefined): LogLevel {
  const value = raw?.trim();
  if (!value) {
    return DEFAULT_LOG_LEVEL;
  }
  const level = LOG_LEVELS.find((candidate) => candidate === value);
  if (!level) {
    throw new Error(
      `LOG_LEVEL inválida; valores aceitos: ${LOG_LEVELS.join(', ')}`,
    );
  }
  return level;
}
