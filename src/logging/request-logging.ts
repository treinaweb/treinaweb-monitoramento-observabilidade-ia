import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { RootLogger } from './create-logger.js';
import type { LogLevel } from './log-level.js';
import {
  logContext,
  runWithRequestContext,
  type ContextRequest,
} from './request-context.js';

const REQUEST_ID_HEADER = 'X-Request-Id';
const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
const USER_AGENT_MAX_LENGTH = 200;
const UNMATCHED_ROUTE = 'unmatched';
const PROBE_ROUTES = new Set(['/health/live', '/health/ready']);

type LoggedRequest = Request & ContextRequest;

// Chame logo após criar a app e ANTES do setupOpenApi. Um middleware de módulo
// não serve: o Nest registra o body parser e as rotas /docs antes dele, e um
// JSON malformado ou a documentação ficariam sem registro. Um interceptor
// também não: os guards respondem 401/403 antes.
export function setupLogging(app: INestApplication, logger: RootLogger): void {
  app.use((req: LoggedRequest, res: Response, next: NextFunction) => {
    const start = performance.now();
    const requestId = resolveRequestId(req.get(REQUEST_ID_HEADER));
    const context = { requestId, req };
    res.setHeader(REQUEST_ID_HEADER, requestId);

    // close ocorre uma vez, com a resposta concluída ou não.
    res.once('close', () => {
      const aborted = !res.writableFinished;
      const route = routeTemplate(req);
      logger[aborted ? 'warn' : requestLevel(res.statusCode, route)](
        {
          // Explícito: o close pode rodar fora do contexto assíncrono.
          ...logContext(context),
          context: 'HTTP',
          method: req.method,
          route,
          ...(aborted ? { aborted } : { status: res.statusCode }),
          durationMs: Math.round((performance.now() - start) * 10) / 10,
          userAgent: req.get('User-Agent')?.slice(0, USER_AGENT_MAX_LENGTH),
        },
        aborted ? 'request aborted' : 'request completed',
      );
    });

    runWithRequestContext(context, next);
  });
}

function resolveRequestId(received: string | undefined): string {
  return received && VALID_REQUEST_ID.test(received) ? received : randomUUID();
}

// Template declarado na rota (/tickets/:id). A URL nunca é registrada: tem
// ids, cardinalidade alta e query string.
function routeTemplate(req: Request): string {
  const path: unknown = (req.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? path : UNMATCHED_ROUTE;
}

function requestLevel(status: number, route: string): LogLevel {
  if (status >= 500) return 'error';
  if (status >= 400) return 'warn';
  if (status >= 200 && status < 300 && PROBE_ROUTES.has(route)) return 'debug';
  return 'info';
}
