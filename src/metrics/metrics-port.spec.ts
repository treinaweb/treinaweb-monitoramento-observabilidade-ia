import { resolveMetricsPort } from './metrics-port.js';

// Spec application-metrics, "Exposição em porta própria" e "Porta de métricas
// inválida".
describe('resolveMetricsPort', () => {
  it.each([undefined, '', '   '])('%j: métricas desligadas', (raw) => {
    expect(resolveMetricsPort(raw)).toBeNull();
  });

  it.each([
    ['1', 1],
    ['9464', 9464],
    [' 9464 ', 9464],
    ['65535', 65535],
  ])('%j → %d', (raw, port) => {
    expect(resolveMetricsPort(raw)).toBe(port);
  });

  it.each(['abc', '0', '-1', '65536', '1.5', '9464x', '0x10', '1e3'])(
    'Valor inválido (%j): lança e cita METRICS_PORT',
    (raw) => {
      expect(() => resolveMetricsPort(raw)).toThrow('METRICS_PORT');
    },
  );
});
