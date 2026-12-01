import { DEFAULT_THRESHOLDS } from './config.js';
import { fractionOver, max, mean, p95 } from './stats.js';

function seriesStats(series, length) {
  return {
    cpu: {
      values: series.cpu.slice(0, length),
      mean: mean(series.cpu),
      p95: p95(series.cpu),
      max: max(series.cpu),
    },
    io: {
      values: series.io.slice(0, length),
      mean: mean(series.io),
      p95: p95(series.io),
      max: max(series.io),
    },
  };
}

function emptySeries(length) {
  return { cpu: new Array(length).fill(0), io: new Array(length).fill(0) };
}

function addSeries(target, source) {
  for (let i = 0; i < target.cpu.length; i += 1) {
    target.cpu[i] += source.cpu[i];
    target.io[i] += source.io[i];
  }
}

function buildTenantSeries(services, windowSize) {
  const tenants = new Map();
  for (const service of services) {
    if (!tenants.has(service.tenantId)) {
      tenants.set(service.tenantId, emptySeries(windowSize));
    }
    addSeries(tenants.get(service.tenantId), service.usage);
  }
  return tenants;
}

function buildNeighborSeries(input, tenantSeries, windowSize) {
  const raw = Array.isArray(input.neighbors) && input.neighbors.length > 0
    ? input.neighbors
    : null;
  const tenantIds = new Set([
    ...tenantSeries.keys(),
    ...(raw ? raw.map((neighbor) => neighbor.tenantId) : []),
  ]);
  const byTenant = new Map();
  for (const tenantId of tenantIds) {
    const series = raw
      ? raw.find((neighbor) => neighbor.tenantId === tenantId)?.usage ?? emptySeries(windowSize)
      : tenantSeries.get(tenantId) ?? emptySeries(windowSize);
    byTenant.set(tenantId, series);
  }
  return { byTenant, derived: raw === null };
}

function aggregateOtherTenants(byTenant, excludedTenantId, windowSize) {
  const aggregate = emptySeries(windowSize);
  const contributions = [];
  for (const [tenantId, series] of byTenant.entries()) {
    if (tenantId === excludedTenantId) continue;
    addSeries(aggregate, series);
    contributions.push({
      tenantId,
      cpu: mean(series.cpu),
      io: mean(series.io),
    });
  }
  contributions.sort((a, b) => (b.cpu + b.io) - (a.cpu + a.io));
  return { aggregate, contributions };
}

function summarizeDependency(dependency) {
  const errorValues = dependency.errorRate;
  const latencyRatio = dependency.latency / dependency.baselineLatency;
  return {
    dependencyId: dependency.dependencyId,
    serviceId: dependency.serviceId,
    errorRate: errorValues,
    meanErrorRate: mean(errorValues),
    p95ErrorRate: p95(errorValues),
    maxErrorRate: max(errorValues),
    errorFractionOverThreshold: fractionOver(errorValues, DEFAULT_THRESHOLDS.upstreamErrorRate),
    latency: dependency.latency,
    baselineLatency: dependency.baselineLatency,
    latencyRatio,
  };
}

export function buildModel(input, overrides = {}) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...overrides };
  const { windowSize } = input;

  const node = {
    raw: input.node,
    stats: seriesStats(input.node, windowSize),
    cpuSaturated: input.node.cpu.map((value) => value > thresholds.saturationRatio),
    ioSaturated: input.node.io.map((value) => value > thresholds.saturationRatio),
  };

  const tenantSeries = buildTenantSeries(input.services, windowSize);
  const { byTenant: neighborByTenant, derived } = buildNeighborSeries(input, tenantSeries, windowSize);

  const services = input.services.map((service) => {
    const latency = service.latency;
    const breachFlags = latency.map((value) => value > service.latencyThreshold);
    const quota = input.tenantQuotas[service.tenantId];
    const stats = seriesStats(service.usage, windowSize);
    const { aggregate, contributions } = aggregateOtherTenants(
      neighborByTenant,
      service.tenantId,
      windowSize,
    );
    return {
      serviceId: service.serviceId,
      tenantId: service.tenantId,
      latency,
      latencyThreshold: service.latencyThreshold,
      latencyStats: {
        mean: mean(latency),
        p95: p95(latency),
        max: max(latency),
      },
      breachFlags,
      firstBreachIndex: breachFlags.findIndex(Boolean),
      breachRatio: fractionOver(latency, service.latencyThreshold),
      rawUsage: service.usage,
      usage: stats,
      quota,
      quotaUtilization: {
        cpu: stats.cpu.mean / quota.cpu,
        io: stats.io.mean / quota.io,
      },
      peakQuotaUtilization: {
        cpu: stats.cpu.p95 / quota.cpu,
        io: stats.io.p95 / quota.io,
      },
      neighbors: {
        aggregate,
        contributions,
        topTenant: contributions[0] ?? null,
        stats: seriesStats(aggregate, windowSize),
      },
      dependencies: (input.dependencies ?? [])
        .filter((dependency) => dependency.serviceId === service.serviceId)
        .map(summarizeDependency),
    };
  });

  return {
    input,
    thresholds,
    windowSize,
    node,
    services,
    neighborDerived: derived,
  };
}
