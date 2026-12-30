/** 安灯暂停硬冻结判据（全站重整第3批）：contracts.paused_at 非空即暂停中，阶段流转/放款一律冻结。 */

export function isContractPaused(contract: { paused_at?: unknown } | null | undefined): boolean {
  return !!contract?.paused_at;
}

export const CONTRACT_PAUSED_MESSAGE = "安灯暂停中，恢复作业后继续";
