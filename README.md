# sre-alert-noisy-neighbor-attribution-validator

共享节点告警归因器：当多个服务同时出现延迟时，判断首个越限服务是**自身资源耗尽**、**共享节点噪声（noisy neighbor）**还是**上游依赖传播**，并输出错误归因标记、受影响服务和处置建议。

## 重要边界：仅分析离线指标

本工具是一个**离线（offline）归因分析器**：

- 只消费已经采集好的固定时间窗指标快照，不连接线上监控、APM、Kubernetes 或云平台 API。
- 不会执行任何缓解动作（不重启服务、不调整 cgroup、不触发扩容或告警）。
- 不替代实时告警系统，输出用于事后复盘、告警规则校准和处置建议生成。
- 输入时间窗之外的数据不会被读取，结果仅对该窗口负责。

运行环境：Node.js `24.16.0`，纯 ESM，零第三方依赖。

## 解决的问题

在共享节点上，监控通常把告警记到第一个超过延迟阈值的服务头上，但真正的根因可能是：

1. 另一个租户大量占用节点 CPU / I/O，邻居服务被拖累（`noisy_neighbor`）。
2. 服务自身的 CPU / I/O 用量逼近租户配额（`self_resource_exhaustion`）。
3. 上游依赖先出错或变慢，延迟沿调用链传播（`upstream_propagation`）。

归因器对三类假设分别做加权信号评分，结合同现比例、相关性、配额利用率、时序先后等证据选出最可能的根因；证据不足时返回 `indeterminate`，避免强行下结论。

## 输入

调用 `attribute(input, thresholdOverrides?)`，输入是一个时间窗对象：

| 字段 | 说明 |
| --- | --- |
| `nodeId` / `windowSize` / `samplesAt` | 节点 ID、采样点数与每个采样点的时间戳 |
| `node` | 节点级序列 `{ cpu: number[], io: number[] }`，取值建议为 0–1 的饱和度 |
| `services[]` | 服务的 `serviceId`、`tenantId`、`usage`（cpu/io 序列）、`latency` 序列与 `latencyThreshold` |
| `tenantQuotas` | 每个租户的 `{ cpu, io }` 配额，用于计算配额利用率 |
| `neighbors[]` | 可选的邻居租户活动 `{ tenantId, usage }`；缺省时从同节点其他服务按租户聚合推导 |
| `dependencies[]` | 每个服务的上游依赖：`errorRate` 序列、当前 `latency` 与 `baselineLatency` |
| `alertedServiceIds` | 可选，监控实际告警的服务；缺省取 `services[0]`，模拟“第一个越限服务” |

所有序列长度必须等于 `windowSize`；每个服务引用的租户都必须在 `tenantQuotas` 中有正配额，否则 `validateInput` 抛出带明细的校验错误。

## 输出

`attribute` 返回结构化报告：

- `alertClassification`：主告警服务的根因分类（`self_resource_exhaustion` / `noisy_neighbor` / `upstream_propagation` / `indeterminate`）。
- `wrongAttribution`：主告警是否属于错误归因——即被告警服务实际是邻居噪声或上游传播的受害方。
- `candidateAdjacentResources`：候选相邻资源（节点 CPU/I/O、邻居租户、服务自身、上游依赖），按证据贡献排序，每项附带触发证据。
- `affectedServices`：窗口内所有发生延迟越限的服务，含严重级别、各自假设与错误归因标记。
- `serviceReports[]`：每个服务的完整评分、可评估信号、证据明细和建议。
- `recommendations`：针对主告警的处置建议，例如邻居限额/重新调度、上游熔断降级、自身扩容等。

## 评分方法

每个假设由若干带权重的信号组成，得分 = 触发信号权重 / 可评估信号权重：

- **自身资源耗尽**：服务 CPU/I/O 的均值与 P95 配额利用率、服务延迟与自身用量的相关性。
- **共享节点噪声**：节点 CPU/I/O 饱和与延迟越限的同现比例、节点压力与延迟相关性、邻居租户配额利用率、邻居活动与延迟相关性。噪声假设必须存在直接的邻居租户证据，避免把高用量服务自身造成的节点饱和误判为噪声。
- **上游传播**：依赖错误率均值与越限占比、依赖延迟相对基线放大倍数、依赖错误是否不晚于服务越限出现（时序先后）。

得分低于 `minConfidence`（默认 0.4）或没有任何触发信号时输出 `indeterminate`。默认阈值可通过第二个参数覆盖，见 `src/config.js`。

## 用法

```js
import { attribute } from './src/index.js';

const report = attribute({
  nodeId: 1,
  windowSize: 12,
  samplesAt: [/* 12 个时间戳 */],
  node: { cpu: [/* ... */], io: [/* ... */] },
  services: [
    {
      serviceId: 101,
      tenantId: 1,
      usage: { cpu: [/* ... */], io: [/* ... */] },
      latency: [/* ... */],
      latencyThreshold: 100,
    },
  ],
  tenantQuotas: { 1: { cpu: 1, io: 1 }, 2: { cpu: 1, io: 1 } },
  neighbors: [{ tenantId: 2, usage: { cpu: [/* ... */], io: [/* ... */] } }],
  dependencies: [],
  alertedServiceIds: [101],
});

console.log(report.alertClassification, report.wrongAttribution);
```

## 测试

```bash
node --test
```

覆盖场景：

- CPU 噪声与 I/O 噪声下的 noisy neighbor 归因及错误告警标记。
- 邻居活动缺失时从同节点服务用量推导邻居租户。
- 上游依赖先故障时的传播归因，以及依赖健康时的防误判。
- 服务自身配额耗尽、双租户资源竞争（受害方 vs. 竞争方分别归因）。
- 输入序列长度与租户配额校验。
