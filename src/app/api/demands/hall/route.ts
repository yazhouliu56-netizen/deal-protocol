import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { extractDomainFocus } from "@/lib/demand/domain-focus";

/**
 * 8A 服务方大厅数据面：GET /api/demands/hall
 * 根因：protocols 表 RLS 只放行 demander/provider 本人（001/007 迁移），
 * 大厅任一登录用户直查协议行恒空 → 地点/侧重点永远「见详情」。
 * 本接口以服务端权限聚合 OPEN/BOOKED 单 + 协议 category_fields 的
 * area 与 domainFocus 摘要后回传（只出人话摘要，不出原始字段袋）。
 * 测试脏单（标题含调试/E2E/冒烟）在服务端过滤，不进大厅。
 */
export interface HallDemandOut {
  id: string;
  title: string;
  description: string | null;
  status: string;
  price: number | null;
  budget: number | null;
  demander_id: string | null;
  protocol_id: string | null;
  timeslot_start: string | null;
  created_at: string;
  area: string | null;
  focus: ReturnType<typeof extractDomainFocus>;
  allowProviderQuote: boolean;
}

function areaOf(categoryFields: unknown): string | null {
  if (!categoryFields || typeof categoryFields !== "object") return null;
  const bp = ((categoryFields as Record<string, unknown>).bizParams ?? {}) as Record<string, unknown>;
  return typeof bp.area === "string" && bp.area.trim() ? bp.area.trim() : null;
}

export const GET = withAuth(async () => {
  const svc = getServiceClient();
  const { data: rows, error } = await svc
    .from("demands")
    .select("id, title, description, status, price, budget, demander_id, protocol_id, timeslot_start, created_at")
    .in("status", ["OPEN", "BOOKED"])
    .not("title", "ilike", "%调试%")
    .not("title", "ilike", "%E2E%")
    .not("title", "ilike", "%冒烟%")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    return NextResponse.json({ error: "大厅加载失败，请稍后再试" }, { status: 500 });
  }
  const demands = (rows ?? []) as Array<Record<string, unknown>>;
  const pids = [...new Set(demands.map((d) => d.protocol_id).filter(Boolean))] as string[];
  const focusById: Record<string, ReturnType<typeof extractDomainFocus>> = {};
  const areaById: Record<string, string | null> = {};
  const quoteById: Record<string, boolean> = {};
  if (pids.length > 0) {
    const { data: protos } = await svc.from("protocols").select("id, category_fields").in("id", pids);
    for (const p of (protos ?? []) as Array<{ id: string; category_fields: unknown }>) {
      focusById[p.id] = extractDomainFocus(p.category_fields);
      areaById[p.id] = areaOf(p.category_fields);
      const bp = ((p.category_fields as Record<string, unknown> | null)?.bizParams ?? {}) as Record<string, unknown>;
      quoteById[p.id] = bp.allowProviderQuote === true;
    }
  }
  const out: HallDemandOut[] = demands.map((d) => ({
    id: String(d.id),
    title: String(d.title ?? ""),
    description: (d.description as string | null) ?? null,
    status: String(d.status ?? ""),
    price: (d.price as number | null) ?? null,
    budget: (d.budget as number | null) ?? null,
    demander_id: (d.demander_id as string | null) ?? null,
    protocol_id: (d.protocol_id as string | null) ?? null,
    timeslot_start: (d.timeslot_start as string | null) ?? null,
    created_at: String(d.created_at ?? ""),
    area: d.protocol_id ? (areaById[String(d.protocol_id)] ?? null) : null,
    focus: d.protocol_id ? (focusById[String(d.protocol_id)] ?? null) : null,
    allowProviderQuote: d.protocol_id ? (quoteById[String(d.protocol_id)] ?? false) : false,
  }));
  return NextResponse.json({ demands: out });
});
