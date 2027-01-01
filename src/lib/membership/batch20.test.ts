import { describe, expect, it } from "vitest";
import { applyCommissionFloor } from "@/base/pricing/commission";
import {
  applyFeeWaiverPct,
  computeCommissionDiscount,
  feeWaiverSourceRef,
  HOUSEHOLD_WARRANTY_BONUS_DAYS,
  isNearStartForWaiver,
  monthEndIso,
  monthlyFeeWaiverPct,
  rescheduleCardSourceRef,
  voucherExpiresAtIso,
} from "./core";

describe("批20 护航会员比例券与豁免卡纯口径", () => {
  it("免服务费券档位：开通当月 100%，其后每月 50%", () => {
    const started = Date.parse("2026-12-10T00:00:00.000Z");
    expect(monthlyFeeWaiverPct(started, Date.parse("2026-12-27T00:00:00.000Z"))).toBe(100);
    expect(monthlyFeeWaiverPct(started, Date.parse("2027-01-05T00:00:00.000Z"))).toBe(50);
    expect(monthlyFeeWaiverPct(started, Date.parse("2027-06-01T00:00:00.000Z"))).toBe(50);
  });

  it("当月券月底过期不累加；幂等来源键同月同键、异月异键", () => {
    expect(monthEndIso(Date.parse("2026-12-15T12:00:00.000Z"))).toBe("2027-01-01T00:00:00.000Z");
    const a = feeWaiverSourceRef("u1", Date.parse("2026-12-01T00:00:00.000Z"));
    const b = feeWaiverSourceRef("u1", Date.parse("2026-12-31T00:00:00.000Z"));
    const c = feeWaiverSourceRef("u1", Date.parse("2027-01-01T00:00:00.000Z"));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(rescheduleCardSourceRef("u1", 100, 0)).not.toBe(rescheduleCardSourceRef("u1", 100, 1));
  });

  it("比例抵扣只冲佣金：50% 减半、100% 清零、null 不抵、不超佣金", () => {
    expect(applyFeeWaiverPct(10000, 50)).toEqual({ discountCents: 5000, payableCents: 5000 });
    expect(applyFeeWaiverPct(10000, 100)).toEqual({ discountCents: 10000, payableCents: 0 });
    expect(applyFeeWaiverPct(10000, null)).toEqual({ discountCents: 0, payableCents: 10000 });
    expect(applyFeeWaiverPct(10000, 150)).toEqual({ discountCents: 10000, payableCents: 0 });
  });

  it("会员减免叠加保底钳制：2.5% 减免不得击穿 8% 保底线（微调1）", () => {
    // 计佣基数 ¥1000、佣金 ¥81：2.5% 减免 ¥2.03 → 实收 ¥78.97 击穿 8% 保底 ¥80 → 只准减 ¥1.00。
    const raw = computeCommissionDiscount(81, 0);
    expect(raw).toBe(2.03);
    const floored = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 81, discountYuan: raw });
    expect(floored.appliedDiscountYuan).toBe(1);
    expect(floored.payableCommissionYuan).toBe(80);
    expect(floored.floored).toBe(true);
    // 高敏 R3 保底 10%：佣金 ¥110 减 ¥2.00 达 ¥108 > ¥100 不钳。
    const r3 = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 110, discountYuan: 2, isHighRisk: true });
    expect(r3.floored).toBe(false);
    expect(r3.payableCommissionYuan).toBe(108);
  });

  it("豁免卡有效期 365 天；质保加成 +30；临近时段 24h 窗口", () => {
    const now = Date.parse("2026-12-27T00:00:00.000Z");
    expect(Date.parse(voucherExpiresAtIso("reschedule_waiver", now)) - now).toBe(365 * 86400_000);
    expect(HOUSEHOLD_WARRANTY_BONUS_DAYS).toBe(30);
    expect(isNearStartForWaiver(now + 2 * 3600_000, now)).toBe(true);
    expect(isNearStartForWaiver(now + 48 * 3600_000, now)).toBe(false);
  });
});
