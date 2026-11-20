import { HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  let controller: HealthController;
  const prisma = { $queryRaw: jest.fn() };

  const DOWN = { status: 'error', checks: { database: 'down' } };

  beforeEach(async () => {
    jest.resetAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: PrismaService, useValue: prisma }],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('live', () => {
    it('Instância viva: status ok e instance não vazio', () => {
      const body = controller.live();

      expect(body).toEqual({ status: 'ok', instance: expect.any(String) });
      expect(body.instance.length).toBeGreaterThan(0);
    });

    it('Liveness independe do banco: não consulta o Prisma', () => {
      prisma.$queryRaw.mockRejectedValue(new Error('banco fora do ar'));

      expect(controller.live().status).toBe('ok');
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('ready', () => {
    it('Instância pronta: banco responde', async () => {
      prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

      await expect(controller.ready()).resolves.toEqual({
        status: 'ok',
        checks: { database: 'up' },
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('Banco indisponível: 503 com corpo fixo, sem a mensagem do banco', async () => {
      prisma.$queryRaw.mockRejectedValue(
        new Error(
          'connect ECONNREFUSED postgresql://postgres:segredo@db:5432/treinadesk',
        ),
      );

      const error = await controller.ready().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      const httpError = error as ServiceUnavailableException;
      expect(httpError.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect(httpError.getResponse()).toEqual(DOWN);
      expect(JSON.stringify(httpError.getResponse())).not.toMatch(
        /postgresql|segredo|ECONNREFUSED/,
      );
    });

    it('Banco indisponível: consulta sem resposta estoura o timeout de 2s', async () => {
      jest.useFakeTimers();
      prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));

      const result = controller.ready().catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(2000);
      const error = await result;

      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toEqual(
        DOWN,
      );
    });
  });
});
