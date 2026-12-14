import { describe, it, expect, beforeEach } from "vitest";
import { checkSmsCode, deleteSmsCode, setSmsCode, SMS_MAX_ATTEMPTS } from "./sms-code-store";

describe("短信码恒定比对与 5 次锁定（批11）", () => {
  const phone = "13000000042";
  beforeEach(() => deleteSmsCode(phone));

  it("正确码一次性通过并删码", () => {
    setSmsCode(phone, "123456");
    expect(checkSmsCode(phone, "123456")).toBe("ok");
    expect(checkSmsCode(phone, "123456")).toBe("expired");
  });

  it("错码计数：满 5 次作废锁定，正确码亦拒", () => {
    setSmsCode(phone, "654321");
    for (let i = 0; i < SMS_MAX_ATTEMPTS - 1; i++) {
      expect(checkSmsCode(phone, "000000")).toBe("wrong");
    }
    expect(checkSmsCode(phone, "000000")).toBe("locked");
    expect(checkSmsCode(phone, "654321")).toBe("expired");
  });

  it("不同长度错码同样计数（不泄漏长度）", () => {
    setSmsCode(phone, "111111");
    expect(checkSmsCode(phone, "1")).toBe("wrong");
    expect(checkSmsCode(phone, "1111111")).toBe("wrong");
    expect(checkSmsCode(phone, "111111")).toBe("ok");
  });

  it("重新发送重置计数", () => {
    setSmsCode(phone, "222222");
    expect(checkSmsCode(phone, "999999")).toBe("wrong");
    setSmsCode(phone, "333333");
    expect(checkSmsCode(phone, "333333")).toBe("ok");
  });
});
