import { createGauge } from './registry.js';

// Tipo estrutural: só o que é lido do pool do pg.
export interface PoolSource {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  options: { max: number };
}

// Um por PrismaService em uso: um só em produção; os e2e criam vários.
const pools = new Set<PoolSource>();

// Devolve a função que remove o pool, para o encerramento.
export function registerPool(pool: PoolSource): () => void {
  pools.add(pool);
  return () => void pools.delete(pool);
}

const sum = (read: (pool: PoolSource) => number) =>
  [...pools].reduce((total, pool) => total + read(pool), 0);

createGauge(
  'treinadesk_db_pool_connections',
  'Conexões do pool do banco: em uso (active) e ociosas (idle).',
  ['state'],
  (gauge) => {
    gauge.set(
      { state: 'active' },
      sum((pool) => pool.totalCount - pool.idleCount),
    );
    gauge.set(
      { state: 'idle' },
      sum((pool) => pool.idleCount),
    );
  },
);

createGauge(
  'treinadesk_db_pool_waiting_requests',
  'Operações à espera de uma conexão do pool.',
  [],
  (gauge) => gauge.set(sum((pool) => pool.waitingCount)),
);

createGauge(
  'treinadesk_db_pool_max_connections',
  'Máximo de conexões do pool.',
  [],
  (gauge) => gauge.set(sum((pool) => pool.options.max)),
);
