import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor() {
    super({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
      // Sem o trecho do código-fonte na mensagem. Não remove os argumentos da
      // consulta: quem os tira dos logs é o serializeError (src/logging).
      errorFormat: 'minimal',
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  // Não use onModuleDestroy: no app.close() ele roda antes de o servidor HTTP
  // drenar as requisições em andamento. onApplicationShutdown roda depois.
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
