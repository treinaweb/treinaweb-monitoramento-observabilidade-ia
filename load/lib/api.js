// Cliente HTTP do simulador (design D6).
//
// - User-Agent próprio: o tráfego sintético é filtrável nos logs.
// - tag "name" com o TEMPLATE da rota (GET /tickets/:id), nunca a URL com o
//   id: as métricas ficam agrupadas por operação, sem cardinalidade explosiva
//   quando forem enviadas ao Prometheus.
// - expectedStatuses por chamada: http_req_failed conta só o inesperado.
import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { config } from './config.js';

export const USER_AGENT = 'treinadesk-simulator/1.0';

// Respostas 5xx e falhas de conexão (status 0).
export const serverErrors = new Counter('sim_server_errors');
// Todas as respostas, com a tag "status".
export const statusCounter = new Counter('sim_status');
// Requisições com access token (para comparar com o número de logins).
export const authenticatedRequests = new Counter('sim_authenticated_requests');

// Operações exercidas pelo simulador (template da rota).
export const OPERATIONS = [
  'POST /users',
  'POST /users/staff',
  'GET /users',
  'POST /auth/login',
  'POST /auth/refresh',
  'GET /categories',
  'POST /categories',
  'PATCH /categories/:id',
  'POST /tickets',
  'GET /tickets',
  'GET /tickets/:id',
  'PATCH /tickets/:id/assign',
  'PATCH /tickets/:id/status',
  'POST /tickets/:id/comments',
  'GET /tickets/:id/comments',
];

export const STATUSES = [
  0, 200, 201, 204, 400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504,
];

/**
 * @param {string} method
 * @param {string} path  caminho real, com ids e query string
 * @param {object} opts
 * @param {string} opts.name      template da rota (tag "name")
 * @param {number[]} [opts.expect] status considerados normais (padrão [200])
 * @param {object} [opts.body]    corpo JSON
 * @param {string} [opts.token]   access token
 * @param {object} [opts.tags]    tags extras
 */
export function call(method, path, opts) {
  const { name, expect = [200], body, token, tags = {} } = opts;
  const headers = { 'User-Agent': USER_AGENT };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    authenticatedRequests.add(1);
  }

  const res = http.request(
    method,
    `${config.baseUrl}${path}`,
    body === undefined ? null : JSON.stringify(body),
    {
      headers,
      tags: { name, ...tags },
      responseCallback: http.expectedStatuses(...expect),
    },
  );

  statusCounter.add(1, { status: String(res.status) });
  if (res.status === 0 || res.status >= 500) {
    serverErrors.add(1, { name });
  }
  return res;
}

// Corpo JSON da resposta, ou null se não for JSON.
export function json(res) {
  try {
    return res.json();
  } catch {
    return null;
  }
}
