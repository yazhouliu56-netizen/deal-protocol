import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      fn(req, { id: "provider-1" }, ctx ?? { params: Promise.resolve({ id: "d-1" }) }),
}));

const updatePayloads: Array<Record<string, unknown>> = [];
const notificationInserts: Array<Record<string, unknown>> = [];
let demand: Record<string, unknown> | null = null;
let protoBiz: Record<string, unknown> = {};
let protoFields: Record<string, unknown> = {};
let groupMembers: Array<{ user_id: string; member_role: string }> = [];
const groupOwnerId = "owner1";
let contractGroupId: string | null = "fam1";

function chain(rows: unknown[], single: unknown, table = "") {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single ?? rows[0] ?? null, error: null }),
    single: async () => ({ data: single ?? rows[0] ?? null, error: null }),
    update: (row: Record<string, unknown>) => {
      updatePayloads.push(row);
      return c;
    },
    insert: (row: unknown) => {
      if (table === "notifications") {
        for (const r of (Array.isArray(row) ? row : [row]) as Array<Record<string, unknown>>) notificationInserts.push(r);
      }
      return Promise.resolve({ error: null });
    },
    then: (res: (v: unknown) => void) => res({ data: rows, error: null }),
  };
  return c;
}

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({
    from: (table: string) => {
      if (table === "demands") return chain([{ id: "d-1" }], demand);
      if (table === "contracts") return chain([{ id: "c1", fund_status: "HELD" }], { id: "c1", fund_status: "HELD", customer_id: "cust1", account_group_id: contractGroupId, terms: "{}" });
      throw new Error(`unexpected route table ${table}`);
    },
  }),
}));

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "protocols") return chain([], { category_fields: { bizParams: protoBiz, ...protoFields } }, table);
      if (table === "demands") return chain([{ id: "d-1" }], demand, table);
      if (table === "contract_messages") return chain([], null, table);
      if (table === "group_members") return chain(groupMembers, null, table);
      if (table === "account_groups") return chain([], { owner_user_id: groupOwnerId }, table);
      if (table === "notifications") return chain([], null, table);
      throw new Error(`unexpected svc table ${table}`);
    },
  }),
}));

const { PATCH } = await import("./route");

function patchReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/demands/d-1/status", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  updatePayloads.length = 0;
  notificationInserts.length = 0;
  protoBiz = {};
  protoFields = {};
  contractGroupId = "fam1";
  groupMembers = [
    { user_id: "cust1", member_role: "elder_member" },
    { user_id: "payer1", member_role: "payer_admin" },
    { user_id: "owner1", member_role: "payer_admin" },
  ];
  demand = {
    id: "d-1", status: "ARRIVED", title: "日常保洁", matched_provider_id: "provider-1",
    latitude: 30.5728, longitude: 104.0668,
    arrival_code: "1234", arrival_confirmed_at: null, arrival_distance_m: 900,
    protocol_id: "p-1", demander_id: "cust1", customer_id: "cust1", account_group_id: "fam1",
  };
});

