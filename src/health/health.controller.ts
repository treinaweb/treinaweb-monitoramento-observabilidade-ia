import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { hostname } from 'node:os';
import { Public } from '../auth/public.decorator.js';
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
  constructor(private readonly prisma: PrismaService) {}

  // Liveness: o processo atende requisições. Não consulta o banco, para que
  // uma queda do Postgres não faça o orquestrador reiniciar todas as réplicas.
  @Get('live')
  live() {
    return { status: 'ok', instance: hostname() };
  }

  // Readiness: a instância pode receber tráfego. O erro do banco é descartado
  // e nunca vai para a resposta (pode conter host, usuário e senha).
  @Get('ready')
  async ready() {
    if (!(await this.isDatabaseUp())) {
      throw new ServiceUnavailableException({
        status: 'error',
        checks: { database: 'down' },
      });
    }
    return { status: 'ok', checks: { database: 'up' } };
  }

  private async isDatabaseUp(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), DATABASE_TIMEOUT_MS);
    });
    const query = this.prisma.$queryRaw`SELECT 1`.then(
      () => true,
      () => false,
    );
    try {
      return await Promise.race([query, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
