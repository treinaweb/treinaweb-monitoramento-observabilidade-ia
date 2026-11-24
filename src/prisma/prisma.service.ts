import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { registerPool } from '../metrics/pool-metrics.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly unregisterPool: () => void;

  constructor() {
    // Pool próprio, para as métricas (o Prisma 7 não tem mais $metrics).
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    super({
      // Sem disposeExternalPool, o $disconnect não fecharia o pool.
      adapter: new PrismaPg(pool, { disposeExternalPool: true }),
      // Sem o trecho do código-fonte na mensagem. Não remove os argumentos da
      // consulta: quem os tira dos logs é o serializeError (src/logging).
      errorFormat: 'minimal',
    });
    this.unregisterPool = registerPool(pool);
  }

  async onModuleInit() {
    await this.$connect();
  }

  // Não use onModuleDestroy: no app.close() ele roda antes de o servidor HTTP
  // drenar as requisições em andamento. onApplicationShutdown roda depois.
  async onApplicationShutdown() {
    await this.$disconnect();
    this.unregisterPool();
  }
}
