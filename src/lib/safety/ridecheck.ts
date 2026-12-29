import type { SupabaseClient } from "@supabase/supabase-js";
import { isRideOverdue, rideExpectedEndMs } from "./policy";
import { dispatchRideCheckWakeup, sendRideCheckSmsOnce } from "../notifications/dispatch-wakeup";

type Svc = SupabaseClient;

/**
 * 批15 RideCheck 主动探询扫描（cron hourly）：
 * 线下履约已开工（stage 2–4）且超过预计结束 +30 分钟宽限、无更新报平安 → 给双方发安全探询通知；
 * 超过预计结束 +2 小时仍无报平安 → 升级：通知双方紧急联系人（短信尽力送达）+ 平台管理员站内告警。
 * 防重复：当日探询过的合同不再重复发探询通知（metadata.ridecheck_contract 去重）。
 */
export async function sweepRideChecks(svc: Svc, now: Date = new Date()): Promise<{ probed: number; escalated: number }> {
  const nowMs = now.getTime();
  let probed = 0;
  let escalated = 0;
  try {
    const { data: contracts } = await svc
      .from("contracts")
      .select("id, customer_id, provider_id, demand_id, fund_status, service_stage, stage_entered_at, terms")
      .eq("fund_status", "HELD")
      .in("service_stage", [2, 3, 4])
      .limit(200);
    const rows = (contracts ?? []) as Array<{
      id: string; customer_id?: string | null; provider_id?: string | null; demand_id?: string | null;
      service_stage?: number | null; stage_entered_at?: string | null; terms?: string | null;
    }>;
    if (rows.length === 0) return { probed, escalated };

    const demandIds = [...new Set(rows.map((r) => r.demand_id).filter(Boolean))] as string[];
    const lastCheckinByDemand = new Map<string, number>();
    if (demandIds.length > 0) {
      const { data: pings } = await svc
        .from("guard_breadcrumbs")
        .select("demand_id, created_at")
        .in("demand_id", demandIds)
        .eq("checkin", true)
        .order("created_at", { ascending: false })
        .limit(500);
      for (const p of (pings ?? []) as Array<{ demand_id: string; created_at: string }>) {
        if (!lastCheckinByDemand.has(p.demand_id)) {
          lastCheckinByDemand.set(p.demand_id, Date.parse(p.created_at));
        }
      }
    }

    const dayStartIso = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();

    for (const c of rows) {
      let durationMinutes: number | null = null;
      try {
        const terms = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {};
        const d1 = Number(terms.durationMinutes);
        const biz = (terms.bizParams ?? {}) as Record<string, unknown>;
        const d2 = Number(biz.durationMinutes);
        durationMinutes = Number.isFinite(d1) && d1 > 0 ? d1 : Number.isFinite(d2) && d2 > 0 ? d2 : null;
      } catch {
        durationMinutes = null;
      }
      const lastCheckinMs = c.demand_id ? (lastCheckinByDemand.get(c.demand_id) ?? null) : null;
      if (!isRideOverdue({ stageEnteredAt: c.stage_entered_at ?? null, durationMinutes, lastCheckinMs, nowMs })) continue;
      const expectedEnd = rideExpectedEndMs(c.stage_entered_at ?? null, durationMinutes);
      if (expectedEnd == null) continue;

      // 当日已探询则跳过探询通知（升级通道仍会在 +2h 后独立触发）
      const { data: probedToday } = await svc
        .from("notifications")
        .select("id")
        .eq("type", "order")
        .filter("metadata->>ridecheck_contract", "eq", c.id)
        .gte("created_at", dayStartIso)
        .limit(1);
      const alreadyProbed = ((probedToday ?? []) as unknown[]).length > 0;

      if (!alreadyProbed) {
        const notes = [c.customer_id, c.provider_id]
          .filter((v): v is string => !!v)
          .map((user_id) => ({
            user_id,
            title: "🛡️ 安全探询：请问目前一切平安吗？",
            content: "检测到这次服务已超过预计结束时间，还没有新的报平安记录。若一切平安，请打开订单页点「报平安」；如遇危险可一键 SOS。",
            type: "order",
            link_url: `/workspace/contracts/${c.id}`,
            metadata: { contractId: c.id, category: "safety", ridecheck: true, ridecheck_contract: c.id },
          }));
        if (notes.length > 0) {
          await svc.from("notifications").insert(notes).then(() => {}, () => {});
          probed += 1;
          // 第2刀探询强唤醒：Push+短信当事人（冷却防轰炸，失败不阻断扫描）
          await dispatchRideCheckWakeup(svc, {
            contractId: c.id, level: "probe",
            userIds: [c.customer_id, c.provider_id].filter((v): v is string => !!v),
          }).catch(() => {});
        }
      }

      // 升级：超过预计结束 2 小时仍无更新报平安 → 亲友短信 + 管理员告警
      const stillSilent = lastCheckinMs == null || lastCheckinMs <= expectedEnd;
      if (nowMs > expectedEnd + 2 * 3600_000 && stillSilent) {
        escalated += 1;
        try {
          const partyIds = [c.customer_id, c.provider_id].filter(Boolean) as string[];
          const { data: contacts } = partyIds.length > 0
            ? await svc.from("emergency_contacts").select("phone").in("user_id", partyIds).limit(10)
            : { data: [] };
          for (const ct of (contacts ?? []) as Array<{ phone: string }>) {
            // 第2刀：同合同同号码 2h 冷却，防逐小时扫描重复轰炸紧急联系人
            await sendRideCheckSmsOnce(
              ct.phone, c.id,
              "【OTO安全探询升级】您的亲友在平台的一次服务已超时没报平安，请立即电话联系确认平安；如联系不上请报警。",
            ).catch(() => false);
          }
          await dispatchRideCheckWakeup(svc, { contractId: c.id, level: "escalated", userIds: partyIds }).catch(() => {});
        } catch {
          /* 短信链异常不阻断告警落库 */
        }
        const { data: admins } = await svc.from("profiles").select("id").in("role", ["admin", "ADMIN"]).limit(20);
        const adminNotes = ((admins ?? []) as Array<{ id: string }>).map((a) => ({
          user_id: a.id,
          title: "RideCheck 升级告警",
          content: `合同 ${c.id} 超时未报平安超 2 小时，已升级通知双方紧急联系人，请值班跟进。`,
          type: "sos_alert",
          link_url: `/workspace/contracts/${c.id}`,
          metadata: { contractId: c.id, category: "safety", ridecheck_escalated: true },
        }));
        if (adminNotes.length > 0) {
          await svc.from("notifications").insert(adminNotes).then(() => {}, () => {});
        }
      }
    }
  } catch (e) {
    console.warn("[ridecheck] sweep skipped:", e instanceof Error ? e.message : String(e));
  }
  return { probed, escalated };
}
