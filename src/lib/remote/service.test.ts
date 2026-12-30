import { describe, expect, it } from "vitest";
import {
  RemoteError,
  applyAcceptedGoodwillAtSettlement,
  getEvidenceAccess,
  offerGoodwill,
  pauseOrResumeContract,
  respondGoodwill,
} from "./service";

type Row = Record<string, unknown>;

function baseStores(): Record<string, Row[]> {
  return {
    contracts: [{
      id: "ct1", customer_id: "cust1", provider_id: "prov1", account_group_id: null,
      amount: 200, fund_status: "HELD", terms: JSON.stringify({ title: "测试单", amountYuan: 200 }),
      paused_at: null, auto_complete_at: null, created_at: "2026-01-01T00:00:00Z",
    }],
    contract_pause_events: [],
    provider_goodwill_compensations: [],
    provider_wallets: [
      { provider_id: "prov1", balance: 100 },
      { provider_id: "cust1", balance: 10 },
    ],
    wallet_logs: [],
  };
}

function makeSvc(stores: Record<string, Row[]>, opts?: { rpcMissing?: boolean }) {
  let seq = 0;
  const builder = (table: string) => {
    const rows = (stores[table] ??= []);
    const eqs: Array<[string, unknown]> = [];
    let mode = "select";
    let payload: Row | null = null;
    let patch: Row | null = null;
    let inserted: Row | null = null;
    const filtered = () => rows.filter((r) => eqs.every(([c, v]) => r[c] === v));
    const doInsert = () => {
      if (!inserted && payload) {
        inserted = { id: `id-${++seq}`, ...payload };
        rows.push(inserted);
      }
      return inserted;
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
      order: () => b,
      limit: () => b,
      is: () => b,
      insert: (row: Row) => { mode = "insert"; payload = row; return b; },
      update: (p: Row) => { mode = "update"; patch = p; return b; },
      maybeSingle: async () => {
        if (mode === "insert") return { data: doInsert(), error: null };
        return { data: filtered()[0] ?? null, error: null };
      },
      single: async () => {
        if (mode === "insert") return { data: doInsert(), error: null };
        return { data: filtered()[0] ?? null, error: null };
      },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (mode === "insert") {
          const row = doInsert();
          return Promise.resolve({ data: row ? [row] : [], error: null }).then(res, rej);
        }
        if (mode === "update") {
          const matched = filtered();
          for (const r of matched) Object.assign(r, patch ?? {});
          return Promise.resolve({ data: matched, error: null }).then(res, rej);
        }
        return Promise.resolve({ data: filtered(), error: null }).then(res, rej);
      },
    };
    return b;
  };

  const svc: Record<string, unknown> = { from: (table: string) => builder(table) };
  if (!opts?.rpcMissing) {
    svc.rpc = async (fn: string, args: Record<string, unknown>) => {
      const nowIso = new Date().toISOString();
      if (fn === "pause_contract_once") {
        const c = stores.contracts.find((r) => r.id === args.p_contract_id);
        if (!c) return { data: { ok: false, reason: "contract_not_found" }, error: null };
        if (c.fund_status !== "HELD") return { data: { ok: false, reason: "not_held" }, error: null };
        if (c.paused_at) return { data: { ok: false, reason: "already_paused", paused_at: c.paused_at }, error: null };
        const ev = {
          id: `ev-${++seq}`, contract_id: c.id, initiated_by: args.p_user_id,
          reason: args.p_reason, photo_url: args.p_photo_url ?? null,
          status: "paused", paused_at: nowIso,
          resume_requested_by: null, resume_requested_at: null, resumed_by: null, pause_minutes: 0,
        };
        stores.contract_pause_events.push(ev);
        c.paused_at = nowIso;
        return { data: { ok: true, reason: "ok", state: "paused", event_id: ev.id, paused_at: nowIso }, error: null };
      }
      if (fn === "resume_contract_once") {
        const c = stores.contracts.find((r) => r.id === args.p_contract_id);
        if (!c) return { data: { ok: false, reason: "contract_not_found" }, error: null };
        if (c.fund_status !== "HELD") return { data: { ok: false, reason: "not_held" }, error: null };
        if (!c.paused_at) return { data: { ok: false, reason: "not_paused" }, error: null };
        const ev = [...stores.contract_pause_events].filter((r) => r.contract_id === c.id && r.status === "paused").pop();
        if (!ev) return { data: { ok: false, reason: "no_active_event" }, error: null };
        const isAdmin = args.p_is_admin === true;
        if (!isAdmin) {
          if (args.p_user_id !== c.customer_id && args.p_user_id !== c.provider_id) {
            return { data: { ok: false, reason: "forbidden" }, error: null };
          }
          if (args.p_user_id === ev.initiated_by) {
            ev.resume_requested_by = args.p_user_id;
            ev.resume_requested_at = nowIso;
            return { data: { ok: true, reason: "awaiting_confirm", state: "awaiting_confirm", pause_minutes: 0, resumed_at: null }, error: null };
          }
        }
        ev.status = "resumed";
        ev.resumed_at = nowIso;
        ev.resumed_by = args.p_user_id;
        c.paused_at = null;
        return { data: { ok: true, reason: "ok", state: "resumed", pause_minutes: 0, resumed_at: nowIso }, error: null };
      }
      if (fn === "goodwill_transfer_once") {
        const g = stores.provider_goodwill_compensations.find((r) => r.id === args.p_goodwill_id);
        if (!g) return { data: { transferred: false, reason: "not_found", status: null, amount_cents: 0 }, error: null };
        const cents = Math.round(Number(g.amount_yuan ?? 0) * 100);
        if (args.p_cents != null && Number(args.p_cents) !== cents) {
          return { data: { transferred: false, reason: "amount_mismatch", status: g.status, amount_cents: cents }, error: null };
        }
        if (g.transferred_at) return { data: { transferred: true, reason: "already_transferred", status: g.status, amount_cents: cents }, error: null };
        if (args.p_mode === "accept") {
          if (g.status === "accepted") return { data: { transferred: false, reason: "already_accepted_untransferred", status: "accepted", amount_cents: cents }, error: null };
          if (g.status !== "pending") return { data: { transferred: false, reason: "unexpected_status", status: g.status, amount_cents: cents }, error: null };
          const c = stores.contracts.find((r) => r.id === g.contract_id);
          if (!c || c.fund_status !== "HELD") return { data: { transferred: false, reason: "contract_not_held", status: g.status, amount_cents: cents }, error: null };
        } else if (args.p_mode === "settle") {
          if (g.status !== "accepted") return { data: { transferred: false, reason: "unexpected_status", status: g.status, amount_cents: cents }, error: null };
        } else {
          return { data: { transferred: false, reason: "invalid_mode", status: g.status, amount_cents: cents }, error: null };
        }
        const pw = stores.provider_wallets.find((r) => r.provider_id === g.provider_id);
        const cw = stores.provider_wallets.find((r) => r.provider_id === g.customer_id);
        if (!pw || !cw) throw new Error("wallet fixture missing");
        if (Math.round(Number(pw.balance ?? 0) * 100) < cents) {
          if (args.p_mode === "accept") { g.status = "accepted"; g.responded_at = nowIso; }
          return { data: { transferred: false, reason: "insufficient_balance", status: "accepted", amount_cents: cents }, error: null };
        }
        pw.balance = Math.round((Number(pw.balance) - cents / 100) * 100) / 100;
        cw.balance = Math.round((Number(cw.balance) + cents / 100) * 100) / 100;
        stores.wallet_logs.push(
          { id: `log-${++seq}`, provider_id: g.provider_id, amount: -cents / 100, type: "goodwill_compensation", order_id: g.contract_id, idempotency_key: `goodwill:${g.id}:out` },
          { id: `log-${++seq}`, provider_id: g.customer_id, amount: cents / 100, type: "goodwill_compensation", order_id: g.contract_id, idempotency_key: `goodwill:${g.id}:in` },
        );
        if (args.p_mode === "accept") { g.status = "accepted"; g.responded_at = nowIso; }
        g.transferred_at = nowIso;
        return { data: { transferred: true, reason: "ok", status: "accepted", amount_cents: cents }, error: null };
      }
      return { data: null, error: { code: "PGRST202", message: `${fn} not found` } };
    };
  }
  return { svc: svc as never, stores };
}

