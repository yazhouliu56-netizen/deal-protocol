import { describe, it, expect } from "vitest";
import { computePaymentDeadlineIso } from "./payment-deadline";

const NOW = Date.parse("2026-12-13T10:00:00+08:00");
const H = 3600_000;
const M = 60_000;

describe("自适应付款截止（模块3）", () => {
  it("无约定开始时间 → 配置默认 24 小时", () => {
    const iso = computePaymentDeadlineIso({ nowMs: NOW, startsAtMs: null, configHours: null });
    expect(Date.parse(iso) - NOW).toBe(24 * H);
  });

  it("急单 1 小时后出发 → 收紧为 30 分钟（开始前 30 分钟）", () => {
    const iso = computePaymentDeadlineIso({ nowMs: NOW, startsAtMs: NOW + 1 * H, configHours: 24 });
    expect(Date.parse(iso) - NOW).toBe(30 * M);
  });

  it("远期开始 → 不超过配置上限", () => {
    const iso = computePaymentDeadlineIso({ nowMs: NOW, startsAtMs: NOW + 72 * H, configHours: 24 });
    expect(Date.parse(iso) - NOW).toBe(24 * H);
  });

  it("开始时间已近在眼前 → 地板 15 分钟不断崖", () => {
    const iso = computePaymentDeadlineIso({ nowMs: NOW, startsAtMs: NOW + 10 * M, configHours: 24 });
    expect(Date.parse(iso) - NOW).toBe(15 * M);
  });

  it("配置小时生效且自适应不放大", () => {
    const iso = computePaymentDeadlineIso({ nowMs: NOW, startsAtMs: NOW + 100 * H, configHours: 6 });
    expect(Date.parse(iso) - NOW).toBe(6 * H);
  });
});
