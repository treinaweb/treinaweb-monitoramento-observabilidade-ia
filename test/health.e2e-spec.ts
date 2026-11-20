import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { setupOpenApi } from './../src/openapi/setup-openapi.js';

describe('Health (e2e)', () => {
  let app: INestApplication<App>;
  const originalNodeEnv = process.env.NODE_ENV;

  const createApp = async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const instance =
      moduleFixture.createNestApplication<INestApplication<App>>();
    setupOpenApi(instance);
    await instance.init();
    return instance;
  };

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  describe('Liveness da instância', () => {
    it('Instância viva: GET /health/live sem token responde 200', async () => {
      const res = await request(app.getHttpServer())
        .get('/health/live')
        .expect(200);

      expect(res.body).toEqual({ status: 'ok', instance: expect.any(String) });
      expect(res.body.instance.length).toBeGreaterThan(0);
    });
  });

  describe('Readiness da instância', () => {
    it('Instância pronta: GET /health/ready sem token responde 200', async () => {
      const res = await request(app.getHttpServer())
        .get('/health/ready')
        .expect(200);

      expect(res.body).toEqual({ status: 'ok', checks: { database: 'up' } });
    });
  });

  describe('Rotas de saúde independentes da autenticação', () => {
    it.each(['/health/live', '/health/ready'])(
      'Token inválido é ignorado em %s',
      async (path) => {
        await request(app.getHttpServer())
          .get(path)
          .set('Authorization', 'Bearer token-invalido')
          .expect(200);
      },
    );

    it('Saúde disponível em produção', async () => {
      process.env.NODE_ENV = 'production';
      const prodApp = await createApp();
      try {
        await request(prodApp.getHttpServer()).get('/health/live').expect(200);
        await request(prodApp.getHttpServer()).get('/health/ready').expect(200);
      } finally {
        await prodApp.close();
      }
    });
  });

  describe('Rotas de saúde fora da documentação', () => {
    it('Documento OpenAPI sem rotas de saúde', async () => {
      const res = await request(app.getHttpServer())
        .get('/docs-json')
        .expect(200);

      expect(Object.keys(res.body.paths)).not.toContain('/health/live');
      expect(Object.keys(res.body.paths)).not.toContain('/health/ready');
    });
  });
});
