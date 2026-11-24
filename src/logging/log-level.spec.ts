import { LOG_LEVELS, resolveLogLevel } from './log-level.js';

describe('resolveLogLevel', () => {
  it.each([undefined, '', '  '])('Nível padrão: %j vira info', (raw) => {
    expect(resolveLogLevel(raw)).toBe('info');
  });

  it.each([...LOG_LEVELS])('aceita %s', (level) => {
    expect(resolveLogLevel(level)).toBe(level);
  });

  it('a lista de níveis é a da spec', () => {
    expect([...LOG_LEVELS]).toEqual([
      'fatal',
      'error',
      'warn',
      'info',
      'debug',
      'trace',
    ]);
  });

  it.each(['verboso', 'INFO', 'silent', '30'])(
    'Nível inválido: %s lança erro que lista os valores aceitos',
    (raw) => {
      expect(() => resolveLogLevel(raw)).toThrow(
        /LOG_LEVEL.*fatal, error, warn, info, debug, trace/,
      );
    },
  );
});
