import type { LoggedApp } from './log-capture.js';
import { MetricsServer } from '../../src/metrics/metrics-server.js';

type Labels = Record<string, string>;

export interface Series {
  name: string;
  labels: Labels;
  value: number;
}

export interface Metrics {
  port: number;
  fetch: (path?: string) => Promise<Response>;
  text: () => Promise<string>;
  read: () => Promise<Snapshot>;
}

// Uma leitura de GET /metrics. O registro é do processo e vários testes
// acumulam nele: compare duas leituras em vez de esperar valores absolutos.
export class Snapshot {
  readonly series: Series[];

  constructor(readonly text: string) {
    this.series = text
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map(parseLine);
  }

  find(name: string, labels: Labels = {}): Series[] {
    return this.series.filter(
      (s) =>
        s.name === name &&
        Object.entries(labels).every(([key, value]) => s.labels[key] === value),
    );
  }

  // Soma das séries que casam; undefined se não houver nenhuma.
  value(name: string, labels: Labels = {}): number | undefined {
    const found = this.find(name, labels);
    return found.length
      ? found.reduce((total, s) => total + s.value, 0)
      : undefined;
  }

  since(before: Snapshot, name: string, labels: Labels = {}): number {
    return (this.value(name, labels) ?? 0) - (before.value(name, labels) ?? 0);
  }
}

function parseLine(line: string): Series {
  const match = /^([a-zA-Z_:][\w:]*)(?:\{(.*)\})? (\S+)$/.exec(line);
  if (!match) throw new Error(`Linha inválida: ${line}`);
  const labels: Labels = {};
  for (const [, key, value] of (match[2] ?? '').matchAll(
    /(\w+)="((?:[^"\\]|\\.)*)"/g,
  )) {
    labels[key] = value;
  }
  return { name: match[1], labels, value: Number(match[3]) };
}

// Abre a porta de métricas da app numa porta livre, como o main.ts faz com
// METRICS_PORT.
export async function openMetrics({ app }: Pick<LoggedApp, 'app'>) {
  const port = await app.get(MetricsServer).listen(0);
  const get = (path = '/metrics') => fetch(`http://127.0.0.1:${port}${path}`);
  const text = async () => (await get()).text();
  const metrics: Metrics = {
    port,
    fetch: get,
    text,
    read: async () => new Snapshot(await text()),
  };
  return metrics;
}

// Repete até a condição valer: a métrica sai no close da resposta,
// possivelmente depois de o supertest resolver.
export async function waitFor(
  condition: () => Promise<boolean>,
  message: string,
): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
