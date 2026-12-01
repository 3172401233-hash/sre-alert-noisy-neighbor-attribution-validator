export function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function max(values) {
  return values.reduce((acc, value) => (value > acc ? value : acc), Number.NEGATIVE_INFINITY);
}

export function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[index];
}

export function pearson(x, y) {
  if (x.length < 2 || x.length !== y.length) return 0;
  const avgX = mean(x);
  const avgY = mean(y);
  let numerator = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let i = 0; i < x.length; i += 1) {
    const dx = x[i] - avgX;
    const dy = y[i] - avgY;
    numerator += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX === 0 || varianceY === 0) return 0;
  return numerator / Math.sqrt(varianceX * varianceY);
}

export function fractionOver(values, threshold) {
  if (values.length === 0) return 0;
  return values.filter((value) => value > threshold).length / values.length;
}

export function firstIndex(values, predicate) {
  const index = values.findIndex(predicate);
  return index === -1 ? null : index;
}

export function coOccurrence(primaryFlags, secondaryFlags) {
  const primaryCount = primaryFlags.filter(Boolean).length;
  if (primaryCount === 0) return 0;
  let hits = 0;
  for (let i = 0; i < primaryFlags.length; i += 1) {
    if (primaryFlags[i] && secondaryFlags[i]) hits += 1;
  }
  return hits / primaryCount;
}
