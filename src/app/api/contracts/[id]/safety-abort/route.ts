import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";
import { pauseOrResumeContract } from "@/lib/remote/service";

/**
 * 第2-4B刀 服务者无责安全撤离（零迁移）：仅合同服务方本人；
 * 严格顺序执行（对齐 SOS 先例）：
 * ① 先写 evidence_log（safety_abort，order_id=null，文本先脱敏）；
 * ② HELD 且未暂停时复用 pauseOrResumeContract 冻结资金（已暂停/非 HELD 不阻断）；
 * ③ best-effort 双向拉黑永久隔离双方；④ best-effort 通知管理员/买家/户主代付人（去重）。
 * 全程绝不扣除服务方信用分。
 */
const CATEGORIES = ["hoarding_hazard", "harassment_threat", "pet_danger", "other_safety"] as const;
type AbortCategory = (typeof CATEGORIES)[number];

interface ContractRow {
  id: string; customer_id: string | null; provider_id: string | null; demand_id: string | null;
  fund_status: string | null; paused_at: string | null; account_group_id: string | null;
}

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();

  const { data: contract } = await svc.from("contracts")
    .select("id, customer_id, provider_id, demand_id, fund_status, paused_at, account_group_id")
    .eq("id", contractId).maybeSingle();
  const c = contract as ContractRow | null;
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });
  if (user.id !== c.provider_id) {
    return NextResponse.json({ error: "仅合同服务方可发起安全撤离", code: "FORBIDDEN" }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const categoryRaw = typeof body.category === "string" ? body.category : "";
  if (!(CATEGORIES as readonly string[]).includes(categoryRaw)) {
    return NextResponse.json({ error: "危险类别不合法", code: "SAFETY_ABORT_CATEGORY_INVALID" }, { status: 400 });
  }
  const category = categoryRaw as AbortCategory;
  const reasonRaw = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reasonRaw.length < 4 || reasonRaw.length > 500) {
    return NextResponse.json({ error: "请填写 4 到 500 字的现场情况说明", code: "SAFETY_ABORT_REASON_INVALID" }, { status: 400 });
  }
  const evidenceRaw = typeof body.evidenceText === "string" ? body.evidenceText.trim() : "";
  if (evidenceRaw.length > 500) {
    return NextResponse.json({ error: "补充证据请控制在 500 字以内", code: "SAFETY_ABORT_EVIDENCE_INVALID" }, { status: 400 });
  }
  const maskedReason = maskEvidencePii(reasonRaw).slice(0, 500);
  const maskedEvidence = evidenceRaw ? maskEvidencePii(evidenceRaw).slice(0, 500) : "";

  // ① 先留证（顺序铁律：报警留痕先于冻结/隔离）。
  const abortedAt = new Date().toISOString();
  const payload = {
    contract_id: contractId, demand_id: c.demand_id, provider_id: user.id, buyer_id: c.customer_id,
    category, reason: maskedReason, evidence_text: maskedEvidence, aborted_at: abortedAt,
  };
  const hash = computeEvidenceHash(c.demand_id ?? contractId, "safety_abort", payload, "GENESIS", abortedAt);
  const { error: logError } = await (svc.from("evidence_log") as unknown as {
    insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
  }).insert({
    order_id: null, event_type: "safety_abort", payload, payload_ref: null, captured_by: user.id, hash, prev_hash: "GENESIS",
  });
  if (logError) {
    return NextResponse.json({ error: "安全撤离留证失败，请稍后重试", code: "SAFETY_ABORT_LOG_FAILED" }, { status: 500 });
  }

  // ② HELD 未暂停才冻结资金；已暂停/非 HELD/冻结异常均不阻断后续隔离与报警。
  let paused = false;
  if (c.fund_status === "HELD" && !c.paused_at) {
    try {
      await pauseOrResumeContract(svc as never, contractId, user.id, "pause", { reason: maskedReason });
      paused = true;
    } catch { paused = false; }
  }

  // ③ 双向拉黑永久隔离（best-effort，重复忽略）。
  if (c.customer_id) {
    try {
      await svc.from("user_blocks").upsert({ blocker_id: user.id, blocked_id: c.customer_id }, { onConflict: "blocker_id,blocked_id", ignoreDuplicates: true });
    } catch { /* 隔离失败不回滚留证与冻结 */ }
    try {
      await svc.from("user_blocks").upsert({ blocker_id: c.customer_id, blocked_id: user.id }, { onConflict: "blocker_id,blocked_id", ignoreDuplicates: true });
    } catch { /* 同上 */ }
  }

  // ④ 通知管理员、买家与同家庭户主/代付人（去重、排除服务方本人）。
  try {
    const targets = new Set<string>();
    if (c.customer_id) targets.add(c.customer_id);
    try {
      const { data: admins } = await svc.from("profiles").select("id").eq("role", "admin").limit(20);
      for (const a of (admins ?? []) as Array<{ id?: string }>) if (a.id) targets.add(a.id);
    } catch { /* 管理员名单查询失败不阻断家属通知 */ }
    let groupId = c.account_group_id;
    if (!groupId && c.demand_id) {
      const { data: dRow } = await svc.from("demands").select("account_group_id").eq("id", c.demand_id).maybeSingle();
      groupId = (dRow as { account_group_id?: string | null } | null)?.account_group_id ?? null;
    }
    if (groupId) {
      const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
        svc.from("group_members").select("user_id, member_role").eq("group_id", groupId),
        svc.from("account_groups").select("owner_user_id").eq("id", groupId).maybeSingle(),
      ]);
      const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
      if (ownerId) targets.add(ownerId);
      for (const m of (memberRows ?? []) as Array<{ user_id?: string; member_role?: string }>) {
        if (m.member_role === "payer_admin" && m.user_id) targets.add(m.user_id);
      }
    }
    targets.delete(user.id);
    if (targets.size > 0) {
      await svc.from("notifications").insert([...targets].map((uid) => ({
        user_id: uid,
        title: "服务者已安全撤离并上报",
        content: "服务者因安全顾虑已暂停本单并上报平台留证，待平台核实处理；核实期间不扣除服务方信用分。",
        type: "contract_update",
        link_url: `/workspace/contracts/${contractId}`,
        metadata: { contractId, demandId: c.demand_id, category: "order", safetyAbort: true },
      })));
    }
  } catch { /* 通知失败不回滚留证/冻结/隔离 */ }

  return NextResponse.json({ ok: true, paused, abortedAt });
});
