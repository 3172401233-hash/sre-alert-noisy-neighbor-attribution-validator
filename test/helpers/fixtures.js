export const WINDOW_SIZE = 12;

export function timestamps(size = WINDOW_SIZE) {
  return Array.from({ length: size }, (_, index) => `2026-12-01T00:${String(index).padStart(2, '0')}:00Z`);
}

export function series(cpu, io) {
  return { cpu, io };
}

export function flatSeries(value, size = WINDOW_SIZE) {
  return series(
    new Array(size).fill(value),
    new Array(size).fill(value),
  );
}

export function burstSeries(baseline, burst, start = 4, end = 10, size = WINDOW_SIZE) {
  const values = new Array(size)
    .fill(null)
    .map((_, index) => (index >= start && index < end ? burst : baseline));
  return values;
}

export function latencyWindow(baseline, threshold, burst, start = 4, end = 10, size = WINDOW_SIZE) {
  return burstSeries(baseline, burst, start, end, size);
}

export function buildBaseInput() {
  return {
    nodeId: 1,
    windowSize: WINDOW_SIZE,
    analyzedAt: '2026-12-01T00:12:00Z',
    samplesAt: timestamps(),
    node: series(flatSeries(0.2).cpu, flatSeries(0.2).io),
    services: [],
    tenantQuotas: {},
    neighbors: [],
    dependencies: [],
    alertedServiceIds: [101],
  };
}

export function makeService({
  serviceId = 101,
  tenantId = 1,
  usage = flatSeries(0.1),
  latency = latencyWindow(40, 100, 160),
  latencyThreshold = 100,
} = {}) {
  return { serviceId, tenantId, usage, latency, latencyThreshold };
}
