import { HYPOTHESES } from './config.js';
import { coOccurrence, firstIndex, pearson } from './stats.js';

function makeSignal(spec) {
  return {
    id: spec.id,
    hypothesis: spec.hypothesis,
    weight: spec.weight,
    candidateType: spec.candidateType,
    candidateId: spec.candidateId,
    metric: spec.metric,
    relation: spec.relation,
    observedValue: spec.observedValue,
    threshold: spec.threshold,
    fired: spec.fired,
    evaluable: spec.evaluable !== false,
    detail: spec.detail,
  };
}

function scoreSignals(signals) {
  const evaluable = signals.filter((signal) => signal.evaluable);
  const evaluableWeight = evaluable.reduce((sum, signal) => sum + signal.weight, 0);
  const fired = evaluable.filter((signal) => signal.fired);
  const firedWeight = fired.reduce((sum, signal) => sum + signal.weight, 0);
  return {
    evaluableWeight,
    firedWeight,
    score: evaluableWeight === 0 ? 0 : firedWeight / evaluableWeight,
    firedSignals: fired,
    signals,
  };
}

function buildCandidates(signals) {
  const grouped = new Map();
  for (const signal of signals.filter((item) => item.fired)) {
    const key = `${signal.candidateType}:${signal.candidateId}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        candidateType: signal.candidateType,
        candidateId: signal.candidateId,
        hypothesis: signal.hypothesis,
        contribution: 0,
        signalIds: [],
        evidence: [],
      });
    }
    const candidate = grouped.get(key);
    candidate.contribution += signal.weight;
    candidate.signalIds.push(signal.id);
    candidate.evidence.push({
      metric: signal.metric,
      relation: signal.relation,
      observedValue: signal.observedValue,
      threshold: signal.threshold,
      detail: signal.detail,
    });
  }
  return [...grouped.values()].sort((a, b) => b.contribution - a.contribution);
}

function correlation(series, latency) {
  return {
    cpu: pearson(latency, series.cpu),
    io: pearson(latency, series.io),
    hasCpuVariance: new Set(series.cpu).size > 1,
    hasIoVariance: new Set(series.io).size > 1,
  };
}

function evaluateSelf(service, model) {
  const signals = [];
  const { thresholds } = model;
  const serviceRef = `service:${service.serviceId}`;
  const push = (spec) => signals.push(makeSignal({ hypothesis: HYPOTHESES.SELF, ...spec }));

  push({
    id: 'self_cpu_quota_mean',
    weight: 0.25,
    candidateType: 'service',
    candidateId: serviceRef,
    metric: 'service.cpu.mean / tenantQuota.cpu',
    relation: '>',
    observedValue: service.quotaUtilization.cpu,
    threshold: thresholds.quotaUtilizationRatio,
    fired: service.quotaUtilization.cpu > thresholds.quotaUtilizationRatio,
    detail: `服务 ${service.serviceId} 平均 CPU 用量占租户配额比例`,
  });
  push({
    id: 'self_cpu_quota_peak',
    weight: 0.15,
    candidateType: 'service',
    candidateId: serviceRef,
    metric: 'service.cpu.p95 / tenantQuota.cpu',
    relation: '>',
    observedValue: service.peakQuotaUtilization.cpu,
    threshold: 0.95,
    fired: service.peakQuotaUtilization.cpu > 0.95,
    detail: `服务 ${service.serviceId} P95 CPU 用量占租户配额比例`,
  });
  push({
    id: 'self_io_quota_mean',
    weight: 0.25,
    candidateType: 'service',
    candidateId: serviceRef,
    metric: 'service.io.mean / tenantQuota.io',
    relation: '>',
    observedValue: service.quotaUtilization.io,
    threshold: thresholds.quotaUtilizationRatio,
    fired: service.quotaUtilization.io > thresholds.quotaUtilizationRatio,
    detail: `服务 ${service.serviceId} 平均 I/O 用量占租户配额比例`,
  });
  push({
    id: 'self_io_quota_peak',
    weight: 0.15,
    candidateType: 'service',
    candidateId: serviceRef,
    metric: 'service.io.p95 / tenantQuota.io',
    relation: '>',
    observedValue: service.peakQuotaUtilization.io,
    threshold: 0.95,
    fired: service.peakQuotaUtilization.io > 0.95,
    detail: `服务 ${service.serviceId} P95 I/O 用量占租户配额比例`,
  });

  const corr = correlation(service.rawUsage, service.latency);
  const ownCorrelation = Math.max(
    corr.hasCpuVariance ? corr.cpu : -1,
    corr.hasIoVariance ? corr.io : -1,
  );
  push({
    id: 'self_latency_usage_correlation',
    weight: 0.2,
    candidateType: 'service',
    candidateId: serviceRef,
    metric: 'pearson(service.latency, service.usage)',
    relation: '>=',
    observedValue: ownCorrelation,
    threshold: thresholds.strongCorrelation,
    fired: ownCorrelation >= thresholds.strongCorrelation,
    evaluable: corr.hasCpuVariance || corr.hasIoVariance,
    detail: '服务延迟与自身 CPU/I/O 用量的相关性',
  });

  return { hypothesis: HYPOTHESES.SELF, ...scoreSignals(signals), signals };
}

function evaluateNoisyNeighbor(service, model) {
  const signals = [];
  const { thresholds, node } = model;
  const push = (spec) => signals.push(makeSignal({ hypothesis: HYPOTHESES.NOISY_NEIGHBOR, ...spec }));
  const hasNeighbors = service.neighbors.contributions.length > 0;
  const neighborActive = service.neighbors.stats.cpu.mean > 0 || service.neighbors.stats.io.mean > 0;
  const neighborEvidenceAvailable = hasNeighbors && neighborActive;

  const cpuCo = coOccurrence(service.breachFlags, node.cpuSaturated);
  const ioCo = coOccurrence(service.breachFlags, node.ioSaturated);
  push({
    id: 'node_cpu_saturation_cooccurrence',
    weight: 0.15,
    candidateType: 'node',
    candidateId: `node:${model.input.nodeId}:cpu`,
    metric: 'cooccurrence(latencyBreach, node.cpuSaturated)',
    relation: '>=',
    observedValue: cpuCo,
    threshold: thresholds.coOccurrence,
    fired: cpuCo >= thresholds.coOccurrence,
    evaluable: neighborEvidenceAvailable,
    detail: `节点 ${model.input.nodeId} CPU 饱和与延迟越限的同现比例`,
  });
  push({
    id: 'node_io_saturation_cooccurrence',
    weight: 0.15,
    candidateType: 'node',
    candidateId: `node:${model.input.nodeId}:io`,
    metric: 'cooccurrence(latencyBreach, node.ioSaturated)',
    relation: '>=',
    observedValue: ioCo,
    threshold: thresholds.coOccurrence,
    fired: ioCo >= thresholds.coOccurrence,
    evaluable: neighborEvidenceAvailable,
    detail: `节点 ${model.input.nodeId} I/O 饱和与延迟越限的同现比例`,
  });

  const nodeCorr = correlation(node.raw, service.latency);
  push({
    id: 'node_cpu_latency_correlation',
    weight: 0.15,
    candidateType: 'node',
    candidateId: `node:${model.input.nodeId}:cpu`,
    metric: 'pearson(service.latency, node.cpu)',
    relation: '>=',
    observedValue: nodeCorr.cpu,
    threshold: thresholds.strongCorrelation,
    fired: nodeCorr.cpu >= thresholds.strongCorrelation,
    evaluable: nodeCorr.hasCpuVariance && neighborEvidenceAvailable,
    detail: '节点 CPU 压力与服务延迟的相关性',
  });
  push({
    id: 'node_io_latency_correlation',
    weight: 0.15,
    candidateType: 'node',
    candidateId: `node:${model.input.nodeId}:io`,
    metric: 'pearson(service.latency, node.io)',
    relation: '>=',
    observedValue: nodeCorr.io,
    threshold: thresholds.strongCorrelation,
    fired: nodeCorr.io >= thresholds.strongCorrelation,
    evaluable: nodeCorr.hasIoVariance && neighborEvidenceAvailable,
    detail: '节点 I/O 压力与服务延迟的相关性',
  });

  const top = service.neighbors.topTenant;
  const topQuota = top ? model.input.tenantQuotas[top.tenantId] : null;
  const cpuQuotaRatio = top && topQuota ? top.cpu / topQuota.cpu : 0;
  const ioQuotaRatio = top && topQuota ? top.io / topQuota.io : 0;
  push({
    id: 'neighbor_cpu_quota_usage',
    weight: 0.15,
    candidateType: top ? 'tenant' : 'none',
    candidateId: top ? `tenant:${top.tenantId}:cpu` : 'none',
    metric: 'neighbor.cpu.mean / tenantQuota.cpu',
    relation: '>',
    observedValue: cpuQuotaRatio,
    threshold: thresholds.neighborQuotaUtilizationRatio,
    fired: Boolean(top) && cpuQuotaRatio > thresholds.neighborQuotaUtilizationRatio,
    evaluable: Boolean(top),
    detail: top ? `邻居租户 ${top.tenantId} 平均 CPU 占其配额比例` : '没有可观测的邻居租户',
  });
  push({
    id: 'neighbor_io_quota_usage',
    weight: 0.15,
    candidateType: top ? 'tenant' : 'none',
    candidateId: top ? `tenant:${top.tenantId}:io` : 'none',
    metric: 'neighbor.io.mean / tenantQuota.io',
    relation: '>',
    observedValue: ioQuotaRatio,
    threshold: thresholds.neighborQuotaUtilizationRatio,
    fired: Boolean(top) && ioQuotaRatio > thresholds.neighborQuotaUtilizationRatio,
    evaluable: Boolean(top),
    detail: top ? `邻居租户 ${top.tenantId} 平均 I/O 占其配额比例` : '没有可观测的邻居租户',
  });

  const neighborCorr = correlation(service.neighbors.aggregate, service.latency);
  const neighborCorrValue = Math.max(
    neighborCorr.hasCpuVariance ? neighborCorr.cpu : -1,
    neighborCorr.hasIoVariance ? neighborCorr.io : -1,
  );
  const neighborCorrResource = neighborCorr.cpu >= neighborCorr.io ? 'cpu' : 'io';
  push({
    id: 'neighbor_aggregate_latency_correlation',
    weight: 0.15,
    candidateType: 'tenant',
    candidateId: top ? `tenant:${top.tenantId}:${neighborCorrResource}` : 'neighbors:aggregate',
    metric: 'pearson(service.latency, neighborAggregate.usage)',
    relation: '>=',
    observedValue: neighborCorrValue,
    threshold: thresholds.strongCorrelation,
    fired: neighborCorrValue >= thresholds.strongCorrelation,
    evaluable: neighborEvidenceAvailable && (neighborCorr.hasCpuVariance || neighborCorr.hasIoVariance),
    detail: '邻居租户聚合活动与服务延迟的相关性',
  });

  const scored = scoreSignals(signals);
  const neighborSpecificIds = [
    'neighbor_cpu_quota_usage',
    'neighbor_io_quota_usage',
    'neighbor_aggregate_latency_correlation',
  ];
  const hasNeighborEvidence = signals.some(
    (signal) => neighborSpecificIds.includes(signal.id) && signal.fired,
  );
  if (!hasNeighborEvidence) {
    scored.score = 0;
    scored.firedWeight = 0;
  }
  return { hypothesis: HYPOTHESES.NOISY_NEIGHBOR, ...scored, signals };
}

function evaluateUpstream(service, model) {
  const perDependency = service.dependencies.map((dependency) => {
    const signals = [];
    const push = (spec) => signals.push(makeSignal({ hypothesis: HYPOTHESES.UPSTREAM, ...spec }));
    const ref = `dependency:${dependency.dependencyId}`;

    push({
      id: `upstream_${dependency.dependencyId}_error_mean`,
      weight: 0.3,
      candidateType: 'dependency',
      candidateId: ref,
      metric: 'dependency.errorRate.mean',
      relation: '>',
      observedValue: dependency.meanErrorRate,
      threshold: model.thresholds.upstreamErrorRate,
      fired: dependency.meanErrorRate > model.thresholds.upstreamErrorRate,
      detail: `依赖 ${dependency.dependencyId} 平均错误率`,
    });
    push({
      id: `upstream_${dependency.dependencyId}_error_peak`,
      weight: 0.2,
      candidateType: 'dependency',
      candidateId: ref,
      metric: 'fraction(dependency.errorRate > threshold)',
      relation: '>',
      observedValue: dependency.errorFractionOverThreshold,
      threshold: 0.25,
      fired: dependency.errorFractionOverThreshold > 0.25,
      detail: `依赖 ${dependency.dependencyId} 错误率越限采样占比`,
    });
    push({
      id: `upstream_${dependency.dependencyId}_latency_ratio`,
      weight: 0.3,
      candidateType: 'dependency',
      candidateId: ref,
      metric: 'dependency.latency / dependency.baselineLatency',
      relation: '>',
      observedValue: dependency.latencyRatio,
      threshold: 1.2,
      fired: dependency.latencyRatio > 1.2,
      detail: `依赖 ${dependency.dependencyId} 延迟相对基线放大倍数`,
    });

    const firstError = firstIndex(dependency.errorRate, (value) => value > model.thresholds.upstreamErrorRate);
    const ordered = firstError !== null && firstError <= service.firstBreachIndex;
    push({
      id: `upstream_${dependency.dependencyId}_temporal_order`,
      weight: 0.2,
      candidateType: 'dependency',
      candidateId: ref,
      metric: 'firstIndex(dependency.errorRate > threshold) <= firstIndex(latencyBreach)',
      relation: '<=',
      observedValue: firstError,
      threshold: service.firstBreachIndex,
      fired: ordered,
      evaluable: firstError !== null,
      detail: `依赖 ${dependency.dependencyId} 错误出现时间不晚于服务越限时间`,
    });

    return { dependency, result: { hypothesis: HYPOTHESES.UPSTREAM, ...scoreSignals(signals), signals } };
  });

  if (perDependency.length === 0) return null;
  return perDependency
    .map((item) => item.result)
    .sort((a, b) => b.score - a.score || b.firedWeight - a.firedWeight)[0];
}

export function evaluateHypotheses(service, model) {
  const results = [
    evaluateSelf(service, model),
    evaluateNoisyNeighbor(service, model),
    evaluateUpstream(service, model),
  ].filter(Boolean);
  for (const result of results) {
    result.candidates = buildCandidates(result.signals);
  }
  return results;
}
