import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { proposalCapForReason, mapReasonEnum } from "@/lib/dispute/proposal-settle";
import { ruleJudge } from "@/base/ai/judge";
import { normalizeEvidenceText } from "@/base/ai/evidence-normalize";

/**
 * 13A 和解提议：争议任一方可提（OPEN 且无待响应方案）；比例按 base 规则上限钳制；
 * 同步落规则小法官参考比例（确定性口径，LLM 增强版走 /api/judge 展示层）。
 */
export const POST = withAuth(async (req: Request, user, ...rest: unknown[]) => {
  const { id: disputeId } = await (rest[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { ratioPct?: unknown; reason?: unknown };
  const ratioRaw = Number(body.ratioPct);
  if (!Number.isFinite(ratioRaw) || ratioRaw < 0 || ratioRaw > 100) {
    return NextResponse.json({ error: "和解比例须为 0–100 的数字（退需求方比例%）" }, { status: 400 });
  }
  const reasonText = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";

  const svc = getServiceClient();
  const { data: dispute } = await svc.from("disputes").select("*").eq("id", disputeId).maybeSingle();
  const d = dispute as Record<string, unknown> | null;
  if (!d?.id) return NextResponse.json({ error: "争议不存在" }, { status: 404 });
  if (String(d.status) !== "OPEN") {
    return NextResponse.json({ error: "该争议已结案，无法再提和解方案", code: "DISPUTE_CLOSED" }, { status: 409 });
  }

  const { data: contract } = await svc
    .from("contracts")
    .select("customer_id, provider_id, amount")
    .eq("id", String(d.contract_id))
    .maybeSingle();
  const c = contract as { customer_id?: string; provider_id?: string; amount?: number } | null;
  if (!c?.customer_id || !c?.provider_id) {
    return NextResponse.json({ error: "关联合同不存在" }, { status: 404 });
  }
  if (user.id !== c.customer_id && user.id !== c.provider_id) {
    return NextResponse.json({ error: "仅争议当事双方可提和解方案" }, { status: 403 });
  }

  // 过期提议先惰性失效，再判占用。
  const now = Date.now();
  if (
    d.proposal_status === "pending" &&
    d.proposal_expires_at &&
    Date.parse(String(d.proposal_expires_at)) < now
  ) {
    await svc.from("disputes").update({ proposal_status: "expired" }).eq("id", disputeId).eq("proposal_status", "pending");
    d.proposal_status = "expired";
  }
  if (d.proposal_status === "pending") {
    return NextResponse.json({ error: "已有待响应的和解方案，请先等待对方回应或等其过期" }, { status: 409 });
  }

  const cap = proposalCapForReason(String(d.reason ?? ""));
  const ratio = Math.round(Math.min(Math.max(0, ratioRaw), cap));
  const total = Number(c.amount ?? 0);
  const amount = Math.round(total * ratio) / 100;

  // 规则小法官参考（确定性）：失败不阻断提议。
  let aiRatio: number | null = null;
  let aiRationale: string | null = null;
  try {
    const verdict = ruleJudge({
      reason: mapReasonEnum(String(d.reason ?? "")),
      evidence: normalizeEvidenceText(d.evidence),
      responderText: normalizeEvidenceText(d.responder_evidence),
      amountYuan: total,
      promiseHints: [],
    });
    aiRatio = verdict.refundPct;
    aiRationale = verdict.rationale;
  } catch {
    /* 建议缺席不阻断 */
  }

  const expiresAt = new Date(now + 48 * 3600_000).toISOString();
  const { error } = await svc
    .from("disputes")
    .update({
      proposal_ratio: ratio,
      proposal_amount: amount,
      proposal_reason: reasonText || null,
      proposal_by: user.id,
      proposal_status: "pending",
      proposal_expires_at: expiresAt,
      ai_suggested_ratio: aiRatio,
      ai_rationale: aiRationale,
    })
    .eq("id", disputeId)
    .eq("status", "OPEN");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(
      String(d.contract_id),
      `一方已提议和解：退 ${ratio}%（¥${amount.toFixed(2)}），等待对方在 48 小时内回应。`,
      svc,
    );
  } catch {
    /* 系统事件失败不阻断提议 */
  }

  const otherId = user.id === c.customer_id ? c.provider_id : c.customer_id;
  await svc
    .from("notifications")
    .insert({
      user_id: otherId,
      title: "收到和解方案",
      content: `对方提议按 ${ratio}% 退款和解（¥${amount.toFixed(2)}），请在 48 小时内回应。`,
      type: "dispute_proposal",
    })
    .then(() => {}, () => {});

  return NextResponse.json({
    proposed: true,
    ratioPct: ratio,
    capped: ratioRaw > cap,
    cap,
    amountYuan: amount,
    expiresAt,
    aiSuggestion: aiRatio != null ? { ratio: aiRatio, rationale: aiRationale } : null,
  });
});
