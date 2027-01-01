import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { hasVerifiedCertification } from "@/base/dispatch/cert-gate";
import { hasValidOnboardingExams, isOnboardingExamCategory } from "@/base/safety/onboarding-exams";
import { providerHasSlotConflict } from "@/lib/demand/slot-conflict-check";

/**
 * 模块2 模式 B 多人报价：提交/更新本人报价 + 需求方读取名下全部报价。
 * - 提交：仅 B 模式单、禁自报价、实名/高敏/时段门禁与 assign 同口径；同人重复提交更新本人待选报价。
 * - 读取：需求方读名下单全部报价；服务方只读本人报价；其余 403。
 */

async function loadDemand(svc: ReturnType<typeof getServiceClient>, demandId: string) {
  const { data } = await svc
    .from("demands")
    .select("id, demander_id, status, title, protocol_id, timeslot_start, timeslot_end, target_provider_id, created_at")
    .eq("id", demandId)
    .maybeSingle();
  return data as {
    id: string; demander_id: string; status: string; title?: string | null;
    protocol_id?: string | null; timeslot_start?: string | null; timeslot_end?: string | null;
    target_provider_id?: string | null; created_at?: string | null;
  } | null;
}

async function demandQuoteMode(svc: ReturnType<typeof getServiceClient>, protocolId: string | null | undefined) {
  if (!protocolId) return { mode: "A1" as const, riskHigh: false, startsAt: null, durationMinutes: null, categorySignals: [] as Array<string | null | undefined> };
  const { data } = await svc.from("protocols").select("category_fields, risk_tier, category").eq("id", protocolId).maybeSingle();
  const cf = ((data as { category_fields?: Record<string, unknown> } | null)?.category_fields ?? {}) as Record<string, unknown>;
  const bp = ((cf.bizParams ?? {}) as Record<string, unknown>);
  const mode = bp.quoteMode === "B" || bp.quoteMode === "A2" ? bp.quoteMode : "A1";
  const durRaw = bp.durationMinutes ?? cf.durationMinutes;
  return {
    mode,
    riskHigh: (data as { risk_tier?: string } | null)?.risk_tier === "high",
    startsAt: typeof cf.startsAt === "string" ? cf.startsAt : typeof bp.startsAt === "string" ? bp.startsAt : null,
    durationMinutes: typeof durRaw === "number" && durRaw > 0 ? durRaw : null,
    categorySignals: [
      (data as { category?: string | null } | null)?.category,
      typeof cf.category === "string" ? cf.category : null,
      typeof cf.ammoId === "string" ? cf.ammoId : null,
      typeof cf.templateId === "string" ? cf.templateId : null,
      typeof bp.category === "string" ? bp.category : null,
    ] as Array<string | null | undefined>,
  };
}

