// Configuração do simulador: só variáveis de ambiente (k6 run -e NOME=valor
// ou environment do Compose). Valor inválido lança erro no init, e o k6 sai
// com código diferente de zero antes de qualquer requisição à API.
import { PROFILES } from './profiles.js';

function fail(message) {
  throw new Error(`Configuração inválida: ${message}`);
}

function readErrorRate(raw) {
  const value = Number(raw);
  if (raw === '' || !Number.isFinite(value) || value < 0 || value > 1) {
    fail(`ERROR_RATE deve ser um número entre 0 e 1 (recebido "${raw}")`);
  }
  return value;
}

function readDuration(raw) {
  if (!/^\d+(s|m|h)$/.test(raw)) {
    fail(`DURATION deve ter o formato 30s, 10m ou 1h (recebido "${raw}")`);
  }
  return raw;
}

const env = (name, fallback) => {
  const value = __ENV[name];
  return value === undefined || value === '' ? fallback : value;
};

const profile = env('PROFILE', 'steady');
if (!PROFILES[profile]) {
  fail(
    `PROFILE deve ser um de ${Object.keys(PROFILES).join(', ')} (recebido "${profile}")`,
  );
}

const adminEmail = env('ADMIN_EMAIL', '');
const adminPassword = env('ADMIN_PASSWORD', '');
if (!adminEmail || !adminPassword) {
  fail('ADMIN_EMAIL e ADMIN_PASSWORD são obrigatórias');
}

const simPassword = env('SIM_PASSWORD', 'simulador-carga-123');
if (simPassword.length < 8) {
  fail('SIM_PASSWORD deve ter pelo menos 8 caracteres');
}

export const config = Object.freeze({
  baseUrl: env('BASE_URL', 'http://localhost:8080').replace(/\/+$/, ''),
  profile,
  duration: readDuration(env('DURATION', '10m')),
  errorRate: readErrorRate(env('ERROR_RATE', '0.05')),
  adminEmail,
  adminPassword,
  simPassword,
  summaryDir: env('SUMMARY_DIR', 'load/results'),
});
