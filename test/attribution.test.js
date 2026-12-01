import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { attribute, HYPOTHESES, validateInput } from '../src/index.js';
import { buildBaseInput, burstSeries, flatSeries, latencyWindow, makeService, series } from './helpers/fixtures.js';

describe('共享节点噪声归因', () => {
  test('CPU 噪声：首个越限服务被误告警，归因到邻居租户与节点 CPU', () => {
    const input = buildBaseInput();
    input.node = series(
      burstSeries(0.2, 0.95),
      burstSeries(0.2, 0.3),
    );
    input.services = [
      makeService({
        serviceId: 101,
        tenantId: 1,
        usage: series(burstSeries(0.12, 0.18), burstSeries(0.1, 0.12)),
      }),
    ];
    input.tenantQuotas = {
      1: { cpu: 1, io: 1 },
      2: { cpu: 1, io: 1 },
    };
    input.neighbors = [
      {
        tenantId: 2,
        usage: series(burstSeries(0.65, 0.92), burstSeries(0.1, 0.2)),
      },
    ];

    const report = attribute(input);

    assert.equal(report.alertClassification, HYPOTHESES.NOISY_NEIGHBOR);
    assert.equal(report.wrongAttribution, true);
    assert.equal(report.affectedServices[0].serviceId, 101);
    assert.equal(report.affectedServices[0].wrongAttribution, true);
    assert.ok(report.candidateAdjacentResources.some((item) => item.candidateId.includes('node:1:cpu')));
    assert.ok(report.candidateAdjacentResources.some((item) => item.candidateId === 'tenant:2:cpu'));
    assert.ok(report.serviceReports[0].evidence.some((item) => item.id === 'node_cpu_saturation_cooccurrence' && item.fired));
    assert.match(report.recommendations.join(','), /cgroup|throttling|隔离/);
  });

  test('I/O 噪声：邻居打满磁盘 I/O 时同样识别为邻居噪声', () => {
    const input = buildBaseInput();
    input.node = series(
      burstSeries(0.25, 0.4),
      burstSeries(0.2, 0.96),
    );
    input.services = [
      makeService({
        serviceId: 102,
        tenantId: 1,
        usage: series(burstSeries(0.15, 0.15), burstSeries(0.1, 0.2)),
      }),
    ];
    input.tenantQuotas = {
      1: { cpu: 1, io: 1 },
      3: { cpu: 1, io: 1 },
    };
    input.alertedServiceIds = [102];
    input.neighbors = [
      {
        tenantId: 3,
        usage: series(burstSeries(0.2, 0.3), burstSeries(0.6, 0.93)),
      },
    ];

    const report = attribute(input);

    assert.equal(report.alertClassification, HYPOTHESES.NOISY_NEIGHBOR);
    assert.equal(report.wrongAttribution, true);
    assert.ok(report.candidateAdjacentResources.some((item) => item.candidateId === 'node:1:io'));
    assert.ok(report.candidateAdjacentResources.some((item) => item.candidateId === 'tenant:3:io'));
    assert.ok(report.serviceReports[0].evidence.some((item) => item.id === 'node_io_saturation_cooccurrence' && item.fired));
    assert.ok(report.serviceReports[0].scores[HYPOTHESES.NOISY_NEIGHBOR] > report.serviceReports[0].scores[HYPOTHESES.SELF]);
  });

  test('缺少显式 neighbors 时从同节点其他服务的租户用量推导邻居活动', () => {
    const input = buildBaseInput();
    input.node = series(
      burstSeries(0.2, 0.95),
      burstSeries(0.2, 0.3),
    );
    input.services = [
      makeService({ serviceId: 101, tenantId: 1 }),
      makeService({
        serviceId: 202,
        tenantId: 2,
        usage: series(burstSeries(0.2, 0.92), burstSeries(0.1, 0.2)),
        latency: latencyWindow(30, 80, 60),
        latencyThreshold: 80,
      }),
    ];
    input.tenantQuotas = {
      1: { cpu: 1, io: 1 },
      2: { cpu: 1, io: 1 },
    };
    delete input.neighbors;

    const report = attribute(input);

    assert.equal(report.neighborDataDerivedFromServices, true);
    assert.equal(report.alertClassification, HYPOTHESES.NOISY_NEIGHBOR);
    assert.ok(report.candidateAdjacentResources.some((item) => item.candidateId.startsWith('tenant:2')));
  });
});