export const POST = withAuth(async (req, user, ...args: unknown[]) => {
  const { id: demandId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const demand = await loadDemand(svc, demandId);
  if (!demand) return NextResponse.json({ error: "需求不存在" }, { status: 404 });
  if (demand.demander_id === user.id) {
    return NextResponse.json({ reason: "不能给自己的单报价", code: "SELF_QUOTE_FORBIDDEN" }, { status: 403 });
  }
  if (!["OPEN", "BOOKED"].includes(demand.status)) {
    return NextResponse.json({ reason: "该单已不可报价", code: "DEMAND_NOT_OPEN" }, { status: 409 });
  }
  // 批12 定向邀约：保护期内仅目标服务方可报价（与 assign 同口径）
  if (demand.target_provider_id && demand.target_provider_id !== user.id) {
    try {
      const { isTargetProtected } = await import("@/lib/demand/targeted");
      if (isTargetProtected(demand.created_at ?? null, Date.now())) {
        return NextResponse.json(
          { reason: "该单为定向邀约，保护期内仅受邀服务方可以报价", code: "TARGET_ONLY" },
          { status: 409 },
        );
      }
    } catch {
      /* 保护判定异常放行 */
    }
  }
  // 批15 拉黑双向屏蔽：禁报价
  try {
    const { isBlockedEither } = await import("@/lib/safety/blocks");
    if (await isBlockedEither(svc, demand.demander_id, user.id)) {
      return NextResponse.json(
        { reason: "你们已互相拉黑，无法报价", code: "BLOCKED_PAIR" },
        { status: 403 },
      );
    }
  } catch {
    /* 拉黑表缺席不拦报价 */
  }
  const modeInfo = await demandQuoteMode(svc, demand.protocol_id);
  if (modeInfo.mode !== "B") {
    return NextResponse.json(
      { reason: "该单不是多人报价比选模式，请直接接单", code: "QUOTE_MODE_NOT_MULTI" },
      { status: 409 },
    );
  }

  // 实名门禁（与 assign 同口径）
  const { checkVerificationGate } = await import("@/base/safe/verification");
  const { data: full } = await svc
    .from("profiles")
    .select("verification_status, phone_verified_at, verification_id_number, face_verified_at, created_at, skills_risk_tier, verification_certificates, is_online")
    .eq("id", user.id)
    .maybeSingle();
  const gate = checkVerificationGate((full ?? {}) as Parameters<typeof checkVerificationGate>[0], Date.now());
  if (!gate.allowed) {
    return NextResponse.json(
      { reason: `报价前需要先完成实名认证（缺：${gate.missing.join("、")}）`, code: "VERIFICATION_REQUIRED" },
      { status: 403 },
    );
  }
  const f = full as { skills_risk_tier?: string | null; verification_certificates?: unknown; is_online?: unknown } | null;
  // 第2B刀离线门（档案口径，与 assign 同判）：is_online===false（SOS 双表停单）→ 403；undefined 不误伤老行
  if (f?.is_online === false) {
    return NextResponse.json(
      { reason: "报价失败：当前账号已暂停接单或离线，请先确认安全后重新开启接单", code: "PROVIDER_OFFLINE" },
      { status: 403 },
    );
  }
  // 第2B刀离线门（供给池口径）：任一类目行 is_online===false 同判停单；查询异常不误拦（档案门已前置）
  try {
    const { data: catRows } = await svc.from("provider_categories").select("is_online").eq("user_id", user.id);
    if (((catRows ?? []) as Array<{ is_online?: unknown }>).some((r) => r.is_online === false)) {
      return NextResponse.json(
        { reason: "报价失败：当前账号已暂停接单或离线，请先确认安全后重新开启接单", code: "PROVIDER_OFFLINE" },
        { status: 403 },
      );
    }
  } catch {
    /* 类目池查询异常不误拦已通过档案门的账号 */
  }
  // 第 5 批收严：仅已审核证照（ADMIN_APPROVED/verified）过门，自由文本登记不计；
  // 第2B刀补资质表回落（与 assign 同口径）：provider_qualifications 任一 verified===true 亦过门
  if (f?.skills_risk_tier === "high" && !hasVerifiedCertification(f.verification_certificates)) {
    let hasVerifiedQual = false;
    try {
      const { data: qualRows } = await svc.from("provider_qualifications").select("verified").eq("user_id", user.id);
      hasVerifiedQual = ((qualRows ?? []) as Array<{ verified?: unknown }>).some((q) => q.verified === true);
    } catch {
      /* 资质表缺席按未验证处理（标记路径已判不通过） */
    }
    if (!hasVerifiedQual) {
      return NextResponse.json(
        { reason: "高敏技能需先补充证照并通过审核后才能报价（技能预审标 high，自由文本登记不计）", code: "SKILLS_CERT_REQUIRED" },
        { status: 409 },
      );
    }
  }
  // 第2-3A刀考核门：仅 elder_companion/care_companion 类目须双证齐全未过期，其余类目零影响。
  if (isOnboardingExamCategory(modeInfo.categorySignals)) {
    let examQuals: unknown = [];
    try {
      const { data: qualRows } = await svc.from("provider_qualifications").select("qualification_type, verified, expires_at").eq("user_id", user.id);
      examQuals = qualRows ?? [];
    } catch {
      examQuals = [];
    }
    if (!hasValidOnboardingExams(examQuals, Date.now())) {
      return NextResponse.json(
        { reason: "该类目须先在技能中心完成 5 题红线必考与 AI 共情模拟面试", code: "ONBOARDING_EXAM_REQUIRED" },
        { status: 403 },
      );
    }
  }
  // 第2B刀信用底线（与 matcher 降级池对齐）：有 credit_records 行且 base_score<30 → 403；
  // 无行新人/查询异常默认放行，绝不误伤（matcher 对无档案者走合成底分口径，此处只拦确凿低分行）
  try {
    const { data: creditRow } = await svc.from("credit_records").select("base_score").eq("user_id", user.id).maybeSingle();
    const baseScore = (creditRow as { base_score?: unknown } | null)?.base_score;
    if (typeof baseScore === "number" && baseScore < 30) {
      return NextResponse.json(
        { reason: `报价失败：信用分暂时仅 ${baseScore} 分，未达到接单底线，请先恢复信用后再报价`, code: "CREDIT_SCORE_TOO_LOW" },
        { status: 403 },
      );
    }
  } catch {
    /* 信用行缺席/查询异常按无行放行 */
  }

  // 时段冲突（第 5 批统一口径，含 startsAt-only；查库异常 fail-closed）
  try {
    const conflict = await providerHasSlotConflict(svc, user.id, {
      timeslot_start: demand.timeslot_start ?? null,
      timeslot_end: demand.timeslot_end ?? null,
      startsAt: modeInfo.startsAt,
      durationMinutes: modeInfo.durationMinutes,
    });
    if (conflict) {
      return NextResponse.json(
        { reason: "报价失败：该时段已有履约单（撞单保护）", code: "SLOT_CONFLICT" },
        { status: 409 },
      );
    }
  } catch {
    return NextResponse.json(
      { reason: "报价失败：时段冲突校验暂时不可用，请稍后再试", code: "SLOT_CHECK_FAILED" },
      { status: 409 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as { amount?: unknown; message?: unknown };
  const amount = typeof body.amount === "number" && Number.isFinite(body.amount) ? body.amount : NaN;
  if (!(amount > 0) || amount > 1_000_000) {
    return NextResponse.json({ reason: "报价金额不合法", code: "QUOTE_INVALID" }, { status: 400 });
  }
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 500) : "";
  const comp = checkContentCompliance(message, { ...(await loadComplianceContext()), category: "服务报价" });
  // 模块10 补齐审计：报价说明命中合规（含 soft）落 compliance_audit_logs
  if (comp.tier !== "ok") {
    const { logComplianceHit } = await import("@/lib/compliance/audit-log");
    await logComplianceHit({ userId: user.id, source: "demands.quotes", tier: comp.tier, reasons: comp.reasons, text: message, categoryKey: "服务报价" });
  }
  // 合规硬拦优先于互刷检查（推送实证：违法文本须先以 COMPLIANCE_BLOCKED 400 拦下，不得被 409 互刷误报遮蔽）
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }

  // 第2B刀互刷环（与 assign 同口径）：同对 30 天已结算≥3 → 409（函数内查库异常自放行）
  const { checkMutualBrushPair } = await import("@/lib/gang-rules");
  const brush = await checkMutualBrushPair(svc, demand.demander_id, user.id, Date.now());
  if (brush.hit) {
    return NextResponse.json(
      { reason: "报价失败：与该合作方近期交易频繁，请稍后再试", code: "MUTUAL_BRUSH_SUSPECT" },
      { status: 409 },
    );
  }

  const { data: existing } = await svc
    .from("demand_quotes")
    .select("id, status")
    .eq("demand_id", demandId)
    .eq("provider_id", user.id)
    .maybeSingle();
  const ex = existing as { id: string; status: string } | null;
  if (ex && ex.status !== "pending" && ex.status !== "withdrawn") {
    return NextResponse.json({ reason: "该报价已锁定，不可更改", code: "QUOTE_LOCKED" }, { status: 409 });
  }

  const { data: saved, error } = await svc
    .from("demand_quotes")
    .upsert(
      {
        demand_id: demandId,
        provider_id: user.id,
        amount,
        message,
        status: "pending",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "demand_id,provider_id" },
    )
    .select("id, demand_id, provider_id, amount, message, status, created_at, updated_at")
    .single();
  if (error) return NextResponse.json({ error: "报价保存失败" }, { status: 500 });
  // 第 2 切片轻触发（非阻塞，吞错）：提醒需求方并同步管家候选审批卡；原返回体/状态码不变。
  try {
    const { triggerConciergeForDemander } = await import("@/lib/concierge/cloud-sync");
    void triggerConciergeForDemander(svc, demand.demander_id, {
      kind: "quote",
      demandTitle: demand.title ?? "委托",
      amountYuan: amount,
    }).catch(() => {});
  } catch {
    /* 管家同步失败不影响报价结论 */
  }
  return NextResponse.json({ quote: saved }, { status: ex ? 200 : 201 });
});

export const GET = withAuth(async (_req, user, ...args: unknown[]) => {
  const { id: demandId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const demand = await loadDemand(svc, demandId);
  if (!demand) return NextResponse.json({ error: "需求不存在" }, { status: 404 });
  const isDemander = demand.demander_id === user.id;
  let q = svc
    .from("demand_quotes")
    .select("id, demand_id, provider_id, amount, message, status, created_at, updated_at")
    .eq("demand_id", demandId)
    .order("created_at", { ascending: true });
  if (!isDemander) q = q.eq("provider_id", user.id);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: "报价读取失败" }, { status: 500 });
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  if (!isDemander && rows.length === 0) {
    // 非当事方且无本人报价 → 无权查看整单报价池
    return NextResponse.json({ error: "仅需求方或报价方本人可查看报价" }, { status: 403 });
  }

  const pids = [...new Set(rows.map((r) => String(r.provider_id)))];
  const pubById = new Map<string, { displayName: string; avatarPreset: string; creditScore: number; verified: boolean }>();
  if (pids.length > 0) {
    const { data: profs } = await svc
      .from("profiles")
      .select("id, name, credit_score, verification_status, avatar_preset, verification_real_name")
      .in("id", pids);
    ensurePiiKeyConfigured();
    for (const pf of (profs ?? []) as Array<Record<string, unknown>>) {
      const nm = typeof pf.name === "string" ? pf.name.trim() : "";
      const approved = pf.verification_status === "approved";
      const plainRealName = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
      pubById.set(String(pf.id), {
        displayName:
          approved && plainRealName && nm && nm === plainRealName.trim()
            ? `${nm.slice(0, 1)}**`
            : nm || "OTO 用户",
        avatarPreset: typeof pf.avatar_preset === "string" ? pf.avatar_preset : "mint",
        creditScore: typeof pf.credit_score === "number" ? pf.credit_score : 0,
        verified: approved,
      });
    }
  }

  const quotes = rows.map((r) => ({
    id: r.id,
    demandId: r.demand_id,
    providerId: r.provider_id,
    amount: Number(r.amount ?? 0),
    message: String(r.message ?? ""),
    status: String(r.status ?? "pending"),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    provider: pubById.get(String(r.provider_id)) ?? null,
  }));
  return NextResponse.json({ quotes, count: quotes.filter((x) => x.status === "pending").length });
});
