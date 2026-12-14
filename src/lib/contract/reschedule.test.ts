import { describe, expect, it } from "vitest";
import { canRequestReschedule, MAX_RESCHEDULES, parseRescheduleRequest } from "./reschedule";

const base = { fund_status: "HELD", service_stage: 1, reschedule_count: 0, reschedule_request: null };

describe("批12 行前改期门禁", () => {
  it("HELD + 开工前 + 次数未满 → 放行", () => {
    expect(canRequestReschedule(base)).toEqual({ ok: true });
    expect(canRequestReschedule({ ...base, service_stage: 0, reschedule_count: 1 })).toEqual({ ok: true });
  });
  it("未托管 → 拒", () => {
    const r = canRequestReschedule({ ...base, fund_status: "PENDING_HELD" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RESCHEDULE_NOT_HELD");
  });
  it("已出发/开工（stage≥2）→ 拒", () => {
    const r = canRequestReschedule({ ...base, service_stage: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RESCHEDULE_ALREADY_STARTED");
  });
  it("改期满 2 次 → 拒（上限锁）", () => {
    expect(MAX_RESCHEDULES).toBe(2);
    const r = canRequestReschedule({ ...base, reschedule_count: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RESCHEDULE_LIMIT");
  });
  it("已有待处理申请 → 拒重复发起", () => {
    const r = canRequestReschedule({
      ...base,
      reschedule_request: { requestedBy: "u1", newStartsAt: "2026-09-02T10:00:00Z", reason: "x", requestedAt: "2026-09-01T00:00:00Z", status: "pending" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("RESCHEDULE_PENDING");
    // 已响应的旧申请不阻断新申请（次数门另行把关）
    expect(canRequestReschedule({
      ...base, reschedule_count: 1,
      reschedule_request: { requestedBy: "u1", newStartsAt: "2026-09-02T10:00:00Z", reason: "x", requestedAt: "2026-09-01T00:00:00Z", status: "agreed" },
    })).toEqual({ ok: true });
  });
  it("parseRescheduleRequest 形状校验", () => {
    expect(parseRescheduleRequest(null)).toBeNull();
    expect(parseRescheduleRequest({ requestedBy: "u" })).toBeNull();
    expect(parseRescheduleRequest({ requestedBy: "u", newStartsAt: "2026-09-02T10:00:00Z", status: "weird" })?.status).toBe("pending");
  });
});