describe('上游传播归因', () => {
  test('依赖在服务越限前出错，归因为上游传播而不是服务自身', () => {
    const input = buildBaseInput();
    input.node = flatSeries(0.3);
    input.services = [
      makeService({
        serviceId: 101,
        tenantId: 1,
        usage: flatSeries(0.2),
      }),
    ];
    input.tenantQuotas = { 1: { cpu: 1, io: 1 } };
    input.dependencies = [
      {
        serviceId: 101,
        dependencyId: 900,
        errorRate: burstSeries(0, 0.4, 2, 10),
        latency: 220,
        baselineLatency: 100,
      },
    ];

    const report = attribute(input);

    assert.equal(report.alertClassification, HYPOTHESES.UPSTREAM);
    assert.equal(report.wrongAttribution, true);
    assert.ok(report.candidateAdjacentResources.some((item) => item.candidateId === 'dependency:900'));
    const evidence = report.serviceReports[0].evidence;
    assert.ok(evidence.some((item) => item.id === 'upstream_900_temporal_order' && item.fired));
    assert.match(report.recommendations.join(','), /熔断|降级|上游/);
  });

  test('依赖健康且无其他证据时，不会误判为上游传播', () => {
    const input = buildBaseInput();
    input.node = flatSeries(0.3);
    input.services = [makeService({ usage: flatSeries(0.2) })];
    input.tenantQuotas = { 1: { cpu: 1, io: 1 } };
    input.dependencies = [
      {
        serviceId: 101,
        dependencyId: 901,
        errorRate: new Array(12).fill(0),
        latency: 101,
        baselineLatency: 100,
      },
    ];

    const report = attribute(input);

    assert.notEqual(report.alertClassification, HYPOTHESES.UPSTREAM);
    assert.equal(report.alertClassification, HYPOTHESES.INDETERMINATE);
    assert.equal(report.wrongAttribution, false);
  });
});

describe('自身资源耗尽与竞争', () => {
  test('服务自身 CPU/I/O 配额被打满且与延迟相关时归因为自身资源耗尽', () => {
    const input = buildBaseInput();
    input.node = series(
      burstSeries(0.3, 0.55),
      burstSeries(0.3, 0.5),
    );
    input.services = [
      makeService({
        serviceId: 101,
        tenantId: 1,
        usage: series(burstSeries(0.86, 0.97), burstSeries(0.85, 0.96)),
      }),
    ];
    input.tenantQuotas = { 1: { cpu: 1, io: 1 } };

    const report = attribute(input);

    assert.equal(report.alertClassification, HYPOTHESES.SELF);
    assert.equal(report.wrongAttribution, false);
    assert.equal(report.candidateAdjacentResources[0].candidateType, 'service');
    assert.match(report.recommendations.join(','), /配额|扩容/);
  });

  test('两个租户同时竞争资源时，自身打配额的服务与受害服务得到不同归因', () => {
    const input = buildBaseInput();
    input.node = series(
      burstSeries(0.3, 0.97),
      burstSeries(0.3, 0.9),
    );
    input.services = [
      makeService({
        serviceId: 101,
        tenantId: 1,
        usage: flatSeries(0.15),
      }),
      makeService({
        serviceId: 202,
        tenantId: 2,
        usage: series(burstSeries(0.85, 0.96), burstSeries(0.84, 0.95)),
        latency: latencyWindow(30, 80, 150),
        latencyThreshold: 80,
      }),
    ];
    input.tenantQuotas = {
      1: { cpu: 1, io: 1 },
      2: { cpu: 1, io: 1 },
    };
    delete input.neighbors;

    const report = attribute(input);
    const victim = report.serviceReports.find((item) => item.serviceId === 101);
    const contender = report.serviceReports.find((item) => item.serviceId === 202);

    assert.equal(victim.hypothesis, HYPOTHESES.NOISY_NEIGHBOR);
    assert.equal(victim.wrongAttribution, true);
    assert.equal(contender.hypothesis, HYPOTHESES.SELF);
    assert.equal(contender.wrongAttribution, false);
    assert.equal(report.affectedServices.length, 2);
  });
});

describe('输入校验', () => {
  test('指标序列长度与窗口不一致时抛出校验错误', () => {
    const input = buildBaseInput();
    input.services = [makeService()];
    input.tenantQuotas = { 1: { cpu: 1, io: 1 } };
    input.node = series([0.2], [0.2]);

    assert.throws(() => validateInput(input), /node.cpu/);
    assert.throws(() => attribute(input), /输入校验失败/);
  });

  test('缺少租户配额时抛出校验错误', () => {
    const input = buildBaseInput();
    input.services = [makeService({ tenantId: 99 })];
    input.tenantQuotas = {};

    assert.throws(() => attribute(input), /租户 99 缺少 tenantQuotas 配额/);
  });
});
