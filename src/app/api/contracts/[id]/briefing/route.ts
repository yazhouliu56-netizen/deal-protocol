import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { resolveFamilyPayerAccess } from "@/lib/household/family-access";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";
import { completeText } from "@/adapters/ai/gateway/engine";

/**
 * 第2-1B刀《今日安心简报》（零迁移，复用 evidence_log）：GET 当事方/管理员/同家庭户主·代付人白名单读最新简报；
 * POST 仅合同服务方，小结先掩码再 completeText 润色，网关失败模板回落（aiPolished=false 不抛 503），落库后通知买家与代付家属。
 */
export const SAFETY_FALL_RISKS = ["浴室缺少防滑垫", "客厅电线绊脚", "过道夜间照明偏暗", "地毯门槛易滑", "暂未发现明显隐患"] as const;

type Svc = ReturnType<typeof getServiceClient>;

interface BriefingView {
  polishedText: string; summaryText: string; fallRisks: string[];
  createdAt: string | null; aiPolished: boolean; proofCount: number;
}

function toBriefingView(payload: Record<string, unknown> | undefined, createdAt: string | null): BriefingView {
  const p = payload ?? {};
  return {
    polishedText: typeof p.polished_text === "string" ? p.polished_text : "",
    summaryText: typeof p.summary_text === "string" ? p.summary_text : "",
    fallRisks: Array.isArray(p.fall_risks) ? p.fall_risks.filter((v): v is string => typeof v === "string") : [],
    createdAt,
    aiPolished: p.ai_polished === true,
    proofCount: Number(p.proof_count ?? 0) || 0,
  };
}

async function fetchLatestBriefing(svc: Svc, contractId: string): Promise<BriefingView | null> {
  const { data: rows } = await svc
    .from("evidence_log")
    .select("payload, created_at")
    .eq("event_type", "safety_briefing")
    .order("created_at", { ascending: false })
    .limit(20);
  const found = ((rows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>).find(
    (r) => r.payload?.contract_id === contractId,
  );
  return found ? toBriefingView(found.payload, found.created_at ?? null) : null;
}

interface ContractBrief {
  id: string; customer_id: string | null; provider_id: string | null;
  demand_id: string | null; account_group_id: string | null;
}

async function loadContract(svc: Svc, contractId: string): Promise<ContractBrief | null> {
  const { data } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, demand_id, account_group_id")
    .eq("id", contractId)
    .maybeSingle();
  return (data as ContractBrief | null) ?? null;
}

async function resolveGroupId(svc: Svc, c: ContractBrief): Promise<string | null> {
  if (c.account_group_id) return c.account_group_id;
  if (!c.demand_id) return null;
  const { data } = await svc.from("demands").select("account_group_id").eq("id", c.demand_id).maybeSingle();
  return (data as { account_group_id?: string | null } | null)?.account_group_id ?? null;
}

export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const c = await loadContract(svc, contractId);
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });

  let allowed = user.id === c.customer_id || user.id === c.provider_id;
  if (!allowed) {
    const { data: prof } = await svc.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if ((prof as { role?: string } | null)?.role === "admin") allowed = true;
    else {
      const access = await resolveFamilyPayerAccess(svc, { actorId: user.id, buyerId: c.customer_id, groupId: await resolveGroupId(svc, c) });
      allowed = access.allowed;
    }
  }
  if (!allowed) return NextResponse.json({ error: "无权查看该合同简报", code: "FORBIDDEN" }, { status: 403 });

  let briefing: BriefingView | null = null;
  try {
    briefing = await fetchLatestBriefing(svc, contractId);
  } catch {
    briefing = null;
  }
  return NextResponse.json({ ok: true, briefing });
});

