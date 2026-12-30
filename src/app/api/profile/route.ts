import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getRouteClient } from "@/lib/supabase-route-client";
import { maskPhone } from "@/lib/privacy-guard";
import { isAvatarPreset } from "@/lib/avatar-presets";
import { capCoreSkillTags } from "@/base/safe/skills-audit";
import { mergeHabitMemory } from "@/base/memory/profile";
import { syncProviderCategoriesForUser } from "@/lib/provider/supply-sync";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { cleanGearList, cleanPortfolioItems } from "@/lib/profile/portfolio";

/**
 * profiles 列白名单（2026-12-11 3A 扩列后）：基础列 + 技能档案扩展列。
 * 扩展列由 20261211_profile_skills_and_dual_role.sql 落地；未执行该迁移的
 * 环境（云端手工 DDL 前）select 会报 42703——GET/PATCH 均带 BASIC 回落与
 * 显式 EXTENDED_PROFILE_UNSUPPORTED 响应，不静默丢字段。
 */
const BASIC_PROFILE_COLUMNS =
  'id, name, phone, role, credit_score, balance, created_at, verification_status, verification_rejected_reason, verification_submitted_at, verification_reviewed_at, verification_reviewed_by, accepts_custom' as const;
const PROFILE_LIVE_COLUMNS =
  `${BASIC_PROFILE_COLUMNS}, bio, skills, service_areas, skills_risk_tier, skills_gate, skills_audited_at, avatar_preset, password_set_at, roles, accept_radius_km, min_budget_yuan, quiet_hours, preferred_only, is_online, habit_memory, last_seen_at, gear_list, portfolio_items, expected_hourly_yuan, service_promise_required, service_promise_confirmed_at` as const;

/** 短信默认账号判定：合成邮箱 @sms.local（随机密码建号、从未自主设密）。 */
export function isSmsDefaultEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.toLowerCase().endsWith("@sms.local");
}

export const GET = withAuth(async (req, user) => {
  const svc = await getRouteClient()

  const first = await svc
    .from('profiles')
    .select(PROFILE_LIVE_COLUMNS)
    .eq('id', user.id)
    .single();
  let profile: { id: string; phone?: string | null; [key: string]: unknown } | null =
    first.data as { id: string; phone?: string | null; [key: string]: unknown } | null;
  if (first.error?.code === '42703') {
    // 扩展列未迁移环境（云端 DDL 前）：回落基础列保资料页可用。
    const retry = await svc
      .from('profiles')
      .select(BASIC_PROFILE_COLUMNS)
      .eq('id', user.id)
      .single();
    profile = retry.data as { id: string; phone?: string | null; [key: string]: unknown } | null;
  }

  if (!profile) {
    const meta = (user as unknown as { user_metadata?: Record<string, unknown> }).user_metadata ?? {};
    const metaRole = typeof meta.role === 'string' ? meta.role : null;
    const safeRole = metaRole === 'provider' || metaRole === 'both' ? metaRole : 'demander';
    const newProfile = {
      id: user.id,
      name: typeof meta.name === 'string' ? meta.name : (user.email?.split('@')[0] ?? '用户'),
      phone: typeof meta.phone === 'string' ? meta.phone : null,
      role: safeRole,
      verification_status: 'unverified',
    }
    const { data: newUser, error: insertError } = await svc
      .from('profiles')
      .insert(newProfile)
      .select(BASIC_PROFILE_COLUMNS)
      .single()
    if (insertError || !newUser) {
      console.warn('[API Profile] Failed to auto-create profile:', insertError?.message)
      return NextResponse.json({ user: null, error: 'Profile creation failed' }, { status: 200 })
    }
    if (newUser.phone) newUser.phone = maskPhone(newUser.phone)
    return NextResponse.json({
      user: newUser,
      isSmsDefaultAccount: isSmsDefaultEmail(user.email),
      passwordSet: false,
    })
  }

  if (profile.phone) profile.phone = maskPhone(profile.phone)
  // 邮箱取 auth 会话（profiles 无 email 列），供个人中心登录账号只读展示
  if (!(profile as { email?: string | null }).email) (profile as { email?: string | null }).email = user.email ?? null;
  // R11 双账本统一：展示用余额以 provider_wallets 为准（profiles.balance 停写）。
  // 响应加字段（加法，旧客户端忽略零破坏）。
  const { data: wallet } = await svc
    .from('provider_wallets')
    .select('balance')
    .eq('provider_id', user.id)
    .single();
  const walletBalance = Number((wallet as { balance?: number } | null)?.balance ?? 0);
  return NextResponse.json({
    user: profile,
    walletBalance,
    // 模块1 首次设密引导信号：仅短信合成账号 + 从未自主设密时为 true（不回邮箱明文）。
    isSmsDefaultAccount: isSmsDefaultEmail(user.email),
    passwordSet: (profile as { password_set_at?: string | null }).password_set_at != null,
  });
});

