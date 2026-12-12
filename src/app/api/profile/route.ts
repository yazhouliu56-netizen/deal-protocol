import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getRouteClient } from "@/lib/supabase-route-client";
import { maskPhone } from "@/lib/privacy-guard";

/**
 * profiles 列白名单（2026-12-11 3A 扩列后）：基础列 + 技能档案扩展列。
 * 扩展列由 20261211_profile_skills_and_dual_role.sql 落地；未执行该迁移的
 * 环境（云端手工 DDL 前）select 会报 42703——GET/PATCH 均带 BASIC 回落与
 * 显式 EXTENDED_PROFILE_UNSUPPORTED 响应，不静默丢字段。
 */
const BASIC_PROFILE_COLUMNS =
  'id, name, phone, role, credit_score, balance, created_at, verification_status, verification_rejected_reason, verification_submitted_at, verification_reviewed_at, verification_reviewed_by, accepts_custom' as const;
const PROFILE_LIVE_COLUMNS =
  `${BASIC_PROFILE_COLUMNS}, bio, skills, service_areas, skills_risk_tier, skills_gate, skills_audited_at` as const;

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
    return NextResponse.json({ user: newUser })
  }

  if (profile.phone) profile.phone = maskPhone(profile.phone)
  // R11 双账本统一：展示用余额以 provider_wallets 为准（profiles.balance 停写）。
  // 响应加字段（加法，旧客户端忽略零破坏）。
  const { data: wallet } = await svc
    .from('provider_wallets')
    .select('balance')
    .eq('provider_id', user.id)
    .single();
  const walletBalance = Number((wallet as { balance?: number } | null)?.balance ?? 0);
  return NextResponse.json({ user: profile, walletBalance });
});

export const PATCH = withAuth(async (req, user) => {
  const svc = await getRouteClient()
  const body = await req.json();
  const { name, phone, currentPassword, newPassword, bio, skills, service_areas, accepts_custom, vehicle, certificateNote } = body;

  const updateData: Record<string, unknown> = {};

  if (name) updateData.name = name;
  // 8A 高危修复：GET 返回的是脱敏手机号（如 130****0002），客户端误把掩码值回传时绝不写库覆盖真号。
  if (phone !== undefined && !(typeof phone === "string" && phone.includes("*"))) updateData.phone = phone;
  // P5a 师傅定制总开关（布尔直写；附说明见前端）。
  if (accepts_custom !== undefined) updateData.accepts_custom = !!accepts_custom;
  // P6 交通工具（twoWheel/fourWheel；取消补偿基准用）。
  if (vehicle === "twoWheel" || vehicle === "fourWheel") updateData.vehicle = vehicle;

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
    updateData.skills = arr
      .filter((s): s is string => typeof s === "string")
      .map((s) => s.trim().slice(0, 30))
      .filter(Boolean)
      .slice(0, 20);
  }
  // 3C：资质登记（模拟补证）——追加进 verification_certificates 供 assign 高敏门禁放行核验。
  if (typeof certificateNote === "string" && certificateNote.trim()) {
    const { data: cur } = await svc
      .from('profiles')
      .select('verification_certificates')
      .eq('id', user.id)
      .maybeSingle();
    const existing = (cur as { verification_certificates?: unknown } | null)?.verification_certificates;
    const list = Array.isArray(existing) ? [...existing] : existing ? [existing] : [];
    list.push({ note: certificateNote.trim().slice(0, 500), at: new Date().toISOString(), source: "manual-register" });
    updateData.verification_certificates = list;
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

  return NextResponse.json({ user: updated });
});