const BRIEFING_PROMPT = (maskedSummary: string, risks: string[]) =>
  `你是上门服务人员的简报助手。把下面这段口述/手写小结整理成一段温暖、通俗的《今日安心简报》正文，送给买家家属看：只用原文已有的事实，不编造任何新情况；不做任何医疗诊断或健康结论；不出现联系方式、证件或地址等隐私；不超过150字；只输出正文，不要标题不要解释。\n服务人员小结：${maskedSummary}\n随手查到的居家隐患：${risks.length > 0 ? risks.join("、") : "无"}`;

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const c = await loadContract(svc, contractId);
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });
  if (user.id !== c.provider_id) {
    return NextResponse.json({ error: "仅合同服务方可发送今日安心简报", code: "FORBIDDEN" }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as { summaryText?: unknown; fallRisks?: unknown };
  const rawText = typeof body.summaryText === "string" ? body.summaryText.trim() : "";
  if (rawText.length < 4 || rawText.length > 500) {
    return NextResponse.json({ error: "小结需填写4到500个字", code: "BRIEFING_TEXT_INVALID" }, { status: 400 });
  }
  const risks = Array.isArray(body.fallRisks)
    ? [...new Set(body.fallRisks.filter((v): v is string => typeof v === "string" && (SAFETY_FALL_RISKS as readonly string[]).includes(v)))]
    : [];

  const masked = maskEvidencePii(rawText);

  // AI 润色：失败/超时/空一律确定性模板回落，绝不抛 503 阻塞服务方提交。
  let polishedText = "";
  let aiPolished = false;
  try {
    const outcome = await completeText({
      task: "classify",
      messages: [{ role: "user", content: BRIEFING_PROMPT(masked, risks) }],
      temperature: 0.5,
      maxTokens: 400,
      timeoutMs: 20_000,
    });
    const text = outcome.ok ? outcome.content.trim().replace(/```/g, "") : "";
    if (text) {
      polishedText = maskEvidencePii(text).slice(0, 600);
      aiPolished = true;
    }
  } catch {
    polishedText = "";
  }
  if (!aiPolished) {
    polishedText =
      `今日安心简报：${masked}` +
      (risks.length > 0 ? `居家小提示：${risks.join("、")}，日常留意脚下安全。` : "居家小提示：日常留意脚下安全。");
  }

  // 凭证计数：该合同已有现场凭证存证条数（proof_upload/performance_upload 兼容）。
  let proofCount = 0;
  try {
    const { data: evRows } = await svc
      .from("evidence_log")
      .select("order_id, payload, event_type")
      .in("event_type", ["proof_upload", "performance_upload"])
      .order("created_at", { ascending: false })
      .limit(50);
    proofCount = ((evRows ?? []) as Array<{ order_id?: string | null; payload?: Record<string, unknown> }>).filter((r) => r.order_id === contractId || r.payload?.contract_id === contractId).length;
  } catch {
    proofCount = 0;
  }

  const nowIso = new Date().toISOString();
  const payload = {
    contract_id: contractId,
    demand_id: c.demand_id,
    author_id: user.id,
    summary_text: masked,
    polished_text: polishedText,
    fall_risks: risks,
    ai_polished: aiPolished,
    proof_count: proofCount,
  };
  const hash = computeEvidenceHash(c.demand_id ?? contractId, "safety_briefing", payload, "GENESIS", nowIso);
  const { error } = await (svc.from("evidence_log") as unknown as {
    insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
  }).insert({
    order_id: null,
    event_type: "safety_briefing",
    payload,
    payload_ref: null,
    captured_by: user.id,
    hash,
    prev_hash: "GENESIS",
  });
  if (error) return NextResponse.json({ error: "简报落库失败，请稍后再试", code: "BRIEFING_WRITE_FAILED" }, { status: 500 });

  // best-effort 通知买家与同家庭户主/代付人（去重、排除服务方本人）。
  try {
    const targets = new Set<string>();
    if (c.customer_id) targets.add(c.customer_id);
    const groupId = await resolveGroupId(svc, c);
    if (groupId) {
      const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
        svc.from("group_members").select("user_id, member_role").eq("group_id", groupId),
        svc.from("account_groups").select("owner_user_id").eq("id", groupId).maybeSingle(),
      ]);
      const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
      if (ownerId) targets.add(ownerId);
      for (const m of (memberRows ?? []) as Array<{ user_id: string; member_role: string }>) {
        if (m.member_role === "payer_admin") targets.add(m.user_id);
      }
    }
    targets.delete(user.id);
    if (targets.size > 0) {
      await svc.from("notifications").insert(
        [...targets].map((uid) => ({
          user_id: uid,
          title: "今日安心简报已送达",
          content: `服务人员发送了今日安心简报${risks.length > 0 ? `（含 ${risks.length} 条居家隐患提示）` : ""}，请打开合同页查看。`,
          type: "contract_update",
          link_url: `/workspace/contracts/${contractId}`,
          metadata: { contractId, demandId: c.demand_id, category: "order" },
        })),
      );
    }
  } catch {
    /* 通知失败不回滚已落简报 */
  }

  return NextResponse.json({
    ok: true,
    briefing: toBriefingView(payload, nowIso),
  });
});
