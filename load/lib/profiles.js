// Perfis de carga (design D2). Os três cenários existem em todos os perfis;
// muda só a intensidade.
//
// customers: modelo aberto (ramping-arrival-rate). As visitas chegam no ritmo
//   configurado mesmo com a API lenta, então a saturação aparece nas métricas
//   em vez de se esconder (coordinated omission).
// support:   equipe fixa (constant-vus) trabalhando a fila.
// admin:     consultas eventuais (constant-arrival-rate).
//
// Números calibrados para 3 réplicas com 0.5 CPU (ver design).

function customers(stages, startRate, preAllocatedVUs, maxVUs) {
  return {
    executor: 'ramping-arrival-rate',
    exec: 'customer',
    startRate,
    timeUnit: '1s',
    stages,
    preAllocatedVUs,
    maxVUs,
    gracefulStop: '10s',
  };
}

function support(vus, duration) {
  return {
    executor: 'constant-vus',
    exec: 'support',
    vus,
    duration,
    gracefulStop: '10s',
  };
}

function admin(everySeconds, duration) {
  return {
    executor: 'constant-arrival-rate',
    exec: 'admin',
    rate: 1,
    timeUnit: `${everySeconds}s`,
    duration,
    preAllocatedVUs: 1,
    maxVUs: 2,
    gracefulStop: '10s',
  };
}

export const PROFILES = {
  smoke: () => ({
    customers: customers([{ target: 1, duration: '30s' }], 1, 4, 10),
    support: support(2, '30s'),
    admin: admin(5, '30s'),
  }),
  steady: (duration) => ({
    customers: customers([{ target: 3, duration }], 3, 10, 40),
    support: support(3, duration),
    admin: admin(10, duration),
  }),
  ramp: () => ({
    customers: customers(
      [
        { target: 60, duration: '8m' },
        { target: 60, duration: '2m' },
      ],
      1,
      20,
      120,
    ),
    support: support(5, '10m'),
    admin: admin(10, '10m'),
  }),
  spike: () => ({
    customers: customers(
      [
        { target: 2, duration: '2m' },
        { target: 30, duration: '10s' },
        { target: 30, duration: '50s' },
        { target: 2, duration: '10s' },
        { target: 2, duration: '1m50s' },
      ],
      2,
      20,
      200,
    ),
    support: support(3, '5m'),
    admin: admin(10, '5m'),
  }),
};

// Maior número de atendentes entre os perfis: o setup garante todos.
export const MAX_SUPPORT_AGENTS = 5;
