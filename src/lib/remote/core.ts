/**
 * 第21批纯线上（isRemote）保护纯核（无 IO）：
 * - 防盗水印预览锁：验收放款前仅受控预览（水印态），需求方确认验收放款后解锁原文件下载；
 * - 免费修改轮次：默认 3 次，退回整改递减，超限引导增项协商。
 */

export const REMOTE_DEFAULT_MAX_FREE_REVISIONS = 3;

export interface RemoteTermsLike {
  isRemote?: unknown;
  maxFreeRevisions?: unknown;
  revisionsUsed?: unknown;
  bizParams?: { onlineOnly?: unknown } | null;
}

/** 纯线上判定：建约快照 isRemote 或 bizParams.onlineOnly（存量单回落）。 */
export function isRemoteTerms(terms: RemoteTermsLike | null | undefined): boolean {
  if (!terms) return false;
  if (terms.isRemote === true) return true;
  return terms.bizParams?.onlineOnly === true;
}

/** 免费修改剩余次数（纯线上才有上限语义；非线上回 null 表示不设限）。 */
export function revisionAllowance(terms: RemoteTermsLike | null | undefined): {
  maxFree: number | null;
  used: number;
  remaining: number | null;
  canReviseFree: boolean;
} {
  if (!isRemoteTerms(terms)) return { maxFree: null, used: 0, remaining: null, canReviseFree: true };
  const maxRaw = Number(terms?.maxFreeRevisions);
  const maxFree = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : REMOTE_DEFAULT_MAX_FREE_REVISIONS;
  const usedRaw = Number(terms?.revisionsUsed);
  const used = Number.isFinite(usedRaw) && usedRaw > 0 ? Math.floor(usedRaw) : 0;
  const remaining = Math.max(0, maxFree - used);
  return { maxFree, used, remaining, canReviseFree: remaining > 0 };
}

export interface EvidenceAccessInput {
  isRemote: boolean;
  /** 需求方已确认验收并放款（合同已结算） */
  acceptedAndPaid: boolean;
}

/**
 * 交付凭证可见性：纯线上且未放款 → 水印预览锁（仅平台受控预览、禁下载原文件）；
 * 点击【确认验收并放款】后自动解锁完整原文件。非线上单不设锁。
 */
export function evidenceVisibility(input: EvidenceAccessInput): {
  watermarkLocked: boolean;
  canDownloadOriginal: boolean;
  mode: "controlled_preview" | "original";
} {
  const locked = input.isRemote && !input.acceptedAndPaid;
  return {
    watermarkLocked: locked,
    canDownloadOriginal: !locked,
    mode: locked ? "controlled_preview" : "original",
  };
}
