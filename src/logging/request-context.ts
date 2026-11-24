import { AsyncLocalStorage } from 'node:async_hooks';

// Tipo estrutural de propósito: src/logging não importa src/auth. O user tem
// outros campos (email), que nunca são lidos aqui.
export interface ContextRequest {
  user?: { id: string; role: string };
}

export interface RequestContext {
  requestId: string;
  req: ContextRequest;
}

export interface LogContext {
  requestId?: string;
  userId?: string;
  role?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(
  context: RequestContext,
  fn: () => T,
): T {
  return storage.run(context, fn);
}

// Campos da requisição em andamento. Devolve SEMPRE um objeto novo: o pino
// altera o objeto que o mixin devolve, e reaproveitá-lo vazaria os campos de
// um registro para os seguintes. O user é lido na hora do registro, porque o
// JwtAuthGuard só o preenche depois do middleware.
export function logContext(context = storage.getStore()): LogContext {
  if (!context) {
    return {};
  }
  const { requestId, req } = context;
  return {
    requestId,
    ...(req.user && { userId: req.user.id, role: req.user.role }),
  };
}
