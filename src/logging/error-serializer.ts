export interface SerializedError {
  type?: string;
  code?: string;
  stack?: string;
}

// Erros do acesso a dados: a mensagem pode trazer os argumentos da consulta
// (inclusive passwordHash), mesmo com errorFormat: 'minimal' no Prisma.
const DATA_ACCESS_ERROR = /^(PrismaClient|DriverAdapterError$|DatabaseError$)/;

// Uma posição do stack do V8: "    at fn (arquivo:1:2)", "    at arquivo:1:2",
// "    at new Promise (<anonymous>)" e "    at async Promise.all (index 0)".
const STACK_FRAME =
  /^\s+at .*(:\d+:\d+\)?|\(<anonymous>\)|\(index \d+\)|\(native\))$/;

// Lista de permitidos: só type, code e stack. meta, cause, body e qualquer
// outra propriedade ficam fora (o erro do body parser carrega o corpo recebido).
export function serializeError(error: unknown): SerializedError {
  if (!(error instanceof Error)) {
    return { type: error === null ? 'null' : typeof error };
  }

  const type = errorType(error);
  const { code } = error as { code?: unknown };
  const isDataAccess = [type, error.name, error.constructor.name].some((name) =>
    DATA_ACCESS_ERROR.test(name),
  );

  return {
    type,
    ...(typeof code === 'string' && { code }),
    stack: isDataAccess ? stackFrames(error.stack) : error.stack,
  };
}

// Nome da classe; o name próprio prevalece quando foi personalizado.
function errorType(error: Error): string {
  return /^error$/i.test(error.name) ? error.constructor.name : error.name;
}

// O stack do V8 repete a mensagem antes das posições. Só interessa a sequência
// final de posições: uma linha da mensagem que imite uma posição não passa.
function stackFrames(stack = ''): string {
  const lines = stack.split('\n');
  let start = lines.length;
  while (start > 0 && STACK_FRAME.test(lines[start - 1])) {
    start -= 1;
  }
  return lines.slice(start).join('\n');
}
