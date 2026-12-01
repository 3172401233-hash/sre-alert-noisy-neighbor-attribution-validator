export const DEFAULT_THRESHOLDS = {
  saturationRatio: 0.85,
  quotaUtilizationRatio: 0.9,
  neighborQuotaUtilizationRatio: 0.75,
  strongCorrelation: 0.6,
  coOccurrence: 0.6,
  upstreamErrorRate: 0.05,
  minConfidence: 0.4,
};

export const HYPOTHESES = {
  SELF: 'self_resource_exhaustion',
  NOISY_NEIGHBOR: 'noisy_neighbor',
  UPSTREAM: 'upstream_propagation',
  INDETERMINATE: 'indeterminate',
};

export const HYPOTHESIS_PRIORITY = [
  HYPOTHESES.NOISY_NEIGHBOR,
  HYPOTHESES.UPSTREAM,
  HYPOTHESES.SELF,
];
