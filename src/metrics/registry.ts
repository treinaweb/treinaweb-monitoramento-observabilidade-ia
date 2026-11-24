import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  type LabelValues,
  Registry,
} from '@prometheus-io/client';

// Único arquivo que conhece a biblioteca de métricas. Um registro por
// processo: cada instância expõe só o que ela viu, e quem soma é a consulta.
export const registry = new Registry();

type Labels<L extends string> = Record<L, string>;

// combinations: todos os valores possíveis das labels. Cada série nasce em
// zero; sem isso, a primeira ocorrência criaria a série já em 1 e rate() e
// increase() não a veriam. Também limita as labels a valores finitos.
export function createCounter<L extends string = never>(
  name: string,
  help: string,
  combinations: readonly Labels<L>[] = [{} as Labels<L>],
): Counter<L> {
  const counter = new Counter<L>({
    name,
    help,
    labelNames: Object.keys(combinations[0]) as L[],
    registers: [registry],
  });
  for (const labels of combinations) counter.inc(labels as LabelValues<L>, 0);
  return counter;
}

export function createHistogram<L extends string>(
  name: string,
  help: string,
  labelNames: readonly L[],
  buckets: number[],
): Histogram<L> {
  return new Histogram<L>({
    name,
    help,
    labelNames,
    buckets,
    registers: [registry],
  });
}

// collect: calcula o valor na hora da leitura.
export function createGauge<L extends string = never>(
  name: string,
  help: string,
  labelNames: readonly L[] = [],
  collect?: (gauge: Gauge<L>) => void,
): Gauge<L> {
  return new Gauge<L>({
    name,
    help,
    labelNames,
    registers: [registry],
    ...(collect && {
      collect() {
        collect(this);
      },
    }),
  });
}

let runtimeStarted = false;

// Métricas do processo e do Node. Só quando alguém vai lê-las, e uma vez por
// processo: elas ligam observadores do runtime.
export function startRuntimeMetrics(): void {
  if (runtimeStarted) return;
  runtimeStarted = true;
  collectDefaultMetrics({ register: registry });
}
