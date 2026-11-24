import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registry, startRuntimeMetrics } from './registry.js';

// GET /metrics numa porta própria, fora da API: sem autenticação, OpenAPI nem
// log de requisição, e o balanceador não a alcança. Quem abre é o main.ts;
// um hook do Nest a abriria também nos e2e.
@Injectable()
export class MetricsServer implements OnApplicationShutdown {
  private readonly logger = new Logger(MetricsServer.name);
  private server?: Server;

  // Devolve a porta aberta (porta 0 = uma livre, para os testes). Rejeita se
  // não conseguir abrir.
  async listen(port: number): Promise<number> {
    startRuntimeMetrics();
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url?.split('?')[0] === '/metrics') {
        void this.respond(res);
      } else {
        res.writeHead(404).end();
      }
    });
    server.listen(port);
    await once(server, 'listening');
    this.server = server;
    return (server.address() as AddressInfo).port;
  }

  // Roda depois de o servidor da API drenar as requisições em andamento (ver
  // PrismaService): as métricas continuam legíveis até lá. O coletor mantém a
  // conexão aberta, então só o close() atrasaria o término do processo.
  async onApplicationShutdown() {
    const { server } = this;
    if (!server) return;
    this.server = undefined;
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }

  private async respond(res: ServerResponse): Promise<void> {
    try {
      const body = await registry.metrics();
      res.writeHead(200, { 'Content-Type': registry.contentType }).end(body);
    } catch (error) {
      this.logger.error(error);
      res.writeHead(500).end();
    }
  }
}
