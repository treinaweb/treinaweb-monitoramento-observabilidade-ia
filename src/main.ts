import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { AppLogger } from './logging/app-logger.js';
import { createLogger, type RootLogger } from './logging/create-logger.js';
import { serializeError } from './logging/error-serializer.js';
import { DEFAULT_LOG_LEVEL, resolveLogLevel } from './logging/log-level.js';
import { setupLogging } from './logging/request-logging.js';
import { setupHttpMetrics } from './metrics/http-metrics.js';
import { resolveMetricsPort } from './metrics/metrics-port.js';
import { MetricsServer } from './metrics/metrics-server.js';
import { setupOpenApi } from './openapi/setup-openapi.js';

// LOG_LEVEL inválida: registra a causa no formato dos demais logs e não sobe.
function createRootLogger(): RootLogger {
  try {
    return createLogger({ level: resolveLogLevel(process.env.LOG_LEVEL) });
  } catch (error) {
    createLogger({ level: DEFAULT_LOG_LEVEL }).fatal(
      { context: 'Bootstrap' },
      error instanceof Error ? error.message : 'LOG_LEVEL inválida',
    );
    process.exit(1);
  }
}

// METRICS_PORT inválida: idem.
function metricsPort(logger: RootLogger): number | null {
  try {
    return resolveMetricsPort(process.env.METRICS_PORT);
  } catch (error) {
    logger.fatal(
      { context: 'Bootstrap' },
      error instanceof Error ? error.message : 'METRICS_PORT inválida',
    );
    process.exit(1);
  }
}

async function bootstrap() {
  const logger = createRootLogger();
  // Só observa: o Node continua terminando o processo com código 1. Cobre
  // também promessas rejeitadas sem tratamento (ex.: porta em uso no listen).
  process.on('uncaughtExceptionMonitor', (error) => {
    logger.fatal(
      { context: 'Process', err: serializeError(error) },
      'Erro não tratado',
    );
  });

  const metrics = metricsPort(logger);

  // Logger no create, e não em useLogger: a falha ao inicializar também sai
  // em JSON.
  const app = await NestFactory.create(AppModule, {
    logger: new AppLogger(logger),
  });
  setupLogging(app, logger);
  setupHttpMetrics(app);
  setupOpenApi(app);
  // SIGTERM/SIGINT: para de aceitar conexões, conclui as requisições em
  // andamento e só então fecha o pool do banco (ver PrismaService).
  // useProcessExit: termina com código 0 em vez de reenviar o sinal ao
  // próprio processo (que sairia com 143).
  app.enableShutdownHooks([], { useProcessExit: true });
  // Antes da API: sem a porta de métricas, a instância não atende.
  if (metrics !== null) {
    await app.get(MetricsServer).listen(metrics);
  }
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
