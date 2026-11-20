// Simulador de uso da TreinaDesk API (change 008-simulador-carga).
//
//   docker compose --profile load run --rm -e PROFILE=smoke load
//   k6 run -e BASE_URL=http://localhost:8080 -e ADMIN_EMAIL=... \
//     -e ADMIN_PASSWORD=... load/simulador.js
//
// Variáveis: BASE_URL, PROFILE (smoke|steady|ramp|spike), DURATION (steady),
// ERROR_RATE (0..1), ADMIN_EMAIL, ADMIN_PASSWORD, SIM_PASSWORD, SUMMARY_DIR.
import exec from 'k6/execution';
import { OPERATIONS, STATUSES, call, json } from './lib/api.js';
import { config } from './lib/config.js';
import {
  ACTIVE_CATEGORIES,
  INACTIVE_CATEGORY,
  supportEmail,
} from './lib/data.js';
import { adminJourney } from './lib/journeys/admin.js';
import { customerJourney } from './lib/journeys/customer.js';
import { supportJourney } from './lib/journeys/support.js';
import { MAX_SUPPORT_AGENTS, PROFILES } from './lib/profiles.js';

// Operações que todo smoke precisa exercitar (spec load-simulation).
const REQUIRED_OPERATIONS = [
  'POST /users',
  'POST /auth/login',
  'GET /categories',
  'POST /tickets',
  'GET /tickets',
  'GET /tickets/:id',
  'PATCH /tickets/:id/assign',
  'PATCH /tickets/:id/status',
  'POST /tickets/:id/comments',
  'GET /tickets/:id/comments',
  'GET /users',
];

function buildThresholds() {
  const thresholds = {};
  // Thresholds sempre verdadeiros só para as submétricas por operação e por
  // status aparecerem no resumo (o k6 só calcula submétricas com threshold).
  for (const op of OPERATIONS) {
    thresholds[`http_reqs{name:${op}}`] = ['count>=0'];
    thresholds[`http_req_duration{name:${op}}`] = ['p(95)>=0'];
  }
  for (const status of STATUSES) {
    thresholds[`sim_status{status:${status}}`] = ['count>=0'];
  }
  thresholds.sim_logins = ['count>=0'];
  thresholds.sim_session_users = ['count>=0'];
  thresholds.sim_authenticated_requests = ['count>=0'];

  // Só o smoke reprova a execução; os perfis de carga geram sinais.
  if (config.profile === 'smoke') {
    thresholds.sim_server_errors = ['count<1'];
    thresholds.http_req_failed = ['rate<0.01'];
    for (const op of REQUIRED_OPERATIONS) {
      thresholds[`http_reqs{name:${op}}`] = ['count>0'];
    }
  } else {
    thresholds.sim_server_errors = ['count>=0'];
  }
  return thresholds;
}

export const options = {
  scenarios: PROFILES[config.profile](config.duration),
  thresholds: buildThresholds(),
  setupTimeout: '60s',
  // O resumo próprio (handleSummary) mostra a latência por operação.
  summaryTrendStats: ['avg', 'med', 'p(95)', 'max'],
};

// --- preparação (design D3) -------------------------------------------------

function abort(message) {
  exec.test.abort(`Preparação falhou: ${message}`);
}

function ensureSupportAgents(token) {
  const emails = [];
  for (let i = 1; i <= MAX_SUPPORT_AGENTS; i++) {
    const email = supportEmail(i);
    const res = call('POST', '/users/staff', {
      name: 'POST /users/staff',
      token,
      body: {
        name: `Atendente Sim ${i}`,
        email,
        password: config.simPassword,
        role: 'SUPPORT',
      },
      expect: [201, 409],
    });
    if (res.status !== 201 && res.status !== 409) {
      abort(`POST /users/staff respondeu ${res.status}`);
    }
    emails.push(email);
  }
  return emails;
}

function ensureCategory(token, existing, name, active) {
  let category = existing.find((c) => c.name === name);
  if (!category) {
    const res = call('POST', '/categories', {
      name: 'POST /categories',
      token,
      body: { name },
      expect: [201],
    });
    if (res.status !== 201) abort(`POST /categories respondeu ${res.status}`);
    category = json(res);
  }
  if (category.active !== active) {
    const res = call('PATCH', `/categories/${category.id}`, {
      name: 'PATCH /categories/:id',
      token,
      body: { active },
    });
    if (res.status !== 200) abort(`PATCH /categories respondeu ${res.status}`);
  }
  return category.id;
}

