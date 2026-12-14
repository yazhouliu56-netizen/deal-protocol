"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "@/components/SessionProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { RISK_LABELS, UNKNOWN_STATUS_LABEL, skillGateLabel } from "./status-labels";
import AiProgressCard from "./AiProgress";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { ListSkeleton } from "./Skeletons";

interface ProfileArchive {
  bio: string | null;
  skills: string[] | null;
  service_areas: string | null;
  skills_risk_tier: string | null;
  skills_gate: string | null;
  skills_audited_at: string | null;
  verification_certificates: unknown;
  verification_status: string | null;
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
      .select("bio, skills, service_areas, skills_risk_tier, skills_gate, skills_audited_at, verification_certificates, verification_status")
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
          ? "预审结论：高风险，必须先在下方登记证照资质才能接对应单。"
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
      setCertMsg("证照资质已登记到档案。高敏门禁在接单时会自动复核——现在可以再去大厅试接刚才被拦的单。");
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
                🎙️ {voice.listening ? "正在听…点我结束" : "语音自述"}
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
    </div>
  );
}
