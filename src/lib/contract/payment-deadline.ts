/**
 * 模块3 自适应付款截止：min(配置默认窗, max(15 分钟, 距约定开始 - 30 分钟))。
 * 同城急单（1 小时后出发）自动收紧为 30 分钟内必须完成托管；无明确开始时间走配置默认。
 * 纯函数，建约与单测共用。
 */
export function computePaymentDeadlineIso(opts: {
  nowMs: number;
  startsAtMs?: number | null;
  configHours?: number | null;
}): string {
  const configMs = (opts.configHours && opts.configHours > 0 ? opts.configHours : 24) * 3600_000;
  const cap = opts.nowMs + configMs;
  let deadline = cap;
  if (opts.startsAtMs != null && Number.isFinite(opts.startsAtMs)) {
    const ideal = Math.max(opts.nowMs + 15 * 60_000, opts.startsAtMs - 30 * 60_000);
    deadline = Math.min(cap, ideal);
  }
  return new Date(deadline).toISOString();
}
