import { HYPOTHESES } from './config.js';

export function buildRecommendations(winning, service, model) {
  if (winning.hypothesis === HYPOTHESES.NOISY_NEIGHBOR) {
    const top = service.neighbors.topTenant;
    const actions = [
      `不要直接重启或扩容服务 ${service.serviceId}：先在节点 ${model.input.nodeId} 上隔离资源争用`,
    ];
    if (top) {
      actions.push(
        `对邻居租户 ${top.tenantId} 启用 CPU/I/O cgroup 限额或 throttling，并核对其配额是否过宽`,
      );
    }
    actions.push('将该服务迁移或重新调度到压力较低的节点，或启用节点级资源配额隔离');
    actions.push('在告警规则中加入节点资源饱和度与邻居活动证据，避免再次把噪声记到首个越限服务头上');
    return actions;
  }

  if (winning.hypothesis === HYPOTHESES.UPSTREAM) {
    const candidate = winning.candidates[0];
    const dependencyId = candidate
      ? Number(String(candidate.candidateId).split(':')[1])
      : null;
    return [
      `把处置焦点从服务 ${service.serviceId} 转到上游依赖 ${dependencyId ?? ''}，先恢复依赖可用性`,
      '检查上游依赖的错误率、延迟与容量水位，并联系依赖负责人确认故障窗口',
      `在服务 ${service.serviceId} 上启用熔断、超时、降级与重试预算，阻断上游故障扩散`,
      '告警规则关联依赖健康度，将该事件标记为上游传播而非服务自身故障',
    ];
  }

  if (winning.hypothesis === HYPOTHESES.SELF) {
    return [
      `服务 ${service.serviceId} 自身用量接近或超过租户配额，优先扩容该服务或提升租户 ${service.tenantId} 的 CPU/I/O 配额`,
      '分析服务内部热点（慢查询、线程池、磁盘写入）并降低单位请求资源消耗',
      '在配额持续打满前配置容量预测与水平扩容，避免再次触发延迟越限',
    ];
  }

  return [
    '现有离线指标证据不足以区分自身故障、邻居噪声与上游传播',
    '补充节点级资源、邻居租户活动和依赖错误率采样后重新分析',
    '在证据补全前按共享节点事件谨慎处置，避免误扩容首个越限服务',
  ];
}