export const PATCH = withAuth(async (req, user) => {
  const svc = await getRouteClient()
  const body = await req.json();
  const { name, phone, currentPassword, newPassword, bio, skills, service_areas, accepts_custom, vehicle, certificateNote, avatar_preset, firstSetPassword, accept_radius_km, min_budget_yuan, quiet_hours, preferred_only, is_online, habitMemory, gearList, portfolioItems, expectedHourlyYuan, servicePromiseConfirm } = body;

  const updateData: Record<string, unknown> = {};

  if (name) updateData.name = name;
  // 8A 高危修复：GET 返回的是脱敏手机号（如 130****0002），客户端误把掩码值回传时绝不写库覆盖真号。
  if (phone !== undefined && !(typeof phone === "string" && phone.includes("*"))) updateData.phone = phone;
  // P5a 师傅定制总开关（布尔直写；附说明见前端）。
  if (accepts_custom !== undefined) updateData.accepts_custom = !!accepts_custom;
  // P6 交通工具（twoWheel/fourWheel；取消补偿基准用）。
  if (vehicle === "twoWheel" || vehicle === "fourWheel") updateData.vehicle = vehicle;
  // 模块1 系统预设头像：白名单外一律拒绝（防任意值透传）。
  if (avatar_preset !== undefined) {
    if (!isAvatarPreset(avatar_preset)) {
      return NextResponse.json({ error: "头像标识不合法" }, { status: 400 });
    }
    updateData.avatar_preset = avatar_preset;
  }

  // 3A Task1：个人技能档案放开——简介/技能标签/服务区域直接持久化（列见
  // 20261211 迁移）；未迁移环境在下方 42703 分支显式拒绝，不静默丢弃。
  let extendedTouched = false;
  if (bio !== undefined) {
    extendedTouched = true;
    updateData.bio = typeof bio === "string" ? bio.slice(0, 500) : null;
  }
  if (service_areas !== undefined) {
    extendedTouched = true;
    updateData.service_areas = typeof service_areas === "string" ? service_areas.slice(0, 200) : null;
  }
  if (skills !== undefined) {
    extendedTouched = true;
    const arr = Array.isArray(skills) ? skills : typeof skills === "string" ? [skills] : [];
    // 批11：核心专长标签上限 3（经历自述在 bio/experience 文本，不受此限）
    updateData.skills = capCoreSkillTags(
      arr.filter((s): s is string => typeof s === "string").map((s) => s.trim().slice(0, 30)).filter(Boolean),
    );
  }
  // 批11 接单雷达偏好（列见 20261214_batch11 迁移；未迁移环境走下方 EXTENDED 显式拒绝）
  if (accept_radius_km !== undefined) {
    extendedTouched = true;
    const r = accept_radius_km === null ? null : Number(accept_radius_km);
    if (r !== null && !(r === 0 || r === 3 || r === 5 || r === 10 || r === 20)) {
      return NextResponse.json({ error: "接单半径仅支持 3/5/10/20 公里或全城" }, { status: 400 });
    }
    updateData.accept_radius_km = r;
  }
  if (min_budget_yuan !== undefined) {
    extendedTouched = true;
    const n = Number(min_budget_yuan);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
      return NextResponse.json({ error: "最低接单预算不合法" }, { status: 400 });
    }
    updateData.min_budget_yuan = Math.round(n * 100) / 100;
  }
  if (quiet_hours !== undefined) {
    extendedTouched = true;
    const q = typeof quiet_hours === "string" ? quiet_hours.trim() : "";
    if (q !== "" && quiet_hours !== null && !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(q)) {
      return NextResponse.json({ error: "免打扰时段格式应为 HH:MM-HH:MM，如 23:00-07:00" }, { status: 400 });
    }
    updateData.quiet_hours = q === "" ? null : q;
  }
  if (preferred_only !== undefined) {
    extendedTouched = true;
    updateData.preferred_only = !!preferred_only;
  }
  if (is_online !== undefined) {
    extendedTouched = true;
    updateData.is_online = !!is_online;
    // 批13 心跳：切到在线即刷新活跃时刻（关页僵尸由心跳窗口在匹配侧过滤）
    if (is_online) updateData.last_seen_at = new Date().toISOString();
  }
  // 批13 跨设备习惯记忆：白名单三键合并写（不存地址/金额明细，净化在 base 纯函数）
  if (habitMemory !== undefined) {
    extendedTouched = true;
    const { data: cur } = await svc
      .from('profiles')
      .select('habit_memory')
      .eq('id', user.id)
      .maybeSingle();
    updateData.habit_memory = mergeHabitMemory((cur as { habit_memory?: unknown } | null)?.habit_memory, habitMemory);
  }
  // 批18 装备清单/作品案例：结构清洗（上限10/6）+ 文案逐条过三级合规（硬拦截）
  if (gearList !== undefined) {
    extendedTouched = true;
    const cleaned = cleanGearList(gearList);
    const ctx = await loadComplianceContext();
    for (const item of cleaned) {
      const comp = checkContentCompliance(item, { ...ctx, category: "自带装备" });
      if (comp.tier !== "ok") {
        await logComplianceHit({ userId: user.id, source: "profile.gear", tier: comp.tier, reasons: comp.reasons, text: item, categoryKey: "自带装备" });
      }
      if (comp.tier === "hard") {
        return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
      }
    }
    updateData.gear_list = cleaned;
  }
  if (portfolioItems !== undefined) {
    extendedTouched = true;
    const cleaned = cleanPortfolioItems(portfolioItems);
    const ctx = await loadComplianceContext();
    for (const item of cleaned) {
      if (!item.caption) continue;
      const comp = checkContentCompliance(item.caption, { ...ctx, category: "作品说明" });
      if (comp.tier !== "ok") {
        await logComplianceHit({ userId: user.id, source: "profile.portfolio", tier: comp.tier, reasons: comp.reasons, text: item.caption, categoryKey: "作品说明" });
      }
      if (comp.tier === "hard") {
        return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
      }
    }
    updateData.portfolio_items = cleaned;
  }
  // 批19A 期望基准时薪（冷启动价格锚供给侧信号；null=清除）+ 规范服务承诺确认（清内部降权门）
  if (expectedHourlyYuan !== undefined) {
    extendedTouched = true;
    if (expectedHourlyYuan === null || expectedHourlyYuan === "") {
      updateData.expected_hourly_yuan = null;
    } else {
      const n = Number(expectedHourlyYuan);
      if (!Number.isFinite(n) || n < 0 || n > 100_000) {
        return NextResponse.json({ error: "expectedHourlyYuan 须为 0–100000 的数字" }, { status: 400 });
      }
      updateData.expected_hourly_yuan = Math.round(n * 100) / 100;
    }
  }
  if (servicePromiseConfirm === true) {
    extendedTouched = true;
    updateData.service_promise_required = false;
    updateData.service_promise_confirmed_at = new Date().toISOString();
  }
  // 第 5 批收严：资质说明仅登记为待审材料（verified=false/status=pending_review），
  // 绝不计入高敏持证门（assign/quotes 只认 ADMIN_APPROVED 标记或 verified 资质）。
  if (typeof certificateNote === "string" && certificateNote.trim()) {
    const { data: cur } = await svc
      .from('profiles')
      .select('verification_certificates')
      .eq('id', user.id)
      .maybeSingle();
    const existing = (cur as { verification_certificates?: unknown } | null)?.verification_certificates;
    const list = Array.isArray(existing) ? [...existing] : existing ? [existing] : [];
    list.push({ note: certificateNote.trim().slice(0, 500), at: new Date().toISOString(), source: "manual-register", verified: false, status: "pending_review" });
    updateData.verification_certificates = list;
  }

  // 模块1 短信号首次设密：严格核验为系统生成的 @sms.local 默认账号且从未自主设密，
  // 才允许免原密码设密；设密成功落 password_set_at，后续一律走正常改密校验。
  if (firstSetPassword === true && newPassword) {
    if (!isSmsDefaultEmail(user.email)) {
      return NextResponse.json({ error: "当前账号不支持免原密码设密，请使用修改密码" }, { status: 403 });
    }
    const { data: cur } = await svc
      .from('profiles')
      .select('password_set_at')
      .eq('id', user.id)
      .maybeSingle();
    if ((cur as { password_set_at?: string | null } | null)?.password_set_at != null) {
      return NextResponse.json({ error: "您已设置过登录密码，请使用修改密码" }, { status: 400 });
    }
    const { error: setErr } = await svc.auth.updateUser({ password: String(newPassword) });
    if (setErr) {
      return NextResponse.json({ error: "密码设置失败" }, { status: 400 });
    }
    updateData.password_set_at = new Date().toISOString();
  }

  if (currentPassword && newPassword) {
    // profiles 无 email 列：改密凭证取 auth 用户自身邮箱。
    if (!user.email) {
      return NextResponse.json({ error: "无法验证当前密码" }, { status: 400 });
    }

    const { error: signInError } = await svc.auth.signInWithPassword({
      email: user.email,
      password: currentPassword,
    });

    if (signInError) {
      return NextResponse.json({ error: "当前密码错误" }, { status: 400 });
    }

    const { error: updateError } = await svc.auth.updateUser({
      password: newPassword,
    });

    if (updateError) {
      return NextResponse.json({ error: "密码修改失败" }, { status: 400 });
    }
    updateData.password_set_at = new Date().toISOString();
  }

  const { data: updated, error: updateError } = await svc
    .from('profiles')
    .update(updateData)
    .eq('id', user.id)
    .select(PROFILE_LIVE_COLUMNS)
    .single();

  if (updateError) {
    if (updateError.code === '42703') {
      if (extendedTouched) {
        return NextResponse.json(
          { error: "EXTENDED_PROFILE_UNSUPPORTED", message: "技能档案列尚未迁移（20261211），请先执行迁移" },
          { status: 400 },
        );
      }
      const retry = await svc
        .from('profiles')
        .update(updateData)
        .eq('id', user.id)
        .select(BASIC_PROFILE_COLUMNS)
        .single();
      if (!retry.error && retry.data) return NextResponse.json({ user: retry.data });
    }
    console.warn('[API Profile] Update failed:', updateError.message)
    return NextResponse.json({ user: null, error: updateError.message }, { status: 200 })
  }

  // 批11 断链修复：技能或在线开关变更成功后同步供给池（保留坐标/同步 is_online）
  if (skills !== undefined || is_online !== undefined) {
    await syncProviderCategoriesForUser(user.id);
  }

  return NextResponse.json({ user: updated });
});
