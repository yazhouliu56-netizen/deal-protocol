import { test } from "node:test";
import assert from "node:assert/strict";
import { hasVerifiedCertification, isHighRiskCertBlocked } from "./cert-gate.ts";

test("5批 持证门：仅 ADMIN_APPROVED 标记 / verified 对象计为已审", () => {
  assert.equal(hasVerifiedCertification(["ADMIN_APPROVED:2026-12-20"]), true);
  assert.equal(hasVerifiedCertification([{ verified: true }]), true);
  assert.equal(hasVerifiedCertification([{ marker: "ADMIN_APPROVED:2026-01-01" }]), true);
  // 任意文本/待审图/登记对象一律不计（certificateNote 绕过口已堵）
  assert.equal(hasVerifiedCertification([{ note: "高压电工证已年审", source: "manual-register", verified: false, status: "pending_review" }]), false);
  assert.equal(hasVerifiedCertification(["data:image/png;base64,AAA"]), false);
  assert.equal(hasVerifiedCertification([{ image: "https://x/y.jpg" }]), false);
  assert.equal(hasVerifiedCertification([]), false);
  assert.equal(hasVerifiedCertification(null), false);
  assert.equal(hasVerifiedCertification("随便填的证书编号1234"), false);
});

test("5批 持证门：high 无已审证照拦截，非 high 不拦", () => {
  assert.equal(isHighRiskCertBlocked("high", [{ note: "自封已认证" }]), true);
  assert.equal(isHighRiskCertBlocked("high", ["ADMIN_APPROVED:2026-12-20"]), false);
  assert.equal(isHighRiskCertBlocked("low", []), false);
  assert.equal(isHighRiskCertBlocked(null, []), false);
});
