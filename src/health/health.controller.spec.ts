import {
  HttpStatus,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { registry } from '../metrics/registry.js';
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
    jest.restoreAllMocks();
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

  // Spec structured-logging, "Eventos de disponibilidade do banco".
  describe('eventos', () => {
    const SECRET = 'postgresql://postgres:segredo@db:5432/treinadesk';
    let log: jest.SpyInstance;
    let error: jest.SpyInstance;

    beforeEach(() => {
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    });

    const probe = () => controller.ready().catch(() => undefined);
    const fail = (code?: unknown) =>
      prisma.$queryRaw.mockRejectedValue(
        Object.assign(new Error(`falhou ${SECRET}`), { code }),
      );
    const succeed = () => prisma.$queryRaw.mockResolvedValue([]);

    it('banco disponível desde o início: nenhum evento', async () => {
      succeed();
      await probe();
      await probe();

      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });

    it('Queda do banco: 3 verificações, um evento com code e sem a conexão', async () => {
      fail('P1001');
      await probe();
      await probe();
      await probe();

      expect(error.mock.calls).toEqual([
        [
          'health.database.down',
          { event: 'health.database.down', code: 'P1001' },
        ],
      ]);
      expect(JSON.stringify(error.mock.calls)).not.toContain('segredo');
    });

    it.each([undefined, 42])('code %j vira UNKNOWN', async (code) => {
      fail(code);
      await probe();

      expect(error.mock.calls[0][1]).toMatchObject({ code: 'UNKNOWN' });
    });

    it('estouro do tempo: TIMEOUT', async () => {
      jest.useFakeTimers();
      prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));

      const result = probe();
      await jest.advanceTimersByTimeAsync(2000);
      await result;

      expect(error.mock.calls[0][1]).toMatchObject({ code: 'TIMEOUT' });
    });

    it('Volta do banco: um evento up, e uma nova queda gera outro down', async () => {
      fail('P1001');
      await probe();
      succeed();
      await probe();
      await probe();

      expect(log.mock.calls).toEqual([
        ['health.database.up', { event: 'health.database.up' }],
      ]);

      fail('P1001');
      await probe();
      expect(error).toHaveBeenCalledTimes(2);
    });

    // Spec application-metrics, "Disponibilidade do banco".
    it('Queda e volta do banco: treinadesk_database_up vai a 0 e volta a 1', async () => {
      const up = async () =>
        (await registry.getSingleMetricAsString('treinadesk_database_up'))
          .split('\n')
          .at(-1);

      succeed();
      await probe();
      fail('P1001');
      await probe();
      expect(await up()).toBe('treinadesk_database_up 0');

      succeed();
      await probe();
      expect(await up()).toBe('treinadesk_database_up 1');
    });
  });
});
