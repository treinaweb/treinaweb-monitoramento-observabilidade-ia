import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { setupOpenApi } from './openapi/setup-openapi.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  setupOpenApi(app);
  // SIGTERM/SIGINT: para de aceitar conexões, conclui as requisições em
  // andamento e só então fecha o pool do banco (ver PrismaService).
  // useProcessExit: termina com código 0 em vez de reenviar o sinal ao
  // próprio processo (que sairia com 143).
  app.enableShutdownHooks([], { useProcessExit: true });
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
