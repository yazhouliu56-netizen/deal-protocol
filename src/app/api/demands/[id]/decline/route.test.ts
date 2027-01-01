// @vitest-environment node
/** 第1B刀拒单路由考卷：401 / Wave1 成功推进 / 幂等重放 / 非候选透传 / 异常 500。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const recordMock = vi.fn();
const advanceMock = vi.fn();
const dispatchMock = vi.fn(async () => undefined);
const loadFamiliarMock = vi.fn(async () => ({ fixed: new Set<string>(), favorites: new Set<string>() }));
vi.mock("@/lib/dispatch/wave-dispatch", () => ({
  recordDispatchDecline: (...args: unknown[]) => recordMock(...args),
  maybeAdvanceWave2: (...args: unknown[]) => advanceMock(...args),
  dispatchMatchedWaves: (...args: unknown[]) => dispatchMock(...(args as [])),
  loadFamiliarProviderIds: (...args: unknown[]) => loadFamiliarMock(...(args as [])),
}));

const routeProtocolMock = vi.fn(async () => ({
  responseMode: "ranked",
  candidates: [
    { providerId: "prov-target", distanceM: 500, skills: ["家政保洁"] },
    { providerId: "other1", distanceM: 1000, skills: ["日常保洁"] },
    { providerId: "other2", distanceM: 1500, skills: [] },
  ],
}));
vi.mock("@/modules/m06-matching-routing/matcher", () => ({
  routeProtocol: (...args: unknown[]) => routeProtocolMock(...(args as [])),
}));

type Row = Record<string, unknown>;
const stores: Record<string, Row[]> = {
  demands: [], protocols: [], notifications: [], group_members: [], account_groups: [],
};

function makeSvc() {
  let seq = 0;
  const builder = (table: string) => {
    const rows = (stores[table] ??= []);
    const eqs: Array<[string, unknown]> = [];
    let mode = "select";
    let payload: Row | Row[] | null = null;
    const filtered = () => rows.filter((r) => eqs.every(([k, v]) => r[k] === v));
    const applyUpdate = () => {
      const matched = filtered();
      for (const r of matched) Object.assign(r, payload ?? {});
      return matched;
    };
    const applyInsert = () => {
      const list = Array.isArray(payload) ? payload : payload ? [payload] : [];
      const inserted = list.map((row) => {
        const full: Row = { id: `id-${++seq}`, ...row };
        rows.push(full);
        return full;
      });
      return inserted;
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
      in: () => b,
      order: () => b,
      limit: () => b,
      insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
      update: (p: Row) => { mode = "update"; payload = p; return b; },
      maybeSingle: async () => {
        if (mode === "update") { applyUpdate(); return { data: null, error: null }; }
        return { data: filtered()[0] ?? null, error: null };
      },
      single: async () => {
        if (mode === "insert") return { data: applyInsert()[0] ?? null, error: null };
        return { data: filtered()[0] ?? null, error: null };
      },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (mode === "insert") return Promise.resolve({ data: applyInsert(), error: null }).then(res, rej);
        if (mode === "update") return Promise.resolve({ data: applyUpdate(), error: null }).then(res, rej);
        return Promise.resolve({ data: filtered(), error: null }).then(res, rej);
      },
    };
    return b;
  };
  return { from: (t: string) => builder(t) } as never;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => makeSvc(),
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => unknown) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));

const { POST } = await import("./route");
const handler = POST as unknown as (
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;

function call(userId: string | null, demandId = "dem-1") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (userId) headers["x-test-user"] = userId;
  return handler(
    new Request(`http://localhost/api/demands/${demandId}/decline`, { method: "POST", headers }),
    { params: Promise.resolve({ id: demandId }) },
  );
}

beforeEach(() => {
  recordMock.mockReset();
  advanceMock.mockReset();
  dispatchMock.mockClear();
  loadFamiliarMock.mockClear();
  loadFamiliarMock.mockResolvedValue({ fixed: new Set<string>(), favorites: new Set<string>() });
  routeProtocolMock.mockClear();
  for (const k of Object.keys(stores)) stores[k] = [];
});

describe("POST /api/demands/[id]/decline（第1B刀）", () => {
  it("未登录 → 401 且不调用拒单逻辑", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
    expect(recordMock).not.toHaveBeenCalled();
  });

  it("Wave1 拒单成功 → 联动提前推 Wave2 并回 wave2Advanced", async () => {
    recordMock.mockResolvedValue({ recorded: true, reason: "ok" });
    advanceMock.mockResolvedValue(true);
    const res = await call("prov-b");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, recorded: true, wave2Advanced: true });
    expect(recordMock).toHaveBeenCalledWith(expect.anything(), "dem-1", "prov-b");
    expect(advanceMock).toHaveBeenCalledWith(expect.anything(), "dem-1");
  });

  it("重复拒单幂等（already_declined）→ ok 且不再推进", async () => {
    recordMock.mockResolvedValue({ recorded: true, reason: "already_declined" });
    const res = await call("prov-b");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, recorded: true, wave2Advanced: false });
    expect(advanceMock).not.toHaveBeenCalled();
  });

  it("非 Wave1 候选 → ok 但 recorded=false 并透传 reason", async () => {
    recordMock.mockResolvedValue({ recorded: false, reason: "not_wave1_candidate" });
    const res = await call("prov-b");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true, recorded: false, reason: "not_wave1_candidate", wave2Advanced: false,
    });
    expect(advanceMock).not.toHaveBeenCalled();
  });

  it("库异常 → 500 DECLINE_FAILED", async () => {
    recordMock.mockRejectedValue(new Error("db down"));
    const res = await call("prov-b");
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: "db down", code: "DECLINE_FAILED" });
  });
});

describe("第2-2A刀 定向单拒单秒释放", () => {
  function seedTargeted(createdAtIso: string) {
    stores.demands = [{
      id: "dem1", status: "OPEN", demander_id: "buyer1", customer_id: "buyer1",
      account_group_id: "fam1", target_provider_id: "prov-target", created_at: createdAtIso, protocol_id: "proto1",
    }];
    stores.protocols = [{
      id: "proto1",
      core_fields: { title: "日常保洁单" },
      category_fields: { category: "家政保洁", latitude: 39.99, longitude: 116.47, bizParams: { targetProviderId: "prov-target", quoteMode: "A" } },
    }];
    stores.group_members = [
      { group_id: "fam1", user_id: "buyer1", member_role: "elder_member" },
      { group_id: "fam1", user_id: "payer1", member_role: "payer_admin" },
      { group_id: "fam1", user_id: "owner1", member_role: "payer_admin" },
    ];
    stores.account_groups = [{ id: "fam1", owner_user_id: "owner1" }];
  }

  it("保护期内目标方拒单：清空定向+转公开波次（排除拒单方）+通知买家与代付家属", async () => {
    seedTargeted(new Date().toISOString());
    recordMock.mockResolvedValue({ recorded: false, reason: "no_wave_row" });
    loadFamiliarMock.mockResolvedValue({ fixed: new Set<string>(), favorites: new Set(["other1"]) });
    const res = await call("prov-target", "dem1");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, recorded: true, targetReleased: true });
    expect(stores.demands[0].target_provider_id).toBeNull();
    const cf = stores.protocols[0].category_fields as { bizParams?: Record<string, unknown> };
    expect(cf.bizParams?.targetProviderId).toBeUndefined();
    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const dispatchInput = (dispatchMock.mock.calls[0] as unknown[])[1] as { infos: Array<{ providerId: string }> };
    expect(dispatchInput.infos.map((i) => i.providerId)).toEqual(["other1", "other2"]);
    const releaseNotifs = stores.notifications.filter((n) => String(n.content ?? "").includes("转推公开大厅"));
    expect(releaseNotifs.map((n) => n.user_id).sort()).toEqual(["buyer1", "owner1", "payer1"]);
    expect(releaseNotifs[0].content).toContain("优先通知备选熟人");
  });

  it("过期定向（超 4h）：不走释放分支，定向列不动", async () => {
    seedTargeted(new Date(Date.now() - 5 * 3600_000).toISOString());
    recordMock.mockResolvedValue({ recorded: true, reason: "ok" });
    advanceMock.mockResolvedValue(false);
    const res = await call("prov-target", "dem1");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, recorded: true, wave2Advanced: false });
    expect(stores.demands[0].target_provider_id).toBe("prov-target");
    expect(dispatchMock).not.toHaveBeenCalled();
  });
});