describe("履约推进防假到场（模块5）", () => {
  it("未确认/无码/远距定位 → STARTED 被 409 拦下", async () => {
    const res = await PATCH(patchReq({ nextStatus: "STARTED" }));
    const j = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(j.error).toBe("ARRIVAL_NOT_VERIFIED");
  });

  it("核销码正确 → STARTED 放行", async () => {
    const res = await PATCH(patchReq({ nextStatus: "STARTED", arrivalCode: "1234" }));
    expect(res.status).toBe(200);
    expect(updatePayloads.some((u) => u.status === "STARTED")).toBe(true);
  });

  it("需求方已确认到达 → STARTED 放行", async () => {
    demand = { ...(demand as object), arrival_confirmed_at: "2026-12-13T10:00:00Z" };
    const res = await PATCH(patchReq({ nextStatus: "STARTED" }));
    expect(res.status).toBe(200);
  });

  it("纯线上单：禁走出发步骤，直达 STARTED", async () => {
    protoBiz = { onlineOnly: true };
    demand = { ...(demand as object), status: "ASSIGNED", arrival_confirmed_at: null };
    const bad = await PATCH(patchReq({ nextStatus: "DEPARTED" }));
    expect(bad.status).toBe(400);
    const ok = await PATCH(patchReq({ nextStatus: "STARTED" }));
    expect(ok.status).toBe(200);
  });

  it("第5刀陪诊单：ARRIVED 未勾初态互认 → 409 中文提示拦截（不落库推进）", async () => {
    demand = { ...(demand as object), status: "DEPARTED", title: "陪诊陪护半天", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728, longitude: 104.0668 }));
    const j = (await res.json()) as { error: string; message?: string };
    expect(res.status).toBe(409);
    expect(j.error).toBe("ELDERCARE_HEALTH_CONFIRM_REQUIRED");
    expect(j.message).toContain("初态互认");
    expect(updatePayloads.some((u) => u.status === "ARRIVED")).toBe(false);
  });

  it("第5刀陪诊单：ARRIVED 已勾选初态互认 → 放行", async () => {
    demand = { ...(demand as object), status: "DEPARTED", title: "陪诊陪护半天", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", eldercareHealthConfirmed: true }));
    expect(res.status).toBe(200);
    expect(updatePayloads.some((u) => u.status === "ARRIVED")).toBe(true);
  });

  it("第5刀协议类目信号同样触发门禁：标题普通但 category=看护陪诊 未勾选 → 409", async () => {
    protoFields = { category: "看护陪诊" };
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED" }));
    expect(res.status).toBe(409);
  });

  it("第5刀陪诊单 STARTED：仅核销码正确但未勾初态互认且无既有留痕 → 仍拦（防绕过）", async () => {
    demand = { ...(demand as object), title: "医院陪护就医" };
    const res = await PATCH(patchReq({ nextStatus: "STARTED", arrivalCode: "1234" }));
    const j = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(j.error).toBe("ELDERCARE_HEALTH_CONFIRM_REQUIRED");
    const ok = await PATCH(patchReq({ nextStatus: "STARTED", arrivalCode: "1234", eldercareHealthConfirmed: true }));
    expect(ok.status).toBe(200);
  });

  it("ARRIVED 附定位生成距离并落库核销码", async () => {
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728, longitude: 104.0668 }));
    expect(res.status).toBe(200);
    const upd = updatePayloads.find((u) => u.status === "ARRIVED");
    expect(upd?.arrival_distance_m).toBeLessThan(50);
    expect(String(upd?.arrival_code ?? "")).toMatch(/^\d{4}$/);
  });

  it("第2B刀：ARRIVED 同点 + accuracy=10 → geofence 判定 geoVerified=true 无警示", async () => {
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728, longitude: 104.0668, accuracy: 10 }));
    const j = (await res.json()) as { geoVerified?: boolean; geoWarning?: string };
    expect(res.status).toBe(200);
    expect(j.geoVerified).toBe(true);
    expect(j.geoWarning).toBeUndefined();
  });

  it("第2B刀：ARRIVED 约 300m 外（旧 500m 口径内）→ geoVerified=false + geoWarning 非阻断警示", async () => {
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    // 纬度 +0.0027° ≈ 300m（目标点 30.5728 处旧宽松口径会误判绿灯）
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728 + 0.0027, longitude: 104.0668, accuracy: 5 }));
    const j = (await res.json()) as { geoVerified?: boolean; geoWarning?: string; arrivalDistanceM?: number };
    expect(res.status).toBe(200);
    expect(j.geoVerified).toBe(false);
    expect(j.geoWarning).toContain("未在高精围栏");
    expect(j.arrivalDistanceM).toBeGreaterThan(50);
    const upd = updatePayloads.find((u) => u.status === "ARRIVED");
    expect(Number(upd?.arrival_distance_m)).toBeGreaterThan(50);
  });

  it("第2B刀：ARRIVED 约 40m + accuracy=30 漂移带越界 → watcher 判未达，落库有效距离>50 且警示", async () => {
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    // 纬度 +0.00036° ≈ 40m；40+30>50 触发漂移带拦截
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728 + 0.00036, longitude: 104.0668, accuracy: 30 }));
    const j = (await res.json()) as { geoVerified?: boolean; geoWarning?: string };
    expect(res.status).toBe(200);
    expect(j.geoVerified).toBe(false);
    expect(j.geoWarning).toContain("精度");
  });

  it("第2B刀：ARRIVED 无坐标回落兼容（200 落库核销码，geoVerified=false）", async () => {
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED" }));
    const j = (await res.json()) as { geoVerified?: boolean };
    expect(res.status).toBe(200);
    expect(j.geoVerified).toBe(false);
    const upd = updatePayloads.find((u) => u.status === "ARRIVED");
    expect(String(upd?.arrival_code ?? "")).toMatch(/^\d{4}$/);
  });

  it("第2B刀：STARTED 已落库有效距离 10m（围栏内）→ 无码无确认直达 200", async () => {
    demand = { ...(demand as object), arrival_distance_m: 10, arrival_code: "1234", arrival_confirmed_at: null };
    const res = await PATCH(patchReq({ nextStatus: "STARTED" }));
    expect(res.status).toBe(200);
  });

  it("第2-1A刀：DEPARTED 节点直推户主+payer_admin（去重排除操作者与买家本人）", async () => {
    demand = { ...(demand as object), status: "ASSIGNED" };
    const res = await PATCH(patchReq({ nextStatus: "DEPARTED" }));
    expect(res.status).toBe(200);
    const ids = notificationInserts.map((n) => n.user_id).sort();
    expect(ids).toEqual(["owner1", "payer1"]);
    expect(notificationInserts[0].link_url).toContain("/contracts/");
    expect(String(notificationInserts[0].content)).toContain("出发");
  });

  it("第2-1A刀：ARRIVED 陪诊单通知附健康初态大白话摘要", async () => {
    demand = { ...(demand as object), status: "DEPARTED", title: "陪诊陪护半天", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728, longitude: 104.0668, eldercareHealthConfirmed: true }));
    expect(res.status).toBe(200);
    expect(notificationInserts.length).toBeGreaterThan(0);
    expect(notificationInserts.some((n) => String(n.content).includes("意识清醒"))).toBe(true);
  });

  it("第2-1A刀：无家庭时不推通知且主流程不受影响", async () => {
    contractGroupId = null;
    demand = { ...(demand as object), status: "ASSIGNED", account_group_id: null };
    const res = await PATCH(patchReq({ nextStatus: "DEPARTED" }));
    expect(res.status).toBe(200);
    expect(notificationInserts).toHaveLength(0);
  });

  it("第2B刀：STARTED 已落库有效距离 300m → 409 ARRIVAL_NOT_VERIFIED（旧 500m 口径会放行）", async () => {
    demand = { ...(demand as object), arrival_distance_m: 300, arrival_code: "1234", arrival_confirmed_at: null };
    const res = await PATCH(patchReq({ nextStatus: "STARTED" }));
    const j = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(j.error).toBe("ARRIVAL_NOT_VERIFIED");
  });
});
