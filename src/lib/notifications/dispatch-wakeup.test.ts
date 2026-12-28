/**
 * 第 2 刀唤醒考卷（零网络注入）：在线只 Push、离线补短信、冷却防轰炸、未配通道降级、微信占位、单人失败隔离。
 */
import { describe, it, expect, vi } from "vitest";
import {
  createWakeupCooldown,
  dispatchDemandWakeup,
  dispatchRideCheckWakeup,
  isOfflineForSms,
  sendRideCheckSmsOnce,
  triggerDemandWakeup,
  wechatTemplateStubAdapter,
} from "./dispatch-wakeup";

type Row = Record<string, unknown>;
const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function makeSvc(seed: Record<string, Row[]>) {
  const stores: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) stores[k] = v.map((r) => ({ ...r }));
  return {
    from: (table: string) => {
      const filters: Array<{ col: string; val: unknown }> = [];
      let inVals: unknown[] | null = null;
      let inCol = "";
      const rows = () =>
        (stores[table] ?? []).filter(
          (r) =>
            filters.every((f) => r[f.col] === f.val) &&
            (inVals == null || inVals.includes(r[inCol])),
        );
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { filters.push({ col: c, val: v }); return b; },
        in: (c: string, v: unknown[]) => { inCol = c; inVals = v; return b; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve({ data: rows(), error: null }).then(res, rej),
      };
      return b;
    },
  } as never;
}

const PROFILES = {
  profiles: [
    { id: "online-1", phone: "13800000001", last_seen_at: iso(30_000) },
    { id: "offline-1", phone: "13800000002", last_seen_at: iso(10 * 60_000) },
    { id: "nophone-1", phone: null, last_seen_at: iso(10 * 60_000) },
  ],
};

function deps(over: Record<string, unknown> = {}) {
  const pushSender = vi.fn(async (_svc: unknown, ids: string[]) => ({ sent: ids.length, failed: 0 }));
  const smsSender = vi.fn(async () => true);
  return {
    pushSender, smsSender,
    now: () => NOW,
    cooldown: createWakeupCooldown(10 * 60_000),
    ...over,
  };
}

describe("isOfflineForSms", () => {
  it("3 分钟内在线、超时/缺席/坏值判离线", () => {
    expect(isOfflineForSms(iso(60_000), NOW)).toBe(false);
    expect(isOfflineForSms(iso(3 * 60_000 + 1), NOW)).toBe(true);
    expect(isOfflineForSms(null, NOW)).toBe(true);
    expect(isOfflineForSms("not-a-date", NOW)).toBe(true);
  });
});

describe("dispatchDemandWakeup", () => {
  it("在线服务方只 Push 不短信；离线补短信；无电话只 Push", async () => {
    const d = deps();
    const svc = makeSvc(PROFILES);
    const s = await dispatchDemandWakeup(svc, {
      demandId: "d-1", protocolId: "p-1", title: "厨房保洁", wave: 1,
      candidates: [{ providerId: "online-1" }, { providerId: "offline-1" }, { providerId: "nophone-1" }],
    }, d as never);
    expect(s.pushed).toBe(3);
    expect(s.smsSent).toBe(1);
    expect(d.smsSender).toHaveBeenCalledTimes(1);
    expect(String((d.smsSender as ReturnType<typeof vi.fn>).mock.calls[0][0])).toBe("13800000002");
    expect(s.wechatSkipped).toBe(3);
  });

  it("冷却防轰炸：同一单同人第二次整批跳过，Push 发送器只被调用一次", async () => {
    const d = deps();
    const svc = makeSvc(PROFILES);
    const input = { demandId: "d-1", protocolId: "p-1", title: "厨房保洁", wave: 1, candidates: [{ providerId: "offline-1" }] };
    const first = await dispatchDemandWakeup(svc, input, d as never);
    const second = await dispatchDemandWakeup(svc, input, d as never);
    expect(first.pushed).toBe(1);
    expect(second.pushed).toBe(0);
    expect(second.skippedCooldown).toBeGreaterThanOrEqual(1);
    expect(d.pushSender).toHaveBeenCalledTimes(1);
    expect(d.smsSender).toHaveBeenCalledTimes(1);
  });

  it("短信未配置（sender 回 false）优雅降级不抛；Push 失败隔离不影响短信", async () => {
    const d = deps({ smsSender: vi.fn(async () => false) });
    const s = await dispatchDemandWakeup(makeSvc(PROFILES), {
      demandId: "d-2", protocolId: "p-2", title: "搬家", wave: 1, candidates: [{ providerId: "offline-1" }],
    }, d as never);
    expect(s.smsSent).toBe(0);
    expect(s.pushed).toBe(1);

    const d2 = deps({ pushSender: vi.fn(async () => { throw new Error("push down"); }) });
    const s2 = await dispatchDemandWakeup(makeSvc(PROFILES), {
      demandId: "d-3", protocolId: "p-3", title: "搬家", wave: 1, candidates: [{ providerId: "offline-1" }],
    }, d2 as never);
    expect(s2.pushed).toBe(0);
    expect(s2.smsSent).toBe(1);
  });

  it("微信默认占位恒跳过留痕；triggerDemandWakeup 异常不冒泡", async () => {
    expect(await wechatTemplateStubAdapter.sendTemplate({ toUserId: "u-1", data: {} })).toEqual({
      sent: false, skipped: true, reason: "WECHAT_TEMPLATE_NOT_CONFIGURED",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      triggerDemandWakeup(makeSvc(PROFILES), {
        demandId: "d-4", protocolId: "p-4", title: "x", wave: 1, candidates: [{ providerId: "offline-1" }],
      }, {
        pushSender: async () => { throw new Error("boom"); },
        smsSender: async () => { throw new Error("boom"); },
        now: () => NOW, cooldown: createWakeupCooldown(60_000),
      } as never),
    ).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    warn.mockRestore();
  });
});

describe("RideCheck 唤醒", () => {
  it("探询节点 Push+短信当事人，2h 冷却内重复跳过", async () => {
    const d = deps({ cooldown: createWakeupCooldown(2 * 3600_000) });
    const svc = makeSvc(PROFILES);
    const input = { contractId: "c-9", level: "probe" as const, userIds: ["online-1", "offline-1"] };
    const first = await dispatchRideCheckWakeup(svc, input, d as never);
    expect(first.pushed).toBe(2);
    expect(first.smsSent).toBe(2);
    const second = await dispatchRideCheckWakeup(svc, input, d as never);
    expect(second.pushed).toBe(0);
    expect(second.smsSent).toBe(0);
    expect(second.skippedCooldown).toBeGreaterThanOrEqual(2);
  });

  it("sendRideCheckSmsOnce 同合同同号码冷却防逐小时轰炸", async () => {
    const smsSender = vi.fn(async () => true);
    const cooldown = createWakeupCooldown(2 * 3600_000);
    expect(await sendRideCheckSmsOnce("13800000009", "c-1", "t", { smsSender, now: () => NOW, cooldown })).toBe(true);
    expect(await sendRideCheckSmsOnce("13800000009", "c-1", "t", { smsSender, now: () => NOW + 3600_000, cooldown })).toBe(false);
    expect(await sendRideCheckSmsOnce("13800000009", "c-1", "t", { smsSender, now: () => NOW + 2 * 3600_000 + 1, cooldown })).toBe(true);
    expect(smsSender).toHaveBeenCalledTimes(2);
  });
});
