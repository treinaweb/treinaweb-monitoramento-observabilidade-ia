import { Prisma } from '../generated/prisma/client.js';
import { serializeError } from './error-serializer.js';

const HASH = '$argon2id$v=19$segredo-do-banco';

const MULTILINE = [
  '',
  'Invalid `prisma.user.create()` invocation:',
  '',
  '{',
  '  data: {',
  `    passwordHash: "${HASH}",`,
  `at ${HASH} (uma linha da mensagem que imita o stack)`,
  '  }',
  '}',
].join('\n');

describe('serializeError', () => {
  it('Erro inesperado: type, stack e code quando é string', () => {
    const error = Object.assign(new TypeError('falhou'), { code: 'E_X' });

    const result = serializeError(error);

    expect(result.type).toBe('TypeError');
    expect(result.code).toBe('E_X');
    expect(result.stack).toContain('TypeError: falhou');
    expect(result.stack).toContain('error-serializer.spec');
  });

  it('omite code ausente ou que não é string', () => {
    expect(serializeError(new Error('x'))).not.toHaveProperty('code');
    expect(
      serializeError(Object.assign(new Error('x'), { code: 42 })),
    ).not.toHaveProperty('code');
  });

  it('só type, code e stack: meta, cause, body e outras propriedades ficam fora', () => {
    const error = Object.assign(new Error('corpo recusado'), {
      code: 'E_X',
      body: HASH,
      meta: { target: HASH },
      cause: new Error(HASH),
    });

    const result = serializeError(error);

    expect(Object.keys(result).sort()).toEqual(['code', 'stack', 'type']);
    expect(JSON.stringify(result)).not.toContain(HASH);
  });

  describe('Erro do acesso a dados com argumentos', () => {
    const errors: [string, Error][] = [
      [
        'PrismaClientValidationError',
        new Prisma.PrismaClientValidationError(MULTILINE, {
          clientVersion: '7',
        }),
      ],
      [
        'PrismaClientKnownRequestError',
        new Prisma.PrismaClientKnownRequestError(MULTILINE, {
          code: 'P2002',
          clientVersion: '7',
          meta: { target: [HASH] },
        }),
      ],
      [
        'DriverAdapterError',
        Object.assign(new Error(MULTILINE), { name: 'DriverAdapterError' }),
      ],
      ['DatabaseError', new (class DatabaseError extends Error {})(MULTILINE)],
    ];

    it.each(errors)(
      '%s: sem a mensagem, com as posições do stack',
      (type, error) => {
        const result = serializeError(error);

        expect(result.type).toBe(type);
        expect(JSON.stringify(result)).not.toContain(HASH);
        expect(JSON.stringify(result)).not.toContain('invocation');
        const lines = result.stack!.split('\n');
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.every((line) => /^\s*at /.test(line))).toBe(true);
      },
    );

    it('mantém o code', () => {
      expect(serializeError(errors[1][1]).code).toBe('P2002');
    });

    it('stack que não começa pela mensagem original também não a expõe', () => {
      const error = new Prisma.PrismaClientValidationError('original', {
        clientVersion: '7',
      });
      error.stack = `${MULTILINE}\n    at fn (arquivo.js:1:1)`;

      const result = serializeError(error);

      expect(JSON.stringify(result)).not.toContain(HASH);
    });
  });

  it.each([
    ['texto', 'string'],
    [{ senha: HASH }, 'object'],
    [null, 'null'],
    [undefined, 'undefined'],
  ])('valor não-Error (%j) vira só o tipo', (value, type) => {
    expect(serializeError(value)).toEqual({ type });
  });
});
