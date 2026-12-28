"use client";

/**
 * 纯线上免费修改范围提示（第 5 刀）：买家第 2/3 次退回弹窗内的温和提示条。
 * 纯前端实时判定（adviseRevisionScope 与服务端落痕同源纯函数）；仅提示、永不阻断提交。
 * 非纯线上单或第 1 次退回时零感知不渲染。
 */
import { useEffect, useMemo, useState } from "react";
import { adviseRevisionScope } from "@/base/contracts/revision-scope-advice";

interface EvidenceAccessLite {
  isRemote: boolean;
  revisionsUsed: number;
}

export default function RevisionScopeHint(props: {
  contractId: string;
  comment: string;
  scopeSummary?: string | null;
}) {
  const [access, setAccess] = useState<EvidenceAccessLite | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/contracts/${props.contractId}/evidence-access`)
      .then(async (r) => (r.ok ? ((await r.json()) as EvidenceAccessLite) : null))
      .then((j) => {
        if (alive && j) setAccess(j);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [props.contractId]);

  const round = (access?.revisionsUsed ?? 0) + 1;
  const advice = useMemo(
    () => adviseRevisionScope({ scopeSummary: props.scopeSummary, comment: props.comment, round }),
    [props.comment, props.scopeSummary, round],
  );

  if (!access?.isRemote || round < 2) return null;

  return (
    <p
      className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-blue-ink)]"
      data-testid="revision-scope-hint"
      role="note"
    >
      温馨提示（第{round}次免费修改）：按原协议范围比对，本次更像「{advice.label}」。
      {advice.rationale[0] ? ` ${advice.rationale[0]}。` : ""} 这只是协商参考，不影响你正常退回修改。
    </p>
  );
}

/** 服务方查看退回记录时的范围建议留痕条：展示上次退回时落痕的建议档（terms.revisionScopeAdvice）。 */
export function RevisionScopeAdviceNote(props: {
  advice?: { label?: string; rationale?: string[]; round?: number } | null;
}) {
  const a = props.advice;
  if (!a?.label) return null;
  return (
    <span className="mt-1 block font-bold" data-testid="revision-scope-advice-note">
      范围建议{a.round ? `（第${a.round}次退回留痕）` : ""}：{a.label}
      {a.rationale?.[0] ? ` · ${a.rationale[0]}` : ""}（仅供协商参考）
    </span>
  );
}