const balanceOf = (stores: Record<string, Row[]>, uid: string) =>
  Number(stores.provider_wallets.find((r) => r.provider_id === uid)?.balance ?? 0);

async function expectRemoteError(p: Promise<unknown>, code: string) {
  const e = await p.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(RemoteError);
  expect((e as RemoteError).code).toBe(code);
  return e as RemoteError;
}

describe("全站重整第3批 安灯双确认恢复", () => {
  it("发起人恢复只登记请求（仍暂停），对方确认才恢复", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const paused = await pauseOrResumeContract(svc, "ct1", "prov1", "pause", { reason: "现场异常" });
    expect(paused.paused).toBe(true);
    expect(stores.contracts[0].paused_at).toBeTruthy();

    const asked = await pauseOrResumeContract(svc, "ct1", "prov1", "resume");
    expect(asked).toMatchObject({ paused: true, awaitingConfirm: true });
    expect(stores.contracts[0].paused_at).toBeTruthy();
    expect(stores.contract_pause_events[0].resume_requested_by).toBe("prov1");

    const access = await getEvidenceAccess(svc, "ct1", "cust1");
    expect(access.paused).toBe(true);
    expect(access.pauseInitiatedByMe).toBe(false);
    expect(access.resumeRequested).toBe(true);

    const done = await pauseOrResumeContract(svc, "ct1", "cust1", "resume");
    expect(done.paused).toBe(false);
    expect(stores.contracts[0].paused_at).toBeNull();
    expect(stores.contract_pause_events[0].status).toBe("resumed");
    expect(stores.contract_pause_events[0].resumed_by).toBe("cust1");
  });

  it("管理员可强恢复（非当事方 + isAdmin）", async () => {
    const { svc, stores } = makeSvc(baseStores());
    await pauseOrResumeContract(svc, "ct1", "cust1", "pause", { reason: "异常" });
    const done = await pauseOrResumeContract(svc, "ct1", "admin-1", "resume", { isAdmin: true });
    expect(done.paused).toBe(false);
    expect(stores.contract_pause_events[0].resumed_by).toBe("admin-1");
  });

  it("RPC 缺席 fail-closed：暂停不落戳、不留事件", async () => {
    const { svc, stores } = makeSvc(baseStores(), { rpcMissing: true });
    await expectRemoteError(pauseOrResumeContract(svc, "ct1", "prov1", "pause", { reason: "异常" }), "REMOTE_RPC_MISSING");
    expect(stores.contracts[0].paused_at).toBeNull();
    expect(stores.contract_pause_events).toHaveLength(0);
  });
});

