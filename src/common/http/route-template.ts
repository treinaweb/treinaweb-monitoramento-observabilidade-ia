import type { Request } from 'express';

const UNMATCHED_ROUTE = 'unmatched';

// Sondas do balanceador e do orquestrador: chamadas o tempo todo, não são uso
// da API.
const PROBE_ROUTES = new Set(['/health/live', '/health/ready']);

// Template declarado na rota (/tickets/:id), igual nos logs e nas métricas. A
// URL nunca é usada: tem ids, cardinalidade alta e query string. Só existe
// depois que a rota foi resolvida: leia no fim da requisição.
export function routeTemplate(req: Request): string {
  const path: unknown = (req.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? path : UNMATCHED_ROUTE;
}

export function isProbe(route: string): boolean {
  return PROBE_ROUTES.has(route);
}
