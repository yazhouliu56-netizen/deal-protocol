"use client";

/**
 * 批17B 管理员质保复核区：列 disputed_scope 申辩单（AI 初审建议 + 双方照片），
 * 一键裁定确属超范围（免扣关闭）或属质保范围（记拒保违约扣分）。挂 /admin/disputes 顶部。
 */
import { useEffect, useState } from "react";
import { Gavel, ShieldCheck } from "lucide-react";
import { LightboxShell } from "@/components/shared/ModalShell";
import ConfirmDialog from "@/components/workspace/ConfirmDialog";

interface WarrantyClaimAdminView {
  id: string;
  contract_id: string;
  reason: string;
  photo_urls: string[];
  provider_reply: string | null;
  provider_evidence_photos: string[];
  ai_review: { recommendation?: string; score?: number; rationale?: string[] } | null;
  created_at: string;
}

const RECOMMEND_LABEL: Record<string, string> = {
  uphold_scope: "AI 初审倾向：超出原合同范围",
  in_warranty: "AI 初审倾向：属质保范围",
  manual: "AI 初审建议：人工裁定",
};

export default function WarrantyReviewSection() {
  const [claims, setClaims] = useState<WarrantyClaimAdminView[]>([]);
  const [busyId, setBusyId] = useState("");
  const [decide, setDecide] = useState<{ claim: WarrantyClaimAdminView; decision: "uphold_scope" | "in_warranty" } | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [err, setErr] = useState("");

  const load = async () => {
    try {
      const r = await fetch("/api/admin/warranty/claims?status=disputed_scope");
      const j = (await r.json().catch(() => null)) as { claims?: WarrantyClaimAdminView[] } | null;
      if (r.ok && j?.claims) setClaims(j.claims);
    } catch {
      /* 复核队列加载失败保持空态 */
    }
  };

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, []);

  const doDecide = async () => {
    if (!decide) return;
    setBusyId(decide.claim.id);
    setErr("");
    try {
      const r = await fetch(`/api/admin/warranty/${decide.claim.id}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: decide.decision }),
      });
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setErr(j?.error ?? "裁定失败，请稍后再试");
        return;
      }
      setDecide(null);
      await load();
    } catch {
      setErr("网络异常，请稍后再试");
    } finally {
      setBusyId("");
    }
  };

  return (
    <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4" data-testid="admin-warranty-review">
      <h2 className="flex items-center gap-2 text-sm font-bold text-emerald-900">
        <ShieldCheck className="size-4" aria-hidden="true" /> 质保超范围申辩复核（批17B，申辩期间免扣分）
      </h2>
      {err && (
        <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {err}
        </p>
      )}
      {claims.length === 0 ? (
        <p className="mt-2 text-xs text-[var(--color-duo-wolf)]">暂无待复核的质保申辩单</p>
      ) : (
        <div className="mt-3 space-y-3">
          {claims.map((c) => (
            <article key={c.id} className="rounded-2xl bg-white p-4 shadow-sm" data-testid={`admin-warranty-claim-${c.id}`}>
              <p className="text-sm leading-6 text-[var(--color-duo-wolf)]">
                <span className="font-bold text-[var(--color-duo-eel)]">买家问题：</span>
                {c.reason}
              </p>
              <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
                <span className="font-bold text-[var(--color-duo-eel)]">服务方申辩：</span>
                {c.provider_reply ?? "—"}
              </p>
              {c.ai_review && (
                <p className="mt-2 rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]">
                  {RECOMMEND_LABEL[String(c.ai_review.recommendation ?? "manual")] ?? "AI 初审建议：人工裁定"}
                  {typeof c.ai_review.score === "number" && `（信号分 ${c.ai_review.score}）`}
                  {Array.isArray(c.ai_review.rationale) && c.ai_review.rationale.length > 0 ? `：${c.ai_review.rationale.join("；")}` : ""}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {[...(c.photo_urls ?? []), ...(c.provider_evidence_photos ?? [])].map((u, i) => (
                  <button key={i} type="button" onClick={() => setLightboxUrl(u)} aria-label={`查看证据照片 ${i + 1}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- 复核证据缩略图 */}
                    <img src={u} alt={`证据照片 ${i + 1}`} className="h-16 w-16 rounded-xl object-cover" />
                  </button>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid={`warranty-decide-uphold-${c.id}`}
                  disabled={busyId === c.id}
                  onClick={() => setDecide({ claim: c, decision: "uphold_scope" })}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
                >
                  <Gavel className="size-4" aria-hidden="true" /> 认定超范围 · 免扣关闭
                </button>
                <button
                  type="button"
                  data-testid={`warranty-decide-inwarranty-${c.id}`}
                  disabled={busyId === c.id}
                  onClick={() => setDecide({ claim: c, decision: "in_warranty" })}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 disabled:opacity-50 active:scale-[0.98]"
                >
                  <Gavel className="size-4" aria-hidden="true" /> 属质保范围 · 记违约扣分
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={decide != null}
        title={decide?.decision === "uphold_scope" ? "裁定：超出原合同范围？" : "裁定：属质保范围（记违约）？"}
        body={
          decide?.decision === "uphold_scope"
            ? "将关闭本单且不扣服务方信用分，买家可按新单另行协商付费维修。"
            : "将按服务方拒绝质保返修处置（扣减信用分 -5）并通知双方。"
        }
        confirmLabel={decide?.decision === "uphold_scope" ? "确认免扣关闭" : "确认记违约"}
        danger={decide?.decision === "in_warranty"}
        busy={busyId !== ""}
        onConfirm={() => void doDecide()}
        onCancel={() => setDecide(null)}
      />
      <LightboxShell open={!!lightboxUrl} onClose={() => setLightboxUrl(null)} label="质保证据大图" testId="warranty-admin-lightbox">
        {lightboxUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- 复核证据大图 dataURL
          <img src={lightboxUrl} alt="质保证据" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
        )}
      </LightboxShell>
    </section>
  );
}
