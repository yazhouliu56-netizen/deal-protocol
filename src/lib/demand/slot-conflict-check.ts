/**
 * 服务端撞单校验助手（全站重整第 5 批）：候选单与服务者已有在途单统一经
 * base 纯函数 deriveDemandWindow 推导窗口后判重叠（显式时段 > startsAt+时长）。
 * 查库异常由本助手抛错，调用方必须 fail-closed 拒绝接单/报价（不再静默放行）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BOOKED_ACTIVE_STATUSES } from "@/lib/demand/booking";
import {
  deriveDemandWindow,
  windowsOverlap,
  type TimeslotWindowInput,
} from "@/base/dispatch/timeslot-conflict";

function protoWindowOf(categoryFields: unknown): { startsAt: string | null; durationMinutes: number | null } {
  const cf = (categoryFields ?? {}) as Record<string, unknown>;
  const bp = ((cf.bizParams ?? {}) as Record<string, unknown>) ?? {};
  const startsAt =
    typeof cf.startsAt === "string" ? cf.startsAt : typeof bp.startsAt === "string" ? bp.startsAt : null;
  const durRaw = bp.durationMinutes ?? cf.durationMinutes;
  const durationMinutes = typeof durRaw === "number" && durRaw > 0 ? durRaw : null;
  return { startsAt, durationMinutes };
}

export async function providerHasSlotConflict(
  svc: SupabaseClient,
  providerId: string,
  candidate: TimeslotWindowInput,
): Promise<boolean> {
  const cand = deriveDemandWindow(candidate);
  if (!cand) return false;
  const { data, error } = await svc
    .from("demands")
    .select("timeslot_start, timeslot_end, protocol_id")
    .eq("matched_provider_id", providerId)
    .in("status", [...BOOKED_ACTIVE_STATUSES]);
  if (error) throw new Error(`slot conflict check query failed: ${error.message}`);
  const rows = ((data ?? []) as Array<Record<string, unknown>>).filter(
    (r) => deriveDemandWindow(r) !== null || r.protocol_id,
  );
  if (rows.length === 0) return false;
  const pids = [...new Set(rows.map((r) => String(r.protocol_id ?? "")).filter(Boolean))];
  const protoWin = new Map<string, { startsAt: string | null; durationMinutes: number | null }>();
  if (pids.length > 0) {
    const { data: protos, error: protoErr } = await svc
      .from("protocols")
      .select("id, category_fields")
      .in("id", pids);
    if (protoErr) throw new Error(`slot conflict check protocol query failed: ${protoErr.message}`);
    for (const p of (protos ?? []) as Array<Record<string, unknown>>) {
      protoWin.set(String(p.id), protoWindowOf(p.category_fields));
    }
  }
  return rows.some((r) => {
    const pw = r.protocol_id ? protoWin.get(String(r.protocol_id)) : undefined;
    const w = deriveDemandWindow({
      timeslot_start: r.timeslot_start,
      timeslot_end: r.timeslot_end,
      startsAt: pw?.startsAt ?? undefined,
      durationMinutes: pw?.durationMinutes ?? undefined,
    });
    return w !== null && windowsOverlap(cand, w);
  });
}
