import type { Metadata } from "next";
import { ShieldCheck, TriangleAlert } from "lucide-react";
import { getServiceClient } from "@/lib/supabase-client";
import { maskPublicArea } from "@/lib/demand/public-area";
import { latestRows, evaluateSide } from "@/lib/guard-watch";
import { withTimeout } from "@/lib/with-timeout";
import PublicShell from "@/components/shared/PublicShell";

/**
 * 批15 免登录亲友行程守护页（/safety/share/[token]）：服务端按令牌校验后脱敏渲染——
 * 只见脱敏商圈、约 1km 网格位置、服务状态、实名徽章、最近活动与 SOS 状态；零姓名/电话/精确门牌。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "行程守护 | Deal Protocol",
  description: "亲友行程守护更新中（脱敏位置与安全状态，请勿转发给无关人员）。",
};

function roundedCoord(v: number | null | undefined): string {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "暂无定位";
}

async function SafetySharePageInner({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const svc = getServiceClient();
  // eslint-disable-next-line react-hooks/purity -- 服务端单次渲染取时合法
  const nowMs = Date.now();

  const { data: share } = await svc
    .from("safety_shares")
    .select("token, user_id, contract_id, expires_at")
    .eq("token", token)
    .maybeSingle();
  const sh = share as { contract_id?: string; expires_at?: string } | null;
  const expired = !sh || !sh.expires_at || Date.parse(sh.expires_at) <= nowMs;

  if (expired || !sh?.contract_id) {
    return (
      <PublicShell maxWidth="max-w-md" testId="safety-share-expired">
        <p className="py-10 text-center text-lg font-bold text-[var(--color-duo-eel)]">守护链接已过期</p>
        <p className="text-center text-sm leading-6 text-[var(--color-duo-wolf)]">
          该行程分享已失效（结案后 24 小时自动作废）。如需确认对方安全，请直接电话联系本人。
        </p>
      </PublicShell>
    );
  }

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, service_stage, dispute_status, demand_id")
    .eq("id", sh.contract_id)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; fund_status?: string | null;
    service_stage?: number | null; dispute_status?: string | null; demand_id?: string | null;
  } | null;

  const FUND_LABEL: Record<string, string> = {
    HELD: "服务进行中",
    PENDING_HELD: "等待平台暂存确认",
    COMPLETED: "已完成待结算",
    SATISFACTION_HELD: "结算中",
    SETTLED: "已结案",
    CANCELLED: "已取消",
  };
  const STAGE_LABEL = ["尚未开始", "已接单", "已出发", "已到达现场", "服务进行中", "已完成"];

  let publicArea: string | null = null;
  let protocolUuid: string | null = null;
  let verifiedFlags: Array<{ role: string; verified: boolean }> = [];
  let sides: Array<{ roleLabel: string; stateText: string; coordText: string; lastSeenText: string }> = [];
  let sosActive = false;
  let lastCheckinText = "暂无报平安记录";

  if (c) {
    if (c.demand_id) {
      const { data: dem } = await svc.from("demands").select("protocol_id").eq("id", c.demand_id).maybeSingle();
      protocolUuid = (dem as { protocol_id?: string | null } | null)?.protocol_id ?? null;
    }
    if (protocolUuid) {
      const { data: proto } = await svc.from("protocols").select("category_fields").eq("id", protocolUuid).maybeSingle();
      const bp = (((proto as { category_fields?: Record<string, unknown> } | null)?.category_fields?.bizParams ?? {}) as Record<string, unknown>);
      if (bp.onlineOnly !== true) {
        publicArea = maskPublicArea(
          typeof bp.publicArea === "string" && bp.publicArea ? bp.publicArea : (typeof bp.area === "string" ? bp.area : ""),
        ) || null;
      }
      const { data: sosEv } = await svc
        .from("evidence_log")
        .select("id")
        .eq("protocol_id", protocolUuid)
        .eq("event_type", "sos")
        .gte("created_at", new Date(nowMs - 24 * 3600_000).toISOString())
        .limit(1);
      sosActive = (sosEv ?? []).length > 0;
    }
    const partyIds = [c.customer_id, c.provider_id].filter(Boolean) as string[];
    if (partyIds.length > 0) {
      const { data: profs } = await svc.from("profiles").select("id, verification_status").in("id", partyIds);
      const byId = new Map(((profs ?? []) as Array<{ id: string; verification_status?: string | null }>).map((p) => [String(p.id), p.verification_status]));
      verifiedFlags = [
        { role: "下单人", verified: byId.get(String(c.customer_id)) === "approved" },
        { role: "服务方", verified: byId.get(String(c.provider_id)) === "approved" },
      ];
    }
    if (c.demand_id) {
      const rows = await latestRows(svc, c.demand_id);
      sides = rows.map((r) => {
        const view = evaluateSide(r, nowMs);
        const mins = Math.max(0, Math.round((nowMs - Date.parse(r.created_at)) / 60000));
        return {
          roleLabel: r.reporter_id === c.customer_id ? "下单人" : "服务方",
          stateText: view?.state === "LIVE" ? "信号正常" : view?.state === "DEGRADED" ? "信号中断中" : view?.state === "LOST" ? "长时间未活动" : "定位已关闭",
          coordText: `${roundedCoord(r.lat)}, ${roundedCoord(r.lng)}（约 1km 网格）`,
          lastSeenText: mins < 1 ? "刚刚活动" : `${mins} 分钟前活动`,
        };
      });
      const checkinRow = rows.find((r) => r.checkin);
      if (checkinRow) {
        const mins = Math.max(0, Math.round((nowMs - Date.parse(checkinRow.created_at)) / 60000));
        lastCheckinText = mins < 1 ? "刚刚已报平安" : `${mins} 分钟前已报平安`;
      }
    }
  }

  const fundLabel = FUND_LABEL[String(c?.fund_status ?? "")] ?? "服务状态确认中";
  const stageLabel = STAGE_LABEL[Math.max(0, Math.min(5, c?.service_stage ?? 0))];

  return (
    <PublicShell maxWidth="max-w-md" testId="safety-share-page">
      <header className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <p className="text-sm font-bold text-[var(--color-duo-blue-ink)]">行程守护</p>
        <h1 className="mt-1 text-xl font-black text-[var(--color-duo-eel)]">亲友安全守护中</h1>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
          {fundLabel} · {stageLabel}
          {publicArea ? ` · 区域：${publicArea}` : ""}
        </p>
        {sosActive && (
          <p className="mt-3 flex items-center gap-1.5 rounded-xl bg-red-50 px-3 py-2 text-sm font-bold text-red-700" data-testid="safety-share-sos-active" role="alert">
            <TriangleAlert className="size-4" aria-hidden="true" />
            对方刚触发过 SOS，请立即电话联系本人确认安全。
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {verifiedFlags.map((v) => (
            <span key={v.role} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${v.verified ? "bg-[var(--color-duo-green)]/20 text-[var(--color-duo-green-ink)]" : "bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)]"}`}>
              <ShieldCheck className="size-3.5" aria-hidden="true" />
              {v.role}：{v.verified ? "实名已核验" : "未实名核验"}
            </span>
          ))}
        </div>
      </header>

      <section className="mt-4 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">最新位置（脱敏网格）</h2>
        {sides.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">暂时还没有位置更新，对方出发后会自动上报。</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {sides.map((s) => (
              <li key={s.roleLabel} className="rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-eel)]" data-testid="safety-share-side">
                <b>{s.roleLabel}</b>：{s.stateText}
                <span className="block text-xs text-[var(--color-duo-wolf)]">位置 {s.coordText} · {s.lastSeenText}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="safety-share-checkin">{lastCheckinText}</p>
      </section>

      <p className="mt-4 text-[11px] leading-4 text-[var(--color-duo-hare)]">
        本页仅展示脱敏区域与安全状态，不含姓名、电话与精确门牌；链接于结案后 24 小时自动失效，请勿转发给无关人员。
      </p>
    </PublicShell>
  );
}

/**
 * 第6刀总超时熔断：串行多查整体 4s 硬顶——DB 慢查/断连时回落「链接已过期」安全壳（不悬挂、不泄漏）。
 */
export default async function SafetySharePage({ params }: { params: Promise<{ token: string }> }) {
  try {
    return await withTimeout(SafetySharePageInner({ params }), 4000, "safety-share-timeout");
  } catch {
    return (
      <PublicShell maxWidth="max-w-md" testId="safety-share-expired">
        <p className="py-10 text-center text-lg font-bold text-[var(--color-duo-eel)]">守护链接已过期</p>
        <p className="text-center text-sm leading-6 text-[var(--color-duo-wolf)]">
          该行程分享已失效（结案后 24 小时自动作废）。如需确认对方安全，请直接电话联系本人。
        </p>
      </PublicShell>
    );
  }
}
