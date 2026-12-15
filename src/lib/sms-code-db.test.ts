import { describe, expect, it } from "vitest";
import { checkSmsCodeDb, setSmsCodeDb, SMS_MAX_ATTEMPTS } from "./sms-code-store";

type Row = { phone: string; code: string; expires_at: string; attempts: number };

function fakeSmsSvc(store = new Map<string, Row>()) {
  const svc = {
    from: () => ({
      select: () => ({
        eq: (_col: string, v: string) => ({
          maybeSingle: async () => ({ data: store.get(v) ?? null, error: null }),
        }),
      }),
      upsert: async (row: Row) => {
        store.set(row.phone, { ...row });
        return { error: null };
      },
      update: (row: Partial<Row>) => ({
        eq: async (_col: string, v: string) => {
          const cur = store.get(v);
          if (cur) store.set(v, { ...cur, ...row });
          return { error: null };
        },
      }),
      delete: () => ({
        eq: async (_col: string, v: string) => {
          store.delete(v);
          return { error: null };
        },
      }),
    }),
  };
  return { svc: svc as never, store };
}

describe("批13 DB 短信验证码", () => {
  it("落库→验码一次命中即删；错答计数满阈值锁定作废", async () => {
    const { svc, store } = fakeSmsSvc();
    expect(await setSmsCodeDb("13800000001", "654321", svc)).toBe(true);
    expect(store.get("13800000001")?.code).toBe("654321");
    expect(await checkSmsCodeDb("13800000001", "000000", svc)).toBe("wrong");
    expect(await checkSmsCodeDb("13800000001", "654321", svc)).toBe("ok");
    expect(store.has("13800000001")).toBe(false);
    expect(await checkSmsCodeDb("13800000001", "654321", svc)).toBe("expired");

    expect(await setSmsCodeDb("13800000002", "111111", svc)).toBe(true);
    for (let i = 0; i < SMS_MAX_ATTEMPTS - 1; i++) {
      expect(await checkSmsCodeDb("13800000002", "222222", svc)).toBe("wrong");
    }
    expect(await checkSmsCodeDb("13800000002", "222222", svc)).toBe("locked");
    expect(store.has("13800000002")).toBe(false);
    expect(await checkSmsCodeDb("13800000002", "111111", svc)).toBe("expired");
  });

  it("过期码回 expired 并清理行", async () => {
    const { svc, store } = fakeSmsSvc();
    store.set("13800000003", {
      phone: "13800000003",
      code: "999999",
      expires_at: new Date(Date.now() - 1000).toISOString(),
      attempts: 0,
    });
    expect(await checkSmsCodeDb("13800000003", "999999", svc)).toBe("expired");
    expect(store.has("13800000003")).toBe(false);
  });
});
