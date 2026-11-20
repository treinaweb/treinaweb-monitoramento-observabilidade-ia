// Sessão por usuário virtual (design D5).
//
// Variáveis de módulo no k6 são por VU e persistem entre iterações: cada VU
// faz login uma vez, reusa o access token e o renova por POST /auth/refresh
// antes de expirar. Logar a cada requisição mediria só o argon2 da API.
import encoding from 'k6/encoding';
import { Counter } from 'k6/metrics';
import { call, json } from './api.js';

// Logins de sessão (os injetados como erro não contam).
export const logins = new Counter('sim_logins');
// Usuários distintos que abriram sessão.
export const sessionUsers = new Counter('sim_session_users');

const REFRESH_MARGIN_SECONDS = 60;

let current = null; // { email, password, accessToken, refreshToken, exp }

function expiryOf(accessToken) {
  const payload = JSON.parse(
    encoding.b64decode(accessToken.split('.')[1], 'rawurl', 's'),
  );
  return payload.exp;
}

function store(email, password, body) {
  current = {
    email,
    password,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    exp: expiryOf(body.accessToken),
  };
}

function login(email, password) {
  const res = call('POST', '/auth/login', {
    name: 'POST /auth/login',
    body: { email, password },
  });
  const body = json(res);
  if (res.status !== 200 || !body) {
    current = null;
    return false;
  }
  logins.add(1);
  if (!current || current.email !== email) sessionUsers.add(1);
  store(email, password, body);
  return true;
}

function refresh() {
  const res = call('POST', '/auth/refresh', {
    name: 'POST /auth/refresh',
    body: { refreshToken: current.refreshToken },
    expect: [200, 401],
  });
  const body = json(res);
  if (res.status !== 200 || !body) return false;
  store(current.email, current.password, body);
  return true;
}

/**
 * Access token válido para o usuário, abrindo ou renovando a sessão.
 * Devolve null se o login falhar.
 */
export function token(email, password) {
  if (!current || current.email !== email) {
    return login(email, password) ? current.accessToken : null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (current.exp - now < REFRESH_MARGIN_SECONDS && !refresh()) {
    return login(email, password) ? current.accessToken : null;
  }
  return current.accessToken;
}

/**
 * Executa uma chamada autenticada; num 401 inesperado (sessão revogada),
 * refaz o login uma vez e repete.
 */
export function authed(email, password, method, path, opts) {
  const accessToken = token(email, password);
  if (!accessToken) return null;
  const res = call(method, path, {
    ...opts,
    token: accessToken,
    expect: [...(opts.expect ?? [200]), 401],
  });
  if (res.status !== 401) return res;
  current = null;
  const retry = token(email, password);
  if (!retry) return res;
  return call(method, path, { ...opts, token: retry });
}

// Usuário da sessão atual (para erros injetados com a própria conta).
export function currentEmail() {
  return current?.email ?? null;
}
