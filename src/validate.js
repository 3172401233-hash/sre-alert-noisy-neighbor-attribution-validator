const METRIC_FIELDS = ['cpu', 'io'];

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function fail(message, errors) {
  errors.push(message);
}

function isSeries(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    Array.isArray(value.cpu) &&
    Array.isArray(value.io)
  );
}

function validateSeries(name, series, length, errors) {
  if (!isSeries(series)) {
    fail(`${name} 必须是包含 cpu 与 io 数组的序列对象`, errors);
    return;
  }
  for (const field of METRIC_FIELDS) {
    const points = series[field];
    if (points.length !== length) {
      fail(`${name}.${field} 长度必须与采样窗口一致（期望 ${length}，实际 ${points.length}）`, errors);
    }
    if (points.some((value) => !isNumber(value))) {
      fail(`${name}.${field} 只能包含有限数值`, errors);
    }
  }
}

function validateQuota(quota, label, errors) {
  if (!quota || typeof quota !== 'object') {
    fail(`${label} 必须是配额对象`, errors);
    return;
  }
  for (const field of METRIC_FIELDS) {
    if (!isNumber(quota[field]) || quota[field] <= 0) {
      fail(`${label}.${field} 必须是正数`, errors);
    }
  }
}

export function validateInput(input) {
  const errors = [];
  if (!input || typeof input !== 'object') {
    throw new Error('输入必须是一个指标窗口对象');
  }
  if (!isNumber(input.nodeId)) {
    fail('nodeId 必须是数字', errors);
  }
  if (!isNumber(input.windowSize) || input.windowSize < 2) {
    fail('windowSize 必须是不小于 2 的数字', errors);
  }
  if (!Array.isArray(input.samplesAt) || input.samplesAt.length !== input.windowSize) {
    fail('samplesAt 必须是长度等于 windowSize 的时间戳数组', errors);
  }
  if (!isSeries(input.node)) {
    fail('node 必须是包含 cpu 与 io 数组的序列对象', errors);
  }
  if (!Array.isArray(input.services) || input.services.length === 0) {
    fail('services 至少要包含一个服务', errors);
  }
  if (!input.tenantQuotas || typeof input.tenantQuotas !== 'object') {
    fail('tenantQuotas 必须是租户配额映射', errors);
  }

  const windowSize = input.windowSize;
  if (Number.isInteger(windowSize) && windowSize >= 2) {
    if (isSeries(input.node)) validateSeries('node', input.node, windowSize, errors);
  }

  if (Array.isArray(input.services)) {
    const seen = new Set();
    input.services.forEach((service, index) => {
      const label = `services[${index}]`;
      if (!service || typeof service !== 'object') {
        fail(`${label} 必须是对象`, errors);
        return;
      }
      if (!isNumber(service.serviceId)) {
        fail(`${label}.serviceId 必须是数字`, errors);
      } else if (seen.has(service.serviceId)) {
        fail(`${label}.serviceId=${service.serviceId} 重复`, errors);
      }
      seen.add(service.serviceId);
      if (!isNumber(service.tenantId)) {
        fail(`${label}.tenantId 必须是数字`, errors);
      }
      validateSeries(`${label}.usage`, service.usage, windowSize, errors);
      if (!Array.isArray(service.latency) || service.latency.length !== windowSize) {
        fail(`${label}.latency 长度必须等于 windowSize`, errors);
      }
      if (Array.isArray(service.latency) && service.latency.some((value) => !isNumber(value) || value < 0)) {
        fail(`${label}.latency 只能包含非负有限数值`, errors);
      }
      if (!isNumber(service.latencyThreshold) || service.latencyThreshold <= 0) {
        fail(`${label}.latencyThreshold 必须是正数`, errors);
      }
    });
  }

  if (input.tenantQuotas && typeof input.tenantQuotas === 'object') {
    for (const [tenantId, quota] of Object.entries(input.tenantQuotas)) {
      validateQuota(quota, `tenantQuotas[${tenantId}]`, errors);
    }
  }

  if (Array.isArray(input.services)) {
    for (const service of input.services) {
      if (service && isNumber(service.tenantId) && input.tenantQuotas) {
        const quota = input.tenantQuotas[service.tenantId];
        if (!quota) {
          fail(`租户 ${service.tenantId} 缺少 tenantQuotas 配额`, errors);
        }
      }
    }
  }

  if (input.neighbors) {
    if (!Array.isArray(input.neighbors)) {
      fail('neighbors 必须是邻居活动数组', errors);
    } else {
      input.neighbors.forEach((neighbor, index) => {
        const label = `neighbors[${index}]`;
        if (!neighbor || typeof neighbor !== 'object') {
          fail(`${label} 必须是对象`, errors);
          return;
        }
        if (!isNumber(neighbor.tenantId)) {
          fail(`${label}.tenantId 必须是数字`, errors);
        }
        validateSeries(`${label}.usage`, neighbor.usage, windowSize, errors);
      });
    }
  }

  if (Array.isArray(input.dependencies)) {
    input.dependencies.forEach((dependency, index) => {
      const label = `dependencies[${index}]`;
      if (!dependency || typeof dependency !== 'object') {
        fail(`${label} 必须是对象`, errors);
        return;
      }
      if (!isNumber(dependency.serviceId)) {
        fail(`${label}.serviceId 必须是数字`, errors);
      }
      if (!isNumber(dependency.dependencyId)) {
        fail(`${label}.dependencyId 必须是数字`, errors);
      }
      if (!Array.isArray(dependency.errorRate) || dependency.errorRate.length !== windowSize) {
        fail(`${label}.errorRate 长度必须等于 windowSize`, errors);
      }
      if (
        Array.isArray(dependency.errorRate) &&
        dependency.errorRate.some((value) => !isNumber(value) || value < 0 || value > 1)
      ) {
        fail(`${label}.errorRate 取值必须在 [0,1] 区间内`, errors);
      }
      if (
        !isNumber(dependency.latency) ||
        !isNumber(dependency.baselineLatency) ||
        dependency.baselineLatency <= 0
      ) {
        fail(`${label}.latency 与 baselineLatency 必须是正数`, errors);
      }
    });
  }

  if (errors.length > 0) {
    const error = new Error(`输入校验失败：\n- ${errors.join('\n- ')}`);
    error.validationErrors = errors;
    throw error;
  }
}
