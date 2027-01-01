"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "@/components/SessionProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { RISK_LABELS, UNKNOWN_STATUS_LABEL, skillGateLabel } from "./status-labels";
import AiProgressCard from "./AiProgress";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { ListSkeleton } from "./Skeletons";
import { Camera, Plus, Trash2, Wrench } from "lucide-react";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import OnboardingExamsCard from "@/components/skills/OnboardingExamsCard";
import PoliceClearanceCard from "@/components/skills/PoliceClearanceCard";

interface ProfileArchive {
  bio: string | null;
  skills: string[] | null;
  service_areas: string | null;
  skills_risk_tier: string | null;
  skills_gate: string | null;
  skills_audited_at: string | null;
  verification_certificates: unknown;
  verification_status: string | null;
  gear_list?: string[] | null;
  portfolio_items?: Array<{ url: string; caption: string }> | null;
  expected_hourly_yuan?: number | null;
  service_promise_required?: boolean | null;
}

const inputCls =
  "w-full rounded-lg border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none";
const labelCls = "block text-sm font-medium text-[var(--color-duo-wolf)]";

function gateText(gate: string | null | undefined, risk: string | null | undefined): string {
  return skillGateLabel(gate, risk);
}

export default function SkillsPanel() {
  const { user } = useSession();
  const voice = useVoiceConversation();
  const [expInterim, setExpInterim] = useState("");

  // 5B 语音自述：张嘴说话即可把经验转文字填进输入框（实时 interim 预览，最终追加）。
  const toggleExpVoice = () => {
    if (voice.listening) {
      voice.stopListening();
      return;
    }
    voice.stopSpeaking();
    void voice.startListening({
      onText: (t) => {
        setExpInterim("");
        setExperience((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t));
      },
      onInterim: (t) => setExpInterim(t),
      onError: (m) => setAuditMsg(m),
    });
  };
  const [archive, setArchive] = useState<ProfileArchive | null>(null);
  const [archiveLoaded, setArchiveLoaded] = useState(false);
  const [experience, setExperience] = useState("");
  const [serviceAreas, setServiceAreas] = useState("");
  const [bio, setBio] = useState("");
  const [certNote, setCertNote] = useState("");
  // 批18 装备清单与作品案例（本地草稿态，点保存经 PATCH 落库）
  const [gearDraft, setGearDraft] = useState("");
  const [gearMsg, setGearMsg] = useState("");
  const [portfolioCaption, setPortfolioCaption] = useState("");
  // 批19A 期望基准价与规范承诺确认
  const [hourlyDraft, setHourlyDraft] = useState("");
  const [hourlyMsg, setHourlyMsg] = useState("");
  const [promiseBusy, setPromiseBusy] = useState(false);
  const [portfolioMsg, setPortfolioMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [certBusy, setCertBusy] = useState(false);
  const [auditMsg, setAuditMsg] = useState("");
  const [certMsg, setCertMsg] = useState("");
  const [result, setResult] = useState<{
    tags: string[];
    riskTier: string;
    gate: string;
    needsCertificate: boolean;
    source: string;
    persisted: boolean;
  } | null>(null);

  const load = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !user) { setArchiveLoaded(true); return; }
    const { data } = await sb
      .from("profiles")
      .select("bio, skills, service_areas, skills_risk_tier, skills_gate, skills_audited_at, verification_certificates, verification_status, gear_list, portfolio_items, expected_hourly_yuan, service_promise_required")
      .eq("id", user.id)
      .maybeSingle();
    if (data) {
      const a = data as ProfileArchive;
      setArchive(a);
      setBio(a.bio ?? "");
      setServiceAreas(a.service_areas ?? "");
      // 8A：经验框不再回填标签串（标签另行成组展示）；原文自述不落库回填，避免拿标签重复审核。
    }
    setArchiveLoaded(true);
    // setter 为 useState 稳定引用，列全以满足手工记忆校验（值不变）。
  }, [user, setArchive, setBio, setServiceAreas, setArchiveLoaded]);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  const certCount = Array.isArray(archive?.verification_certificates)
    ? (archive!.verification_certificates as unknown[]).length
    : archive?.verification_certificates
      ? 1
      : 0;

  const runAudit = async () => {
    setAuditMsg("");
    setResult(null);
    if (!experience.trim()) {
      setAuditMsg("请先用大白话写写你会做什么、做过什么。");
      return;
    }
    setBusy(true);
    try {
      const text = certNote.trim()
        ? `${experience.trim()}\n补充资质说明：${certNote.trim()}`
        : experience.trim();
      const res = await fetch("/api/provider/skills/audit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        tags?: string[];
        riskTier?: string;
        gate?: string;
        needsCertificate?: boolean;
        source?: string;
        persisted?: boolean;
        error?: string;
      };
      if (!res.ok || !j.riskTier) {
        setAuditMsg(`预审失败：${j.error || "请稍后再试"}`);
        return;
      }
      const out = {
        // 批11：前端同口径收口最多 3 个核心标签（后端同限，双保险温和提示不报错）
        tags: (j.tags ?? []).slice(0, 3),
        riskTier: j.riskTier,
        gate: j.gate ?? "OPEN",
        needsCertificate: !!j.needsCertificate,
        source: j.source ?? "rules",
        persisted: !!j.persisted,
      };
      setResult(out);
      // 同步落简介/服务区域（技能标签已由预审接口落库）；同步失败要透出，不再吞错假报成功。
      const syncRes = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bio: bio || undefined, service_areas: serviceAreas || undefined }),
      }).catch(() => null);
      const syncFailed = !syncRes || !syncRes.ok;
      setAuditMsg(
        (out.riskTier === "high"
          ? "预审结论：高风险，必须通过实名页技能证书核验后才能接对应单（文字登记仅待审，不直接放行）。"
          : "预审通过，标签已保存到你的档案，现在就能去大厅接单。") +
          (syncFailed ? "（注意：简介/区域同步未成功，请到个人中心检查后保存。）" : ""),
      );
      await load();
    } catch {
      setAuditMsg("预审请求失败，请检查网络后重试。");
    } finally {
      setBusy(false);
    }
  };

  const saveGear = async (next: string[]) => {
    setGearMsg("");
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gearList: next }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setGearMsg(`保存失败：${j.error ?? "请稍后重试"}`);
        return;
      }
      setArchive((a) => (a ? { ...a, gear_list: next } : a));
      setGearMsg("装备清单已保存到名片展示。");
    } catch {
      setGearMsg("保存失败，请稍后再试。");
    }
  };

  const savePortfolio = async (next: Array<{ url: string; caption: string }>) => {
    setPortfolioMsg("");
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ portfolioItems: next }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setPortfolioMsg(`保存失败：${j.error ?? "请稍后重试"}`);
        return;
      }
      setArchive((a) => (a ? { ...a, portfolio_items: next } : a));
      setPortfolioMsg("作品案例已保存到名片展示。");
    } catch {
      setPortfolioMsg("保存失败，请稍后再试。");
    }
  };

  const registerCertificate = async () => {
    if (!certNote.trim()) {
      setCertMsg("请先填写要登记的资质说明（例如：高压电工证，编号 1234，已通过年审）。");
      return;
    }
    setCertBusy(true);
    setCertMsg("");
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ certificateNote: certNote.trim() }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setCertMsg(`登记失败：${j.message || j.error || "请稍后重试"}`);
        return;
      }
      setCertMsg("资质说明已登记待审核。实名/证照审核通过后高敏门禁才会放行接单，请留意审核进度。");
      setCertNote("");
      await load();
    } catch {
      setCertMsg("登记请求失败，请稍后重试。");
    } finally {
      setCertBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">当前技能档案</h2>
        {!archiveLoaded ? (
          <ListSkeleton rows={1} />
        ) : archive ? (
          <div className="mt-3 space-y-2 text-sm text-[var(--color-duo-wolf)]">
            <p>
              风险分级：<span className="font-medium">{RISK_LABELS[archive.skills_risk_tier ?? ""] ?? "未预审"}</span>
              {" · "}
              准入状态：<span className="font-medium">{gateText(archive.skills_gate, archive.skills_risk_tier)}</span>
              {" · "}
              已登记资质：{certCount} 项
            </p>
            {Array.isArray(archive.skills) && archive.skills.length > 0 && (
              <p className="flex flex-wrap gap-1.5">
                {archive.skills.map((s) => (
                  <span key={s} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-0.5 text-xs text-blue-800">{s}</span>
                ))}
              </p>
            )}
            {archive.bio && <p className="text-[var(--color-duo-wolf)]">简介：{archive.bio}</p>}
            {archive.service_areas && <p className="text-[var(--color-duo-wolf)]">服务区域：{archive.service_areas}</p>}
            <p className="text-xs text-[var(--color-duo-hare)]">
              {archive.skills_audited_at
                ? `上次 AI 预审：${new Date(archive.skills_audited_at).toLocaleString()}`
                : "尚未做过 AI 预审，在下方填经验一键预审。"}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">暂无技能档案，在下方填写经验一键预审。</p>
        )}
      </section>

      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">AI 技能预审</h2>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
          用大白话写你会做什么（比如「会日常保洁和收纳整理，干了两年」），AI 会提炼技能标签并评定风险：
          低/中风险直接通过，高敏行业（如高压电工、医疗、驾驶）会标为需要补证照。
        </p>
        <p className="mt-1 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="skills-limit-hint">
          核心专长标签最多 3 个（按平台标准类目进入接单推送池）；经历自述可自由填写，3 个小标签之外的内容不会自动变成接单标签。
        </p>
        <div className="mt-4 space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className={labelCls} htmlFor="ws-exp">我的技能经验（大白话）</label>
              <button
                type="button"
                onClick={toggleExpVoice}
                aria-pressed={voice.listening}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
                  voice.listening
                    ? "voice-listening bg-[var(--color-duo-green)] text-neutral-900"
                    : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                }`}
              >
                {voice.listening ? "正在听…点我结束" : "语音自述"}
              </button>
            </div>
            <textarea
              id="ws-exp"
              rows={4}
              className={inputCls}
              placeholder="例如：做过两年家庭保洁，擅长厨房深度清洁和衣柜收纳，自带工具（也可以点上方语音自述张嘴说）"
              value={experience}
              onChange={(e) => setExperience(e.target.value)}
            />
            {expInterim && (
              <p className="mt-1 text-xs text-[var(--color-duo-blue-ink)]">正在识别：{expInterim}</p>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="ws-areas">服务区域</label>
              <input id="ws-areas" className={inputCls} placeholder="朝阳区、海淀区" value={serviceAreas} onChange={(e) => setServiceAreas(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="ws-bio">一句话简介</label>
              <input id="ws-bio" className={inputCls} placeholder="两年保洁经验，自备工具" value={bio} onChange={(e) => setBio(e.target.value)} />
            </div>
          </div>
          <button
            onClick={() => void runAudit()}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-5 py-2 text-sm font-medium text-neutral-900 hover:brightness-105 disabled:opacity-50"
          >
            {busy ? "AI 预审中…" : "提交并由 AI 预审能力"}
          </button>
          {auditMsg && (
            <p className="rounded-lg bg-white px-4 py-3 text-sm text-[var(--color-duo-eel)] shadow-sm" role="status">
              {auditMsg}
            </p>
          )}
          {busy && (
            <AiProgressCard
              steps={["提炼技能标签", "评估风险等级", "生成准入结论"]}
              estimateText="AI 预审中，通常几秒完成，请勿重复点击"
            />
          )}
          {result && (
            <div className="rounded-xl bg-[var(--color-duo-polar)] p-4 text-sm">
              <p>
                判定结果：<span className="font-bold">{RISK_LABELS[result.riskTier] ?? UNKNOWN_STATUS_LABEL}</span>
                {" · "}
                {skillGateLabel(result.gate, result.riskTier)}
                {" · "}
                来源：{result.source === "llm" ? "AI 大模型" : "平台规则"}
                {result.persisted ? " · 已存入档案" : " · 未落库（环境未迁移）"}
              </p>
              <p className="mt-2 flex flex-wrap gap-1.5">
                {result.tags.map((t) => (
                  <span key={t} className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs text-blue-900">{t}</span>
                ))}
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="rounded-3xl border border-amber-200 bg-amber-50 p-5">
        <h2 className="text-lg font-bold text-amber-900">资质证明（高敏技能必备）</h2>
        <p className="mt-1 text-sm leading-6 text-amber-800">
          高压电工、医疗、驾驶等高敏技能会被接单门禁拦截。请准备真实资质证书（照片即可），
          通过<Link href="/verification" className="font-medium underline">实名页「技能证书」</Link>提交核验，通过后即可接对应高敏单。
        </p>
        {process.env.NODE_ENV !== "production" && (
          <details className="mt-3 rounded-2xl border border-dashed border-amber-300 bg-white/60 p-3">
            <summary className="cursor-pointer text-xs font-medium text-amber-800">
              开发调试：文字模拟登记（仅本地环境，正式环境不显示）
            </summary>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                className={`${inputCls} max-w-xl`}
                placeholder="例如：高压电工证（模拟登记），编号 TEST-001"
                value={certNote}
                onChange={(e) => setCertNote(e.target.value)}
              />
              <button
                onClick={() => void registerCertificate()}
                disabled={certBusy}
                className="inline-flex min-h-[44px] items-center rounded-full bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {certBusy ? "登记中…" : "登记资质"}
              </button>
            </div>
          </details>
        )}
        {certMsg && <p className="mt-3 rounded-lg bg-white px-4 py-3 text-sm text-[var(--color-duo-eel)]" role="status">{certMsg}</p>}
        <p className="mt-3 text-sm">
          <Link href="/workspace?view=provider" className="font-medium text-[var(--color-duo-blue-ink)] underline">去服务方大厅验证门禁 →</Link>
        </p>
      </section>

      {/* 第2-3A刀：上岗考核（红线必考 + AI 共情面试），养老陪伴/陪诊类目接单门禁前置 */}
      <OnboardingExamsCard />

      {/* 第2-3B刀：电子无犯罪记录证明 AI 核验（高信任展示项，暂不加接单硬门禁） */}
      <PoliceClearanceCard />

      {/* 批18 装备清单与作品案例：公开信任信号（名片/报价展示），文案过合规、图片自动压缩 */}
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="gear-portfolio-section">
        <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--color-duo-eel)]">
          <Wrench className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 自带装备与过往作品
        </h2>
        <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
          写清你自带什么工具（最多 10 项），再放上最多 6 张代表作品图——买家在名片与报价里能直接看到，和 Urban Company 的「自带装备」信任信号一致。
        </p>

        <div className="mt-3">
          <label className={labelCls} htmlFor="ws-gear-input">自带装备（每项一行短词）</label>
          <ul className="mt-2 flex flex-wrap gap-1.5" data-testid="gear-list">
            {(archive?.gear_list ?? []).map((g, gi) => (
              <li key={`gear-${gi}-${g}`} className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-1 text-xs font-medium text-[var(--color-duo-blue-ink)]">
                {g}
                <button
                  type="button"
                  aria-label={`删除装备${g}`}
                  data-testid={`gear-remove-${gi}`}
                  onClick={() => void saveGear((archive?.gear_list ?? []).filter((_, i) => i !== gi))}
                  className="inline-flex size-5 items-center justify-center rounded-full hover:bg-white"
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id="ws-gear-input"
              data-testid="gear-input"
              className={`${inputCls} max-w-xs`}
              placeholder="如：高压清洗机、梯子、电钻套装"
              value={gearDraft}
              onChange={(e) => setGearDraft(e.target.value)}
              maxLength={30}
            />
            <button
              type="button"
              data-testid="gear-add-btn"
              disabled={!gearDraft.trim() || (archive?.gear_list ?? []).length >= 10}
              onClick={() => {
                const next = [...(archive?.gear_list ?? []), gearDraft.trim()].slice(0, 10);
                setGearDraft("");
                void saveGear(next);
              }}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
            >
              <Plus className="size-4" aria-hidden="true" /> 添加装备
            </button>
          </div>
          {gearMsg && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status">{gearMsg}</p>}
        </div>

        <div className="mt-5">
          <label className={labelCls}>过往作品案例图（最多 6 张，自动压缩）</label>
          <ul className="mt-2 flex flex-wrap gap-2" data-testid="portfolio-list">
            {(archive?.portfolio_items ?? []).map((it, pi) => (
              <li key={`pf-${pi}-${it.url.slice(0, 24)}`} className="relative" data-testid={`portfolio-item-${pi}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- 作品缩略图 dataURL */}
                <img src={it.url} alt={it.caption || "作品案例"} className="h-20 w-20 rounded-xl border border-[var(--color-duo-swan)] object-cover" />
                {it.caption && <span className="mt-1 block max-w-[80px] truncate text-[11px] text-[var(--color-duo-wolf)]">{it.caption}</span>}
                <button
                  type="button"
                  aria-label="删除作品"
                  data-testid={`portfolio-remove-${pi}`}
                  onClick={() => void savePortfolio((archive?.portfolio_items ?? []).filter((_, i) => i !== pi))}
                  className="absolute -right-1.5 -top-1.5 inline-flex size-6 items-center justify-center rounded-full bg-[var(--color-duo-eel)] text-white shadow-sm"
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
              <Camera className="size-4" aria-hidden="true" />
              上传作品图
              <input
                type="file"
                accept="image/*"
                data-testid="portfolio-photo-input"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  void (async () => {
                    const url = await downscalePhotoToDataUrl(f, { maxSide: 1024, quality: 0.82 }).catch(() => null);
                    if (!url) {
                      setPortfolioMsg("图片处理失败，请换一张试试。");
                      return;
                    }
                    const next = [...(archive?.portfolio_items ?? []), { url, caption: portfolioCaption.trim().slice(0, 60) }].slice(0, 6);
                    setPortfolioCaption("");
                    await savePortfolio(next);
                  })();
                }}
              />
            </label>
            <input
              aria-label="作品一句话说明"
              data-testid="portfolio-caption-input"
              value={portfolioCaption}
              onChange={(e) => setPortfolioCaption(e.target.value)}
              placeholder="一句话说明（如：厨房深度保洁完工）"
              maxLength={60}
              className={`${inputCls} max-w-xs`}
            />
            <span className="text-xs text-[var(--color-duo-hare)]">已上传 {(archive?.portfolio_items ?? []).length}/6 张</span>
          </div>
          {portfolioMsg && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status">{portfolioMsg}</p>}
        </div>

        {/* 批19A 期望基准时薪：新师傅冷启动价格锚（同城同类目去极值中位数聚合，匿名不外泄单人报价） */}
        <div className="mt-5 border-t border-[var(--color-duo-swan)] pt-4">
          <label className={labelCls} htmlFor="ws-hourly-input">我的期望基准（元/小时或起步价，选填）</label>
          <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
            填一个你平时接单的常规基准价：平台会把它与同城同类目同行的期望一起做去极值中位数，生成真实市场参考价（只出聚合数字，不暴露你填的单人价）。
            {archive?.expected_hourly_yuan != null && <> 当前已填 ¥{archive.expected_hourly_yuan}。</>}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id="ws-hourly-input"
              data-testid="expected-hourly-input"
              type="number"
              min={0}
              inputMode="decimal"
              className={`${inputCls} max-w-[180px]`}
              placeholder="如：60"
              value={hourlyDraft}
              onChange={(e) => setHourlyDraft(e.target.value)}
            />
            <button
              type="button"
              data-testid="expected-hourly-save-btn"
              disabled={!hourlyDraft.trim()}
              onClick={() => {
                void (async () => {
                  setHourlyMsg("");
                  try {
                    const res = await fetch("/api/profile", {
                      method: "PATCH",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ expectedHourlyYuan: Number(hourlyDraft) }),
                    });
                    const j = (await res.json().catch(() => ({}))) as { error?: string };
                    if (!res.ok) {
                      setHourlyMsg(`保存失败：${j.error ?? "请稍后重试"}`);
                      return;
                    }
                    setArchive((a) => (a ? { ...a, expected_hourly_yuan: Number(hourlyDraft) } : a));
                    setHourlyDraft("");
                    setHourlyMsg("期望基准已保存，将参与市场参考价聚合。");
                  } catch {
                    setHourlyMsg("保存失败，请稍后再试。");
                  }
                })();
              }}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
            >
              保存期望基准
            </button>
          </div>
          {hourlyMsg && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status">{hourlyMsg}</p>}
        </div>

        {/* 批19A 规范服务承诺门：仅本人可见的内部提醒（不展示任何单笔评价细节） */}
        {archive?.service_promise_required === true && (
          <div className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4" data-testid="service-promise-gate">
            <p className="text-sm font-bold text-amber-900">规范服务承诺待确认</p>
            <p className="mt-1 text-sm leading-6 text-amber-900">
              平台检测到你的近期服务规范口碑需要复核，派单权重暂时下调。确认下方承诺后即恢复正常权重——具体评价仍按匿名批次口碑池处理，不对任何单笔评价。
            </p>
            <p className="mt-1 text-sm leading-6 text-amber-900">我承诺：守时守约、礼貌服务、完工收尾整洁恢复原貌，不索要好评。</p>
            <button
              type="button"
              data-testid="service-promise-confirm-btn"
              disabled={promiseBusy}
              onClick={() => {
                void (async () => {
                  setPromiseBusy(true);
                  try {
                    const res = await fetch("/api/profile", {
                      method: "PATCH",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ servicePromiseConfirm: true }),
                    });
                    if (res.ok) setArchive((a) => (a ? { ...a, service_promise_required: false } : a));
                  } catch {
                    /* 保持门状态，下次重试 */
                  } finally {
                    setPromiseBusy(false);
                  }
                })();
              }}
              className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
            >
              {promiseBusy ? "确认中…" : "确认规范服务承诺，恢复派单权重"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
