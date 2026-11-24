import { INestApplication } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { AppLogger } from '../../src/logging/app-logger.js';
import { createLogger } from '../../src/logging/create-logger.js';
import type { LogLevel } from '../../src/logging/log-level.js';
import { setupLogging } from '../../src/logging/request-logging.js';
import { setupHttpMetrics } from '../../src/metrics/http-metrics.js';
import { setupOpenApi } from '../../src/openapi/setup-openapi.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

export type Line = Record<string, unknown>;

export interface LoggedApp {
  app: INestApplication<App>;
  prisma: PrismaService;
  http: () => ReturnType<typeof request>;
  // Texto bruto de cada linha escrita no stdout.
  raw: string[];
  lines: () => Line[];
  clear: () => void;
  // Todas as linhas da requisição, depois que a linha dela foi emitida. A
  // linha sai no close da resposta, possivelmente depois de o supertest
  // resolver.
  linesOf: (requestId: string) => Promise<Line[]>;
  requestLine: (requestId: string) => Promise<Line>;
  eventsOf: (requestId: string) => Promise<Line[]>;
}

export const isRequestLine = (line: Line) => line.context === 'HTTP';

// Monta a app como o main.ts (logger, setupLogging,
// setupHttpMetrics, setupOpenApi), com as
// linhas gravadas em memória.
export async function createLoggedApp(
  options: {
    level?: LogLevel;
    configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
  } = {},
): Promise<LoggedApp> {
  const { level = 'info', configure = (builder) => builder } = options;
  const raw: string[] = [];
  const root = createLogger({
    level,
    destination: { write: (line) => raw.push(line) },
  });

  const moduleRef = await configure(
    Test.createTestingModule({ imports: [AppModule] }),
  )
    .setLogger(new AppLogger(root))
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  setupLogging(app, root);
  setupHttpMetrics(app);
  setupOpenApi(app);
  await app.listen(0);

  const lines = () => raw.map((line) => JSON.parse(line) as Line);
  const linesOf = async (requestId: string): Promise<Line[]> => {
    const deadline = Date.now() + 2000;
    for (;;) {
      const found = lines().filter((line) => line.requestId === requestId);
      if (found.some(isRequestLine)) return found;
      if (Date.now() > deadline) {
        throw new Error(`Nenhuma linha de requisição com ${requestId}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  return {
    app,
    prisma: app.get(PrismaService),
    http: () => request(app.getHttpServer()),
    raw,
    lines,
    clear: () => raw.splice(0),
    linesOf,
    requestLine: async (id) => (await linesOf(id)).find(isRequestLine)!,
    eventsOf: async (id) => (await linesOf(id)).filter((line) => line.event),
  };
}

export const requestIdOf = (res: { headers: Record<string, string> }) =>
  res.headers['x-request-id'];

export async function cleanDatabase(prisma: PrismaService) {
  await prisma.ticket.deleteMany();
  await prisma.category.deleteMany();
  await prisma.user.deleteMany();
}
