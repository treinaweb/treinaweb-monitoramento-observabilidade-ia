import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { isProbe, routeTemplate } from '../common/http/route-template.js';
import { createGauge, createHistogram } from './registry.js';

const ABORTED = 'aborted';

// 0.5 é o limite do alerta de latência. Login e cadastro (argon2) chegam a
// mais de 20 s sob carga, muito acima dos limites padrão da biblioteca.
const duration = createHistogram(
  'http_request_duration_seconds',
  'Duração das requisições da API, sem as sondas de saúde. ' +
    'status="aborted": canceladas pelo cliente.',
  ['method', 'route', 'status'],
  [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30],
);

const inFlight = createGauge(
  'http_requests_in_flight',
  'Requisições da API em andamento, incluindo as sondas de saúde.',
);

// Chame logo após o setupLogging e ANTES do setupOpenApi, pelos mesmos
// motivos dele. Separado do log: LOG_LEVEL não pode mudar a contagem.
export function setupHttpMetrics(app: INestApplication): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = performance.now();
    inFlight.inc();

    // close ocorre uma vez, com a resposta concluída ou não.
    res.once('close', () => {
      inFlight.dec();
      const route = routeTemplate(req);
      if (isProbe(route)) return;
      duration.observe(
        {
          method: req.method,
          route,
          status: res.writableFinished ? String(res.statusCode) : ABORTED,
        },
        (performance.now() - start) / 1000,
      );
    });

    next();
  });
}
