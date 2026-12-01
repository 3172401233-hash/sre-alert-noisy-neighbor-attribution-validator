import { HYPOTHESES, HYPOTHESIS_PRIORITY } from './config.js';
import { buildModel } from './summarize.js';
import { evaluateHypotheses } from './hypotheses.js';
import { validateInput } from './validate.js';
import { buildRecommendations } from './recommendations.js';

function chooseWinner(results, minConfidence) {
  const ranked = [...results].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.firedWeight !== a.firedWeight) return b.firedWeight - a.firedWeight;
    const orderDiff = HYPOTHESIS_PRIORITY.indexOf(a.hypothesis) - HYPOTHESIS_PRIORITY.indexOf(b.hypothesis);
    return orderDiff;
  });
  const top = ranked[0];
  if (!top || top.score < minConfidence || top.firedWeight === 0) {
    return { hypothesis: HYPOTHESES.INDETERMINATE, score: top?.score ?? 0, firedWeight: 0, signals: top?.signals ?? [], candidates: [] };
  }
  return top;
}

function rationaleFor(hypothesis, service, winner) {
  if (hypothesis === HYPOTHESES.NOISY_NEIGHBOR) {
    const tenant = service.neighbors.topTenant;
    return tenant
      ? `服务 ${service.serviceId} 的延迟与节点饱和及邻居租户 ${tenant.tenantId} 的 CPU/I/O 活动同现，判定为共享节点噪声`
      : `服务 ${service.serviceId} 的延迟与节点资源饱和同现，判定为共享节点噪声`;
  }
  if (hypothesis === HYPOTHESES.UPSTREAM) {
    return `服务 ${service.serviceId} 越限前上游依赖已出现错误率或延迟升高，判定为上游传播`;
  }
  if (hypothesis === HYPOTHESES.SELF) {
    return `服务 ${service.serviceId} 自身 CPU/I/O 用量接近或超过租户配额且与延迟相关，判定为自身资源耗尽`;
  }
  return `服务 ${service.serviceId} 的证据置信度不足（最高得分 ${winner.score.toFixed(2)}），无法确定根因`;
}

function severityFor(service) {
  const peakRatio = service.latencyStats.max / service.latencyThreshold;
  if (service.breachRatio >= 0.5 || peakRatio >= 2) return 'critical';
  if (service.breachRatio >= 0.2 || peakRatio >= 1.5) return 'warning';
  return 'minor';
}

function attributeService(service, model, isAlerted) {
  const results = evaluateHypotheses(service, model);
  const winner = chooseWinner(results, model.thresholds.minConfidence);
  const wrongAttribution = Boolean(isAlerted) && [
    HYPOTHESES.NOISY_NEIGHBOR,
    HYPOTHESES.UPSTREAM,
  ].includes(winner.hypothesis);

  return {
    serviceId: service.serviceId,
    tenantId: service.tenantId,
    isAlertedService: isAlerted,
    severity: severityFor(service),
    latency: {
      threshold: service.latencyThreshold,
      observedP95: service.latencyStats.p95,
      observedMax: service.latencyStats.max,
      breachRatio: service.breachRatio,
      firstBreachIndex: service.firstBreachIndex,
    },
    hypothesis: winner.hypothesis,
    confidence: Number(winner.score.toFixed(4)),
    wrongAttribution,
    rationale: rationaleFor(winner.hypothesis, service, winner),
    scores: Object.fromEntries(
      results.map((result) => [result.hypothesis, Number(result.score.toFixed(4))]),
    ),
    candidateAdjacentResources: winner.candidates,
    evidence: winner.signals
      .filter((signal) => signal.evaluable)
      .map((signal) => ({
        id: signal.id,
        hypothesis: signal.hypothesis,
        metric: signal.metric,
        relation: signal.relation,
        observedValue: signal.observedValue,
        threshold: signal.threshold,
        fired: signal.fired,
        detail: signal.detail,
      })),
    recommendations: buildRecommendations(winner, service, model),
  };
}

export function attribute(input, thresholdOverrides = {}) {
  validateInput(input);
  const model = buildModel(input, thresholdOverrides);
  const explicitAlerted = new Set(input.alertedServiceIds ?? []);
  const alertedServiceIds = explicitAlerted.size > 0
    ? explicitAlerted
    : new Set([input.services[0].serviceId]);

  const serviceReports = model.services.map((service) =>
    attributeService(service, model, alertedServiceIds.has(service.serviceId)),
  );

  const primary = serviceReports.find((report) => report.isAlertedService) ?? serviceReports[0];
  const candidates = serviceReports
    .flatMap((report) => report.candidateAdjacentResources)
    .sort((a, b) => b.contribution - a.contribution);

  const affectedServices = serviceReports
    .filter((report) => report.latency.breachRatio > 0)
    .map((report) => ({
      serviceId: report.serviceId,
      tenantId: report.tenantId,
      severity: report.severity,
      hypothesis: report.hypothesis,
      breachRatio: report.latency.breachRatio,
      wrongAttribution: report.wrongAttribution,
    }));

  const recommendations = [...new Set(primary.recommendations)];

  return {
    analyzedAt: input.analyzedAt ?? null,
    nodeId: input.nodeId,
    windowSize: input.windowSize,
    samplesAt: input.samplesAt,
    alertedServiceIds: [...alertedServiceIds],
    alertClassification: primary.hypothesis,
    wrongAttribution: primary.wrongAttribution,
    overallRationale: primary.rationale,
    neighborDataDerivedFromServices: model.neighborDerived,
    candidateAdjacentResources: candidates,
    affectedServices,
    serviceReports,
    recommendations,
  };
}
