'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSession } from '@/components/SessionProvider';
import { toast } from "@/base/platform/toast";
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { motion } from 'framer-motion';
import DuoPill from '@/components/ui/DuoPill';
import { buildVerificationItems, isVerificationApproved } from '@/components/profile/verification-items';
import { AVATAR_PRESETS } from '@/lib/avatar-presets';
import AvatarPreset from '@/components/shared/AvatarPreset';
import ShareQrPoster from "@/components/shared/ShareQrPoster";
import ProfileSafetySettings from "@/components/workspace/ProfileSafetySettings";
import { PublicShellHeader } from "@/components/shared/PublicShell";
import ServiceArchivePanel from "@/components/workspace/ServiceArchivePanel";
import {
  Crown, Shield,
} from 'lucide-react';

interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  roles: string;
  credit_score: number;
  balance: number;
  created_at: string;
  bio?: string;
  skills?: string | string[];
  service_areas?: string;
  avatar_preset?: string;
  skills_gate?: string | null;
  verification_status?: string | null;
  verification_rejected_reason?: string | null;
}

/* Batch⑤-3 诚实化：旧 BILLING_HISTORY 系写死 mock 账单（资金流水造假零容忍），整段删除走 DuoEmpty；
 * 后端流水 API 到位后再接真数。STATUS_STYLES 随之删除。 */

