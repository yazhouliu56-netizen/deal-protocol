/**
 * 批13 统一异步超时竞态包装（收编 estimate/quote-advice/ai-recheck/skills-audit 四处手抄副本）。
 * 错误 message 恒为 label（与旧 `new Error("X_TIMEOUT")` 口径一致），计时器 unref 不吊住进程退出。
 */
export class AiTimeoutError extends Error {
  constructor(label: string) {
    super(label);
    this.name = "AiTimeoutError";
  }
}

/** 仅供 Promise.race 数组使用：ms 后以 AiTimeoutError(label) 拒绝。 */
export function timeoutRejection(ms: number, label: string): Promise<never> {
  return new Promise((_resolve, reject) => {
    const t = setTimeout(() => reject(new AiTimeoutError(label)), ms);
    (t as unknown as { unref?: () => void }).unref?.();
  });
}

/** 包裹单个异步任务：超时以 AiTimeoutError(label) 拒绝。 */
export function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([task, timeoutRejection(ms, label)]);
}
