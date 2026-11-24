const MAX_PORT = 65535;

// Valor de METRICS_PORT. Ausente ou vazia = null (sem métricas); inválida
// lança, para que a instância não suba sem as métricas que se quis expor.
export function resolveMetricsPort(raw: string | undefined): number | null {
  const value = raw?.trim();
  if (!value) {
    return null;
  }
  const port = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(port >= 1 && port <= MAX_PORT)) {
    throw new Error(
      `METRICS_PORT inválida; use um inteiro de 1 a ${MAX_PORT} ou deixe vazia`,
    );
  }
  return port;
}