describe("全站重整第3批 小额自赔单事务", () => {
  it("余额足额：接受即双边到账（买家余额真增）且重放不重转", async () => {
    const { svc, stores } = makeSvc(baseStores());
    await offerGoodwill(svc, "ct1", "prov1", 20, "抱歉延误");
    const res = await respondGoodwill(svc, "ct1", "cust1", true);
    expect(res).toMatchObject({ status: "accepted", transferred: true, creditWaived: true });
    expect(balanceOf(stores, "cust1")).toBe(30);
    expect(balanceOf(stores, "prov1")).toBe(80);
    expect(stores.wallet_logs).toHaveLength(2);
    await expectRemoteError(respondGoodwill(svc, "ct1", "cust1", true), "NO_PENDING");
    expect(balanceOf(stores, "cust1")).toBe(30);
  });

  it("余额不足：只落 accepted 待结算补转（不负扣、不假到账），补足后结算补转", async () => {
    const stores = baseStores();
    stores.provider_wallets[0].balance = 5;
    const { svc } = makeSvc(stores);
    await offerGoodwill(svc, "ct1", "prov1", 20, "抱歉");
    const res = await respondGoodwill(svc, "ct1", "cust1", true);
    expect(res).toMatchObject({ status: "accepted", transferred: false });
    expect(balanceOf(stores, "prov1")).toBe(5);
    expect(balanceOf(stores, "cust1")).toBe(10);
    expect(stores.wallet_logs).toHaveLength(0);
    expect(stores.provider_goodwill_compensations[0].status).toBe("accepted");
    expect(stores.provider_goodwill_compensations[0].transferred_at).toBeUndefined();

    const applied0 = await applyAcceptedGoodwillAtSettlement(svc, "ct1");
    expect(applied0).toBe(0);
    expect(balanceOf(stores, "prov1")).toBe(5);

    stores.provider_wallets[0].balance = 100;
    const applied = await applyAcceptedGoodwillAtSettlement(svc, "ct1");
    expect(applied).toBe(2000);
    expect(balanceOf(stores, "prov1")).toBe(80);
    expect(balanceOf(stores, "cust1")).toBe(30);
  });

  it("SETTLED 后发起/接受均拒绝（HELD-only），状态零漂移", async () => {
    const { svc, stores } = makeSvc(baseStores());
    await offerGoodwill(svc, "ct1", "prov1", 20, "抱歉");
    stores.contracts[0].fund_status = "SETTLED";
    await expectRemoteError(respondGoodwill(svc, "ct1", "cust1", true), "INVALID_STATE");
    await expectRemoteError(offerGoodwill(svc, "ct1", "prov1", 20, "抱歉"), "INVALID_STATE");
    expect(stores.provider_goodwill_compensations[0].status).toBe("pending");
    expect(balanceOf(stores, "cust1")).toBe(10);
  });

  it("婉拒走 CAS：并发二拒第二方 NO_PENDING", async () => {
    const { svc, stores } = makeSvc(baseStores());
    await offerGoodwill(svc, "ct1", "prov1", 20, "抱歉");
    const res = await respondGoodwill(svc, "ct1", "cust1", false);
    expect(res.status).toBe("rejected");
    await expectRemoteError(respondGoodwill(svc, "ct1", "cust1", false), "NO_PENDING");
    expect(stores.provider_goodwill_compensations[0].status).toBe("rejected");
  });
});
