import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { hostname } from 'node:os';
import { Public } from '../auth/public.decorator.js';
import { logEvent } from '../logging/events.js';
import { PrismaService } from '../prisma/prisma.service.js';

const DATABASE_TIMEOUT_MS = 2000;

// Rotas para o balanceador, o orquestrador e o monitoramento, não para os
// clientes da API: públicas e fora do documento OpenAPI. Nada aqui depende da
// plataforma (os.hostname() é o container, o pod ou o host, conforme onde
// a aplicação rodar).
@Public()
@ApiExcludeController()
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  // Último resultado desta instância: os eventos saem só na mudança.
  private databaseUp = true;

  constructor(private readonly prisma: PrismaService) {}

  // Liveness: o processo atende requisições. Não consulta o banco, para que
  // uma queda do Postgres não faça o orquestrador reiniciar todas as réplicas.
  @Get('live')
  live() {
    return { status: 'ok', instance: hostname() };
  }

  // Readiness: a instância pode receber tráfego. Do erro do banco só se usa o
  // código, no log: a mensagem pode conter host, usuário e senha.
  @Get('ready')
  async ready() {
    const failure = await this.checkDatabase();
    this.logTransition(failure);
    if (failure) {
      throw new ServiceUnavailableException({
        status: 'error',
        checks: { database: 'down' },
      });
    }
    return { status: 'ok', checks: { database: 'up' } };
  }

  private logTransition(failure: string | null): void {
    const databaseUp = failure === null;
    if (databaseUp === this.databaseUp) {
      return;
    }
    this.databaseUp = databaseUp;
    if (failure === null) {
      logEvent(this.logger, 'health.database.up', {});
    } else {
      logEvent(this.logger, 'health.database.down', { code: failure });
    }
  }

  // null = o banco respondeu; senão, o código da falha.
  private async checkDatabase(): Promise<string | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('TIMEOUT'), DATABASE_TIMEOUT_MS);
    });
    const query = this.prisma.$queryRaw`SELECT 1`.then(
      () => null,
      (error: unknown) => failureCode(error),
    );
    try {
      return await Promise.race([query, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
}