export function setup() {
  const login = call('POST', '/auth/login', {
    name: 'POST /auth/login',
    body: { email: config.adminEmail, password: config.adminPassword },
    expect: [200],
  });
  if (login.status !== 200) {
    abort(`login do ADMIN ${config.adminEmail} respondeu ${login.status}`);
  }
  const token = json(login).accessToken;

  const supportEmails = ensureSupportAgents(token);

  const listed = call('GET', '/categories', {
    name: 'GET /categories',
    token,
  });
  if (listed.status !== 200) abort(`GET /categories respondeu ${listed.status}`);
  const existing = json(listed);
  const active = ACTIVE_CATEGORIES.map((name) =>
    ensureCategory(token, existing, name, true),
  );
  const inactive = ensureCategory(token, existing, INACTIVE_CATEGORY, false);

  return {
    runId: Date.now().toString(36),
    supportEmails,
    categories: { active, inactive },
  };
}

// --- cenários ---------------------------------------------------------------

export function customer(data) {
  customerJourney(data);
}

export function support(data) {
  supportJourney(data);
}

export function admin() {
  adminJourney();
}

// --- resumo -----------------------------------------------------------------

const count = (metrics, key) => metrics[key]?.values?.count ?? 0;

function collect(data) {
  const m = data.metrics;
  const operations = {};
  const latency = {};
  for (const op of OPERATIONS) {
    const n = count(m, `http_reqs{name:${op}}`);
    if (n === 0) continue;
    operations[op] = n;
    const d = m[`http_req_duration{name:${op}}`]?.values ?? {};
    latency[op] = { avg: d.avg, med: d.med, p95: d['p(95)'], max: d.max };
  }
  const status = {};
  for (const code of STATUSES) {
    const n = count(m, `sim_status{status:${code}}`);
    if (n > 0) status[String(code)] = n;
  }
  return {
    profile: config.profile,
    baseUrl: config.baseUrl,
    errorRate: config.errorRate,
    requests: count(m, 'http_reqs'),
    failedRate: m.http_req_failed?.values?.rate ?? 0,
    droppedIterations: count(m, 'dropped_iterations'),
    operations,
    latency,
    status,
    logins: count(m, 'sim_logins'),
    sessionUsers: count(m, 'sim_session_users'),
    authenticatedRequests: count(m, 'sim_authenticated_requests'),
    serverErrors: count(m, 'sim_server_errors'),
    injectedErrors: count(m, 'sim_injected_errors'),
  };
}

const ms = (value) => (value === undefined ? '-' : `${value.toFixed(1)}ms`);

function text(summary, data) {
  const lines = [];
  lines.push('');
  lines.push(`TreinaDesk simulador - perfil ${summary.profile} (${summary.baseUrl})`);
  lines.push(
    `  requisições: ${summary.requests}   inesperadas: ${(summary.failedRate * 100).toFixed(2)}%` +
      `   5xx/conexão: ${summary.serverErrors}   erros injetados: ${summary.injectedErrors}` +
      `   iterações descartadas: ${summary.droppedIterations}`,
  );
  lines.push(
    `  status: ${Object.entries(summary.status)
      .map(([code, n]) => `${code}=${n}`)
      .join('  ')}`,
  );
  lines.push(
    `  sessões: ${summary.logins} logins para ${summary.sessionUsers} usuários,` +
      ` ${summary.authenticatedRequests} requisições autenticadas`,
  );
  lines.push('');
  lines.push(
    `  ${'operação'.padEnd(32)}${'req'.padStart(7)}${'média'.padStart(11)}${'p95'.padStart(11)}${'máx'.padStart(11)}`,
  );
  for (const [op, n] of Object.entries(summary.operations)) {
    const l = summary.latency[op];
    lines.push(
      `  ${op.padEnd(32)}${String(n).padStart(7)}${ms(l.avg).padStart(11)}${ms(l.p95).padStart(11)}${ms(l.max).padStart(11)}`,
    );
  }
  const failed = Object.entries(data.metrics)
    .filter(([, metric]) => metric.thresholds)
    .flatMap(([name, metric]) =>
      Object.entries(metric.thresholds)
        .filter(([, t]) => !t.ok)
        .map(([expr]) => `${name}: ${expr}`),
    );
  if (failed.length > 0) {
    lines.push('');
    lines.push('  thresholds reprovados:');
    for (const f of failed) lines.push(`    - ${f}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function handleSummary(data) {
  const summary = collect(data);
  return {
    stdout: text(summary, data),
    [`${config.summaryDir}/summary-${config.profile}.json`]: JSON.stringify(
      summary,
      null,
      2,
    ),
  };
}
