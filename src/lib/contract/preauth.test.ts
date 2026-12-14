import { describe, expect, it } from "vitest";
import { isPreauthEligible } from "./preauth";

describe("批12 预授权直签资格矩阵", () => {
  it("A1 + mock 通道 + 无报价 → 直通", () => {
    expect(isPreauthEligible({ quoteMode: "A1", channel: "mock", hasQuoteAmount: false })).toBe(true);
    expect(isPreauthEligible({ quoteMode: null, channel: "mock", hasQuoteAmount: false })).toBe(true);
  });
  it("A2 带报价（须买家先确认）→ 不直通", () => {
    expect(isPreauthEligible({ quoteMode: "A2", channel: "mock", hasQuoteAmount: true })).toBe(false);
  });
  it("B 比选 → 不直通", () => {
    expect(isPreauthEligible({ quoteMode: "B", channel: "mock", hasQuoteAmount: false })).toBe(false);
  });
  it("真实通道未回调 → 不假直通", () => {
    expect(isPreauthEligible({ quoteMode: "A1", channel: "stripe", hasQuoteAmount: false })).toBe(false);
    expect(isPreauthEligible({ quoteMode: "A1", channel: "wechat", hasQuoteAmount: false })).toBe(false);
  });
});
