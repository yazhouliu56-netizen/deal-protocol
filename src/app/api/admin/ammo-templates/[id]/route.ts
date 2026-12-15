import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 模块9 模板治理写口（管理员）：
 * - PATCH：编辑结构化配置（value_type/pricing_config/guide_questions/aliases/droppedEvidenceTypes），
 *   保存即落库生效（读取路径直查库、无进程缓存需失效）；enabled/lifecycle 联动。
 * - POST {action}: graduate 转正 / disable 停用 / enable 启用 / merge {targetAmmoId} 合并归类。
 */
async function requireAdmin(svc: ReturnType<typeof getServiceClient>, userId: string): Promise<boolean> {
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", userId).maybeSingle();
  return isAdminProfile(profile as { role?: string; roles?: unknown } | null);
}

function numOrUndef(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export const PATCH = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const svc = getServiceClient();
  if (!(await requireAdmin(svc, user.id))) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const { id: ammoId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.valueType === "functional" || body.valueType === "experiential" || body.valueType === "hybrid") {
    patch.value_type = body.valueType;
  }
  if (body.pricingConfig && typeof body.pricingConfig === "object") {
    const pc = body.pricingConfig as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const k of ["minYuan", "maxYuan", "recYuan", "floorYuan", "unitMinutes", "commissionRateOverride", "warrantyDays", "maintenanceCycleDays"]) {
      const n = numOrUndef(pc[k]);
      if (n != null) clean[k] = n;
    }
    if (pc.experientialTiers && typeof pc.experientialTiers === "object") {
      const t = pc.experientialTiers as Record<string, unknown>;
      const tiers: Record<string, number> = {};
      for (const k of ["comfort", "premium", "bespoke"]) {
        const n = numOrUndef(t[k]);
        if (n != null) tiers[k] = n;
      }
      if (Object.keys(tiers).length > 0) clean.experientialTiers = tiers;
    }
    patch.pricing_config = clean;
  }
  if (Array.isArray(body.guideQuestions)) {
    const clean = (body.guideQuestions as unknown[])
      .filter((g): g is Record<string, unknown> => !!g && typeof g === "object")
      .slice(0, 8)
      .map((g) => ({
        key: String(g.key ?? "").slice(0, 32),
        question: String(g.question ?? "").slice(0, 120),
        options: Array.isArray(g.options) ? (g.options as unknown[]).filter((o): o is string => typeof o === "string").slice(0, 8) : [],
        required: g.required === true,
        ...(typeof g.widget === "string" ? { widget: g.widget } : {}),
        ...(typeof g.step === "number" ? { step: g.step } : {}),
      }))
      .filter((g) => g.key && g.question);
    patch.guide_questions = clean;
  }
  if (Array.isArray(body.aliases)) {
    patch.aliases = (body.aliases as unknown[])
      .filter((a): a is string => typeof a === "string" && a.trim() !== "")
      .map((a) => a.trim().slice(0, 30))
      .slice(0, 20);
  }
  if (typeof body.complexStages === "boolean") {
    // 复杂分期开关写入 definition 既有形状（fundingMode=milestone_staged）
    const { data: cur } = await svc.from("ammo_templates").select("definition").eq("ammo_id", ammoId).maybeSingle();
    const def = { ...(((cur as { definition?: Record<string, unknown> } | null)?.definition ?? {}) as Record<string, unknown>) };
    def.fundingMode = body.complexStages ? "milestone_staged" : "full_prepay";
    patch.definition = def;
  }
  if (Array.isArray(body.droppedEvidenceTypes)) {
    const { data: cur } = await svc.from("ammo_templates").select("definition").eq("ammo_id", ammoId).maybeSingle();
    const def = { ...(((cur as { definition?: Record<string, unknown> } | null)?.definition ?? {}) as Record<string, unknown>) };
    const dropped = (body.droppedEvidenceTypes as unknown[]).filter((s): s is string => typeof s === "string").slice(0, 10);
    const holo = { ...((def.requiredSensors ? {} : {})) };
    void holo;
    def.droppedEvidenceTypes = dropped;
    patch.definition = def;
  }
  if (typeof body.enabled === "boolean") {
    patch.enabled = body.enabled;
    if (!body.enabled) patch.lifecycle_status = "disabled";
  }
  if (Object.keys(patch).length <= 1) {
    return NextResponse.json({ error: "无可保存字段" }, { status: 400 });
  }
  const { error } = await svc.from("ammo_templates").update(patch).eq("ammo_id", ammoId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
});

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const svc = getServiceClient();
  if (!(await requireAdmin(svc, user.id))) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const { id: ammoId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; targetAmmoId?: unknown };
  const now = new Date().toISOString();

  if (body.action === "graduate") {
    const { error } = await svc
      .from("ammo_templates")
      .update({ lifecycle_status: "official", enabled: true, updated_at: now })
      .eq("ammo_id", ammoId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }
  if (body.action === "disable") {
    const { error } = await svc
      .from("ammo_templates")
      .update({ lifecycle_status: "disabled", enabled: false, updated_at: now })
      .eq("ammo_id", ammoId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }
  if (body.action === "enable") {
    const { error } = await svc
      .from("ammo_templates")
      .update({ lifecycle_status: "trial", enabled: true, updated_at: now })
      .eq("ammo_id", ammoId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }
  if (body.action === "merge") {
    const targetAmmoId = typeof body.targetAmmoId === "string" ? body.targetAmmoId : "";
    if (!targetAmmoId || targetAmmoId === ammoId) {
      return NextResponse.json({ error: "请选择合并目标模板" }, { status: 400 });
    }
    const [{ data: src }, { data: dst }] = await Promise.all([
      svc.from("ammo_templates").select("ammo_id, category, aliases").eq("ammo_id", ammoId).maybeSingle(),
      svc.from("ammo_templates").select("ammo_id, category, aliases").eq("ammo_id", targetAmmoId).maybeSingle(),
    ]);
    if (!src || !dst) return NextResponse.json({ error: "源或目标模板不存在" }, { status: 404 });
    const mergedAliases = Array.from(
      new Set([
        ...(((dst as { aliases?: string[] }).aliases ?? []) as string[]),
        ...(((src as { aliases?: string[] }).aliases ?? []) as string[]),
        String((src as { category?: string }).category ?? ""),
      ].filter(Boolean)),
    ).slice(0, 30);
    const { error: dstErr } = await svc
      .from("ammo_templates")
      .update({ aliases: mergedAliases, updated_at: now })
      .eq("ammo_id", targetAmmoId);
    if (dstErr) return NextResponse.json({ error: dstErr.message }, { status: 500 });
    const { error } = await svc
      .from("ammo_templates")
      .update({ lifecycle_status: "merged", merged_into_ammo_id: targetAmmoId, enabled: false, updated_at: now })
      .eq("ammo_id", ammoId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, mergedInto: targetAmmoId });
  }
  return NextResponse.json({ error: "未知治理动作" }, { status: 400 });
});
