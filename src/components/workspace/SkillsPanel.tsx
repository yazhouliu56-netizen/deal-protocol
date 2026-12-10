"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "@/components/SessionProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { RISK_LABELS } from "./status-labels";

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
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
const labelCls = "block text-sm font-medium text-slate-700";

function gateText(gate: string | null | undefined, risk: string | null | undefined): string {
  if (gate === "CERT_REQUIRED" || risk === "high") return "需补充证照（CERT_REQUIRED）";
  return "可接单（OPEN）";
}

export default function SkillsPanel() {
  const { user } = useSession();
  const [archive, setArchive] = useState<ProfileArchive | null>(null);
  const [experience, setExperience] = useState("");
  const [serviceAreas, setServiceAreas] = useState("");
  const [bio, setBio] = useState("");
  const [certNote, setCertNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [certBusy, setCertBusy] = useState(false);
  const [msg, setMsg] = useState("");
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
    if (!sb || !user) return;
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
      if (Array.isArray(a.skills)) setExperience((prev) => prev || a.skills!.join("、"));
    }
  }, [user]);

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
    setMsg("");
    setResult(null);
    if (!experience.trim()) {
      setMsg("请先用大白话写写你会做什么、做过什么。");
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
        setMsg(`预审失败：${j.error || "请稍后再试"}`);
        return;
      }
      const out = {
        tags: j.tags ?? [],
        riskTier: j.riskTier,
        gate: j.gate ?? "OPEN",
        needsCertificate: !!j.needsCertificate,
        source: j.source ?? "rules",
        persisted: !!j.persisted,
      };
      setResult(out);
      // 同步落简介/服务区域（技能标签已由预审接口落库）
      await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bio: bio || undefined, service_areas: serviceAreas || undefined }),
      }).catch(() => {});
      setMsg(
        out.riskTier === "high"
          ? "预审结论：高风险，必须先在下方登记证照资质才能接对应单。"
          : "预审通过，标签已保存到你的档案，现在就能去大厅接单。",
      );
      await load();
    } catch {
      setMsg("预审请求失败，请检查网络后重试。");
    } finally {
      setBusy(false);
    }
  };

  const registerCertificate = async () => {
    if (!certNote.trim()) {
      setMsg("请先填写要登记的资质说明（例如：高压电工证，编号 1234，已通过年审）。");
      return;
    }
    setCertBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ certificateNote: certNote.trim() }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setMsg(`登记失败：${j.message || j.error || "请稍后重试"}`);
        return;
      }
      setMsg("证照资质已登记到档案。高敏门禁在接单时会自动复核——现在可以再去大厅试接刚才被拦的单。");
      setCertNote("");
      await load();
    } catch {
      setMsg("登记请求失败，请稍后重试。");
    } finally {
      setCertBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">当前技能档案</h2>
        {archive ? (
          <div className="mt-3 space-y-2 text-sm text-slate-700">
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
                  <span key={s} className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs text-blue-800">{s}</span>
                ))}
              </p>
            )}
            {archive.bio && <p className="text-slate-600">简介：{archive.bio}</p>}
            {archive.service_areas && <p className="text-slate-600">服务区域：{archive.service_areas}</p>}
            <p className="text-xs text-slate-400">
              {archive.skills_audited_at
                ? `上次 AI 预审：${new Date(archive.skills_audited_at).toLocaleString()}`
                : "尚未做过 AI 预审，在下方填经验一键预审。"}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-500">档案加载中…</p>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">AI 技能预审</h2>
        <p className="mt-1 text-sm text-slate-500">
          用大白话写你会做什么（比如「会日常保洁和收纳整理，干了两年」），AI 会提炼技能标签并评定风险：
          低/中风险直接通过，高敏行业（如高压电工、医疗、驾驶）会标为需要补证照。
        </p>
        <div className="mt-4 space-y-4">
          <div>
            <label className={labelCls} htmlFor="ws-exp">我的技能经验（大白话）</label>
            <textarea
              id="ws-exp"
              rows={4}
              className={inputCls}
              placeholder="例如：做过两年家庭保洁，擅长厨房深度清洁和衣柜收纳，自带工具"
              value={experience}
              onChange={(e) => setExperience(e.target.value)}
            />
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
            className="rounded-full bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {busy ? "AI 预审中…" : "提交并由 AI 预审能力"}
          </button>
          {result && (
            <div className="rounded-xl bg-slate-50 p-4 text-sm">
              <p>
                判定结果：<span className="font-bold">{RISK_LABELS[result.riskTier] ?? result.riskTier}</span>
                {" · "}
                {result.gate === "CERT_REQUIRED" ? "需补充证照（CERT_REQUIRED）" : "可直接接单（OPEN）"}
                {" · "}
                来源：{result.source === "llm" ? "AI 大模型" : "规则兜底"}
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

      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
        <h2 className="text-lg font-bold text-amber-900">补充 / 模拟资质证明材料</h2>
        <p className="mt-1 text-sm text-amber-800">
          高敏技能（高压电工、医疗、驾驶等）默认被接单门禁拦截。在这里登记一条资质说明即可模拟补证：
          登记后重新去大厅接单应能通过。接单接口以 `verification_certificates` 非空为放行条件。
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            className={`${inputCls} max-w-xl`}
            placeholder="例如：高压电工证（模拟登记），编号 TEST-001"
            value={certNote}
            onChange={(e) => setCertNote(e.target.value)}
          />
          <button
            onClick={() => void registerCertificate()}
            disabled={certBusy}
            className="rounded-full bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
          >
            {certBusy ? "登记中…" : "登记资质"}
          </button>
        </div>
        {msg && <p className="mt-3 rounded-lg bg-white px-4 py-3 text-sm text-slate-800">{msg}</p>}
        <p className="mt-3 text-sm">
          <Link href="/workspace?view=provider" className="font-medium text-blue-700 underline">去服务方大厅验证门禁 →</Link>
        </p>
      </section>
    </div>
  );
}
