// @vitest-environment jsdom
/** 第 2 刀横幅考卷：资格预读决定显隐（effect 未跑的首帧恒自隐）；通道解析与本人付款同源。 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FamilyProxyPayBanner, { resolveProxyPayChannel } from "./FamilyProxyPayBanner";

describe("FamilyProxyPayBanner", () => {
  it("首帧（资格未预读）恒自隐，不误显代付入口", () => {
    const html = renderToStaticMarkup(
      <FamilyProxyPayBanner contractId="c-1" amountLabel="320" isMockPay={true} payConfigMissing={false} />,
    );
    expect(html).toBe("");
    expect(html).not.toContain("替家人托管付款");
  });
  it("通道解析：显式配置优先、非生产缺省 mock、生产缺省空（与 ContractWorkspace.doPay 同源）", () => {
    expect(resolveProxyPayChannel({ NEXT_PUBLIC_PAYMENT_CHANNEL: "wechat", NODE_ENV: "production" })).toBe("wechat");
    expect(resolveProxyPayChannel({ NODE_ENV: "development" })).toBe("mock");
    expect(resolveProxyPayChannel({ NODE_ENV: "production" })).toBe("");
  });
});