/** 批15 信息迷雾：信用明细按日聚合评价类变动并脱敏理由（防单笔星级反推；非评价类逐笔保留）。 */
function aggregateCreditEventsForDisplay(
  events: Array<{ id?: string; delta: number | null; reason: string | null; category?: string | null; created_at: string | null }>,
): Array<{ id?: string; delta: number | null; reason: string | null; created_at: string | null }> {
  const out: Array<{ id?: string; delta: number | null; reason: string | null; created_at: string | null }> = [];
  const byDay = new Map<string, { delta: number; created_at: string | null }>();
  for (const e of events) {
    if (e.category === "review") {
      const day = (e.created_at ?? "").slice(0, 10) || "unknown";
      const cur = byDay.get(day) ?? { delta: 0, created_at: e.created_at };
      cur.delta += Number(e.delta ?? 0);
      if (e.created_at && (!cur.created_at || e.created_at > cur.created_at)) cur.created_at = e.created_at;
      byDay.set(day, cur);
    } else {
      out.push(e);
    }
  }
  for (const [day, agg] of byDay) {
    out.push({ id: `review-agg-${day}`, delta: agg.delta, reason: "合同评价（批次汇总）", created_at: agg.created_at });
  }
  return out.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

export default function ProfilePage() {
  const { user: session, loading: status } = useSession();
  const router = useRouter();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  // R11：展示余额以钱包为准（profiles.balance 停写，旧数为 frozen 值）。
  const [walletBalance, setWalletBalance] = useState(0);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  const [bio, setBio] = useState('');
  const [serviceAreas, setServiceAreas] = useState('');
  // P5a 师傅定制总开关（默认开；关闭只接基础单）。
  const [acceptsCustom, setAcceptsCustom] = useState(true);

  const [avatarPreset, setAvatarPreset] = useState('mint');
  const [saveMsg, setSaveMsg] = useState('');
  const [creditEvents, setCreditEvents] = useState<Array<{ id?: string; delta: number | null; reason: string | null; category?: string | null; created_at: string | null }>>([]);
  const [isSmsDefault, setIsSmsDefault] = useState(false);
  const [passwordSet, setPasswordSet] = useState(false);
  const [firstPw, setFirstPw] = useState('');
  const [firstPwConfirm, setFirstPwConfirm] = useState('');
  const [firstSetBusy, setFirstSetBusy] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  useEffect(() => {
    if (!status && !session) router.replace('/login');
  }, [session, status, router]);

  const fetchProfile = useCallback(async () => {
    try {
      const res = await fetch('/api/profile');
      if (!res.ok) throw new Error('Failed to fetch profile');
      const data = await res.json();
      setProfile(data.user);
      setWalletBalance(Number(data.walletBalance ?? data.user?.balance ?? 0));
      setName(data.user.name);
      setPhone(data.user.phone ?? '');
      setBio(data.user.bio ?? '');
      setServiceAreas(data.user.service_areas ?? '');
      setAcceptsCustom(data.user.accepts_custom !== false);
      setAvatarPreset(typeof data.user.avatar_preset === 'string' && data.user.avatar_preset ? data.user.avatar_preset : 'mint');
      setIsSmsDefault(!!data.isSmsDefaultAccount);
      setPasswordSet(!!data.passwordSet);
    } catch {
      toast('加载个人信息失败', "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    const init = async () => {
      await fetchProfile();
    };
    init();
  }, [session, fetchProfile]);

  // 模块1 统一保存：基本信息 + 服务商资料（简介/区域/接受定制）+ 预设头像一次提交，即时反馈成败。
  const handleSaveAll = async () => {
    setSaving(true);
    setSaveMsg('');
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        // 8A：手机号只读脱敏展示，保存时绝不回传（防掩码覆写真号的双保险：服务端同拒掩码值）。
        body: JSON.stringify({ name, bio, service_areas: serviceAreas, accepts_custom: acceptsCustom, avatar_preset: avatarPreset }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setProfile(data.user);
      setSaveMsg('资料已保存');
      toast('资料已保存', "success");
    } catch (err) {
      setSaveMsg(err instanceof Error ? err.message : '保存失败');
      toast(err instanceof Error ? err.message : '保存失败', "error");
    } finally {
      setSaving(false);
    }
  };

  // 模块1 短信号首次设密（服务端核验 @sms.local 默认账号后免原密码；成功后即转正常改密）。
  const handleFirstSetPassword = async () => {
    if (firstPw.length < 6) {
      toast('新密码长度至少为6位', "error");
      return;
    }
    if (firstPw !== firstPwConfirm) {
      toast('两次输入的新密码不一致', "error");
      return;
    }
    setFirstSetBusy(true);
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: firstPw, firstSetPassword: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '设置失败');
      setPasswordSet(true);
      setFirstPw('');
      setFirstPwConfirm('');
      toast('登录密码已设置，今后可用邮箱密码登录', "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : '设置失败', "error");
    } finally {
      setFirstSetBusy(false);
    }
  };

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    void fetch('/api/credit/events')
      .then((r) => (r.ok ? r.json() : { events: [] }))
      .then((j) => {
        if (!cancelled) setCreditEvents(Array.isArray(j.events) ? j.events : []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session]);

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      toast('请填写所有密码字段', "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast('两次输入的新密码不一致', "error");
      return;
    }
    if (newPassword.length < 6) {
      toast('新密码长度至少为6位', "error");
      return;
    }
    setChangingPassword(true);
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '修改失败');
      toast('密码已修改', "success");
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      toast(err instanceof Error ? err.message : '修改失败', "error");
    } finally {
      setChangingPassword(false);
    }
  };

  if (status || loading) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-10">
        <div className="mx-auto mb-8 h-40 w-64 animate-pulse rounded-3xl bg-[var(--color-duo-swan)]" />
        <div className="grid gap-6">
          <div className="h-32 animate-pulse rounded-2xl bg-[var(--color-duo-swan)]" />
          <div className="h-48 animate-pulse rounded-2xl bg-[var(--color-duo-swan)]" />
        </div>
      </div>
    );
  }

  if (!profile) return null;

  // 模块1：角色判定大小写不敏感 + 多形态兼容（roles JSON 数组 / pg 数组字面 / 裸字符串 / 单 role 列回落）
  const userRoles: string[] = (() => {
    const raw = (profile.roles ?? '') as unknown;
    let arr: string[] = [];
    if (Array.isArray(raw)) arr = raw.map(String);
    else if (typeof raw === 'string' && raw.trim()) {
      const s = raw.trim();
      if (s.startsWith('[')) {
        try { const v = JSON.parse(s); if (Array.isArray(v)) arr = v.map(String); } catch { /* 走下方切分 */ }
      }
      if (arr.length === 0) arr = s.replace(/[{}]/g, '').split(',').map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean);
    }
    const norm = arr.map((r) => r.toUpperCase());
    const roleUpper = (profile.role || '').toUpperCase();
    if (roleUpper === 'PROVIDER' || roleUpper === 'BOTH') norm.push('PROVIDER');
    if (roleUpper === 'DEMANDER' || roleUpper === 'CUSTOMER' || roleUpper === 'BOTH') norm.push('CUSTOMER');
    return norm.length > 0 ? norm : ['CUSTOMER'];
  })();
  const isProvider = userRoles.includes('PROVIDER');
  const isCustomer = userRoles.includes('CUSTOMER');
  const roleLabels = [
    isProvider && '服务商',
    isCustomer && '客户',
  ].filter(Boolean) as string[];

  const skillList: string[] = Array.isArray(profile.skills)
    ? (profile.skills as string[])
    : typeof profile.skills === 'string' && profile.skills
      ? (() => {
          try {
            const v = JSON.parse(profile.skills as string);
            return Array.isArray(v) ? v.map(String) : [profile.skills as string];
          } catch {
            return (profile.skills as string).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
          }
        })()
      : [];


  return (
    <div className="min-h-screen bg-[var(--color-duo-polar)] text-[var(--color-duo-eel)] p-4 sm:p-8 font-sans relative">
      <div className="max-w-6xl mx-auto space-y-6 relative z-10">
        <PublicShellHeader />
        {/* Top Header */}
        <div className="flex items-center justify-between pb-4 border-b-2 border-[var(--color-duo-swan)]">
          <div>
            <h1 className="text-2xl font-black text-[var(--color-duo-eel)] mt-1">个人中心</h1>
          </div>
        </div>

        {/* Player Banner */}
        <div className="rounded-3xl border-2 border-[var(--color-duo-swan)] bg-white p-6 flex flex-col md:flex-row items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="relative">
              <AvatarPreset preset={avatarPreset} label={profile.name} size={64} />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-black text-[var(--color-duo-eel)]">
                  {profile.name}
                </h2>
                <DuoPill tone="blue">{roleLabels.join(' + ') || '普通用户'}</DuoPill>
              </div>
              <p className="text-xs text-[var(--color-duo-wolf)] font-mono">
                UID: {profile.id.substring(0, 10)}<wbr />...{profile.id.slice(-6)}
              </p>
              {/* 批14：接单名片海报（公开页 /u/[id]?ref= 本人邀请码，脱敏不含联系方式） */}
              <div className="pt-1">
                <ShareQrPoster
                  url={`${window.location.origin}/u/${profile.id}?ref=${profile.id}`}
                  title="我的接单名片"
                  subtitle="分享给朋友转发接单，扫码看到的是脱敏公开名片（不含手机号与证件）。"
                  testId="profile-share-qr-btn"
                />
              </div>
            </div>
          </div>

          {/* Credit Score（后端真数；旧 Lv.42/EXP4200 系写死 mock，已删） */}
          <div className="w-full md:w-80 space-y-2">
            <div className="flex justify-between text-xs font-mono">
              <span className="text-[var(--color-duo-wolf)] flex items-center gap-1">
                <Crown className="w-3.5 h-3.5 text-[var(--color-duo-yellow-dark)]" /> 信誉积分
              </span>
              {/* 模块7 统一标尺：全站信用分 0–100（与评价揭晓改分口径一致，不再 /300 分裂） */}
              <span className="text-[var(--color-duo-yellow-ink)] font-bold">{profile.credit_score} / 100</span>
            </div>
            <div className="h-2 w-full bg-white rounded-full border-2 border-[var(--color-duo-swan)] overflow-hidden">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${Math.min((Math.max(0, profile.credit_score) / 100) * 100, 100)}%` }}
                transition={{ duration: 1 }}
                className="h-full bg-[var(--color-duo-yellow)]"
              />
            </div>
          </div>
        </div>

        {/* 模块1 真钱包入口卡：余额以钱包为准，直达钱包页看流水（替代旧假空态/重复平台暂存卡） */}
        <Card className="border-2 border-[var(--color-duo-swan)] bg-white" data-testid="profile-wallet-card">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-5">
            <div>
              <p className="text-xs text-[var(--color-duo-wolf)]">可提现余额（钱包实数）</p>
              <p className="mt-0.5 text-xl font-black text-[var(--color-duo-eel)]">¥{walletBalance.toFixed(2)}</p>
            </div>
            <Link
              href="/workspace/wallet"
              data-testid="profile-wallet-link"
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-2 text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105"
            >
              查看钱包与流水 →
            </Link>
          </CardContent>
        </Card>

        {/* 批18 我的服务档案：已结算历史沉淀 + 保养到期唤醒 */}
        <ServiceArchivePanel />

        {/* 批15 安全设置：紧急联系人 + 黑名单 */}
        <ProfileSafetySettings />

        {/* Verification Status（4A 诚实化：只认真实 verification_status，禁止写死徽章） */}
        <Card className="border-2 border-[var(--color-duo-swan)] bg-white">
          <CardHeader>
            <CardTitle className="text-base text-[var(--color-duo-eel)]">认证状态</CardTitle>
            <CardDescription className="text-[var(--color-duo-wolf)]">
              {isVerificationApproved(profile.verification_status)
                ? '实名认证已完成，享受完整交易权限'
                : '完成实名认证后即可接单与提现'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {buildVerificationItems(profile.verification_status).map((item) => (
              <div
                key={item.key}
                className={`flex items-center gap-3 rounded-xl border-2 px-4 py-3 ${
                  item.done
                    ? 'border-[var(--color-duo-green)]/40 bg-[var(--color-duo-green)]/10'
                    : 'border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)]'
                }`}
              >
                <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${item.done ? 'bg-[var(--color-duo-green)]/10' : 'bg-white'}`}>
                  <Shield className={`size-4 ${item.done ? 'text-[var(--color-duo-green-ink)]' : 'text-[var(--color-duo-hare)]'}`} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-[var(--color-duo-eel)]">{item.label}</p>
                  <p className={`text-xs ${item.done ? 'text-[var(--color-duo-green-ink)]' : 'text-[var(--color-duo-wolf)]'}`}>{item.hint}</p>
                </div>
                {!item.done && (
                  <Link
                    href="/verification?next=%2Fprofile"
                    className="inline-flex shrink-0 items-center rounded-lg bg-[var(--color-duo-green)] border-b-2 border-[var(--color-duo-green-dark)] px-3 py-1.5 text-sm font-medium text-neutral-900 hover:brightness-105"
                  >
                    去实名认证
                  </Link>
                )}
              </div>
            ))}
            {profile.verification_status === 'rejected' && profile.verification_rejected_reason && (
              <p className="rounded-xl bg-[var(--color-duo-red-mist)] px-4 py-3 text-xs leading-5 text-[var(--color-duo-red-dark)]" role="alert">
                驳回原因：{profile.verification_rejected_reason}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Edit Profile */}
        <Card className="border-2 border-[var(--color-duo-swan)] bg-white">
          <CardHeader>
            <CardTitle className="text-base text-[var(--color-duo-eel)]">个人信息</CardTitle>
            <CardDescription className="text-[var(--color-duo-wolf)]">修改您的姓名和联系方式</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm font-medium text-[var(--color-duo-eel)]">系统头像（预设配色，展示在公开名片上）</label>
              <div className="flex flex-wrap items-center gap-2">
                {AVATAR_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    title={p.label}
                    aria-pressed={avatarPreset === p.key}
                    data-testid={`avatar-preset-${p.key}`}
                    onClick={() => setAvatarPreset(p.key)}
                    className={`flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full ${
                      avatarPreset === p.key ? "ring-2 ring-[var(--color-duo-blue)] ring-offset-2" : "hover:ring-2 hover:ring-[var(--color-duo-swan)]"
                    }`}
                  >
                    <AvatarPreset preset={p.key} label={profile.name} size={40} />
                  </button>
                ))}
                <span className="text-xs text-[var(--color-duo-wolf)]">已选：{AVATAR_PRESETS.find((p) => p.key === avatarPreset)?.label ?? "薄荷绿"}</span>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">姓名</label>
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="请输入姓名" className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]" />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">邮箱（登录账号，不可更改）</label>
                <Input value={profile.email ?? ''} disabled className="border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)]" />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">手机号（脱敏展示）</label>
                <Input value={phone} disabled placeholder="未绑定手机号" className="border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)]" />
                <p className="text-xs text-[var(--color-duo-wolf)]">出于账号安全只展示脱敏号码，保存资料不会覆盖它；如需换绑请联系客服。</p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-3">
              {saveMsg && (
                <span className={`text-xs ${saveMsg === '资料已保存' ? 'text-[var(--color-duo-green-ink)]' : 'text-red-600'}`} role="status">
                  {saveMsg}
                </span>
              )}
              <Button onClick={() => void handleSaveAll()} disabled={saving} data-testid="profile-save-all" className="min-h-[44px] bg-[var(--color-duo-green)] border-b-2 border-[var(--color-duo-green-dark)] px-4 font-bold text-neutral-900 hover:brightness-105">
                {saving ? '保存中...' : '保存资料'}
              </Button>
            </div>
            <p className="text-xs text-[var(--color-duo-wolf)]">下方「服务商信息」的简介、区域与接单开关也一并在这里保存。</p>
          </CardContent>
        </Card>

        {/* Provider Section */}
        {isProvider && (
          <Card className="border-2 border-[var(--color-duo-swan)] bg-white">
            <CardHeader>
              <CardTitle className="text-base text-[var(--color-duo-eel)]">服务商信息</CardTitle>
              <CardDescription className="text-[var(--color-duo-wolf)]">管理您的服务简介、技能标签和服务区域</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">个人简介</label>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="简单介绍您的服务经验..."
                  className="flex min-h-[80px] w-full rounded-md border-2 border-[var(--color-duo-swan)] bg-white px-3 py-2 text-sm text-[var(--color-duo-eel)] shadow-sm placeholder:text-[var(--color-duo-hare)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-duo-blue)]"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium text-[var(--color-duo-eel)]">技能与资质</label>
                  <div className="space-y-2 px-1 py-1" data-testid="profile-skills">
                    {skillList.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {skillList.map((s) => (
                          <span key={s} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-1 text-xs font-bold text-[var(--color-duo-blue-ink)]">
                            {s}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-sm text-[var(--color-duo-wolf)]">尚未登记技能标签</span>
                    )}
                    <p className="text-xs text-[var(--color-duo-wolf)]">
                      高敏资质状态：
                      {profile.skills_gate === 'OPEN'
                        ? '已通过审核（可接高敏单）'
                        : profile.skills_gate === 'CERT_REQUIRED'
                          ? '待审核'
                          : '未申请'}
                    </p>
                    <Link href="/workspace/skills" className="text-sm font-medium text-[var(--color-duo-blue-ink)] hover:underline">
                      去预审中心管理技能与资质 →
                    </Link>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-[var(--color-duo-eel)]">服务区域</label>
                  <Input value={serviceAreas} onChange={(e) => setServiceAreas(e.target.value)} placeholder="如: 三里屯, 望京, 国贸" className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]" />
                </div>
              </div>
              <div className="flex items-start gap-3 rounded-md border-2 border-[var(--color-duo-swan)] p-3">
                <input
                  type="checkbox"
                  checked={acceptsCustom}
                  onChange={(e) => setAcceptsCustom(e.target.checked)}
                  className="mt-1 h-4 w-4"
                  data-testid="accepts-custom-toggle"
                />
                <div>
                  <p className="text-sm font-medium text-[var(--color-duo-eel)]">接受定制单</p>
                  <p className="text-xs text-[var(--color-duo-wolf)]">接受定制条件可以增加收入，但要满足额外需求；关闭后只接基础需求单。修改后点上方「保存资料」统一生效。</p>
                </div>
              </div>
              <p className="text-xs text-[var(--color-duo-wolf)]">本卡修改与个人信息共用上方「保存资料」按钮统一保存。</p>
            </CardContent>
          </Card>
        )}

        {/* 模块1 信用分明细（本人记录） */}
        <Card className="border-2 border-[var(--color-duo-swan)] bg-white">
          <CardHeader>
            <CardTitle className="text-base text-[var(--color-duo-eel)]">信用分明细</CardTitle>
            <CardDescription className="text-[var(--color-duo-wolf)]">最近的信用增减记录（仅本人可见）</CardDescription>
          </CardHeader>
          <CardContent>
            {/* 模块7 《信用分规则与恢复说明》：明示分值与修复路径（与系统真实改分口径一致） */}
            <div className="mb-3 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="credit-rules">
              <p className="font-bold text-[var(--color-duo-eel)]">信用分规则与恢复说明（满分 100）</p>
              <p>合同评价在双方揭晓时生效：5★ ＋2 · 4★ ＋1 · 3★ ±0 · 2★ −3 · 1★ −5。准时到场、按约交验与验收放款等正向服务会加分；爽约、迟到违约、争议败诉等会扣分，明细见下方逐笔记录。</p>
              <p>修复方式：把分数丢了不要紧——继续正常完成订单、准时服务拿到好评即可逐步回升；长期没有负面事件时分数也会随时间自然修复。评价是双盲且批次匿名的：本单评分不单独亮出，累计满额或周期到期后打乱顺序统一在口碑墙展示。</p>
            </div>
            {creditEvents.length === 0 ? (
              <p className="text-sm text-[var(--color-duo-wolf)]" data-testid="credit-events-empty">
                暂无信用变动记录，完成订单后这里会显示明细。
              </p>
            ) : (
              <ul className="space-y-2" data-testid="credit-events-list">
                {aggregateCreditEventsForDisplay(creditEvents).map((e, i) => (
                  <li key={e.id ?? i} className="flex items-center gap-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm">
                    <span className={`font-black ${(e.delta ?? 0) >= 0 ? 'text-[var(--color-duo-green-ink)]' : 'text-[var(--color-duo-red-dark)]'}`}>
                      {(e.delta ?? 0) >= 0 ? `+${e.delta ?? 0}` : e.delta}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[var(--color-duo-eel)]">{e.reason ?? '信用变动'}</span>
                    <span className="shrink-0 text-xs text-[var(--color-duo-hare)]">
                      {e.created_at ? new Date(e.created_at).toLocaleDateString() : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* 模块1 短信号首次设密（系统随机密码账号专属，免原密码一次） */}
        {isSmsDefault && !passwordSet && (
          <Card className="border-2 border-[var(--color-duo-blue)]/40 bg-white" data-testid="first-set-password-card">
            <CardHeader>
              <CardTitle className="text-base text-[var(--color-duo-eel)]">设置登录密码</CardTitle>
              <CardDescription className="text-[var(--color-duo-wolf)]">
                您当前是短信登录账号，尚未设置邮箱密码。设置后即可用手机号邮箱 + 密码登录，今后更改密码需提供当前密码。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  type="password"
                  value={firstPw}
                  onChange={(e) => setFirstPw(e.target.value)}
                  placeholder="新密码（至少6位）"
                  aria-label="首次设置新密码"
                  data-testid="first-set-new-password"
                  className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]"
                />
                <Input
                  type="password"
                  value={firstPwConfirm}
                  onChange={(e) => setFirstPwConfirm(e.target.value)}
                  placeholder="再次输入新密码"
                  aria-label="确认首次设置新密码"
                  data-testid="first-set-confirm-password"
                  className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]"
                />
              </div>
              <div className="flex justify-end">
                <Button
                  onClick={() => void handleFirstSetPassword()}
                  disabled={firstSetBusy}
                  data-testid="first-set-password-btn"
                  className="min-h-[44px] bg-[var(--color-duo-green)] border-b-2 border-[var(--color-duo-green-dark)] px-4 font-bold text-neutral-900 hover:brightness-105"
                >
                  {firstSetBusy ? '设置中…' : '设置登录密码'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Change Password */}
        <Card className="border-2 border-[var(--color-duo-swan)] bg-white">
          <CardHeader>
            <CardTitle className="text-base text-[var(--color-duo-eel)]">修改密码</CardTitle>
            <CardDescription className="text-[var(--color-duo-wolf)]">密码长度至少为6位</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">当前密码</label>
                <Input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="输入当前密码" className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]" />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">新密码</label>
                <Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="输入新密码" className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]" />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-[var(--color-duo-eel)]">确认新密码</label>
                <Input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="再次输入新密码" className="border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]" />
              </div>
            </div>
            <div className="flex justify-end">
              <Button onClick={handleChangePassword} disabled={changingPassword} className="bg-white border-2 border-[var(--color-duo-swan)] text-[var(--color-duo-eel)] hover:border-[var(--color-duo-green)]/40">
                {changingPassword ? '修改中...' : '修改密码'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
