// Jornada do administrador (design D4): consultas eventuais.
import { config } from '../config.js';
import { chance, pause } from '../data.js';
import { authed } from '../session.js';

export function adminJourney() {
  const request = (method, path, opts) =>
    authed(config.adminEmail, config.adminPassword, method, path, opts);

  const page = chance(0.3) ? 2 : 1;
  request('GET', `/users?page=${page}&limit=10`, { name: 'GET /users' });
  pause(0.2, 0.6);
  request('GET', '/categories', { name: 'GET /categories' });
  pause(0.2, 0.6);
  request('GET', '/tickets?limit=20', { name: 'GET /tickets' });
}
