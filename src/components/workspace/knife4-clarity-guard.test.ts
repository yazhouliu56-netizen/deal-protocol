/**
 * UI 第 4 刀守卫考卷（源码层）：
 * - 钱包/公开名片零固定像素 text-[11px]、零浅灰 hare（三页关键文本对比度收敛至 wolf）
 * - 家庭页「查看合同与保障」已升级为 44px 热区按钮链（旧纯文字小链样式不得复存在）
 * - 后端 5 组通知/气泡旧黑话不得复存在（支付成功/极速直签/补充费用/周期单/安全探询）
 * - journey 预授权气泡锚点已同步新文案
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROXY_PAY_DONE_TITLE, proxyPayDoneContent } from "@/lib/household/proxy-pay";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const walletSrc = read("./WalletView.tsx");
const publicCardSrc = read("../../app/u/[id]/page.tsx");
const familySrc = read("../../app/workspace/family/page.tsx");
const preauthSrc = read("../../lib/contract/preauth.ts");
const addendumsSrc = read("../../lib/contract/addendums.ts");
const recurringSrc = read("../../lib/recurring/plans.ts");
const ridecheckSrc = read("../../lib/safety/ridecheck.ts");
const wakeupSrc = read("../../lib/notifications/dispatch-wakeup.ts");
const wechatSrc = read("../../app/api/webhooks/wechat/route.ts");
const journeySrc = read("../../../scripts/e2e-user-journey.mjs");

describe("适老清晰度守卫", () => {
  it("钱包零 text-[11px] 且零 duo-hare 浅灰", () => {
    expect(walletSrc).not.toContain("text-[11px]");
    expect(walletSrc).not.toContain("duo-hare");
  });

  it("公开名片零 text-[11px] 且零 duo-hare 浅灰", () => {
    expect(publicCardSrc).not.toContain("text-[11px]");
    expect(publicCardSrc).not.toContain("duo-hare");
  });

  it("家庭页合同链接已升级 44px 热区（旧纯文字小链不复存在）", () => {
    expect(familySrc).not.toContain('className="text-xs font-bold text-[var(--color-duo-blue-ink)] underline">查看合同与保障');
    expect(familySrc).toContain("查看合同与保障");
    expect(familySrc).toContain("min-h-[44px] items-center rounded-full bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]");
  });
});

describe("后端 5 组大白话文案守卫", () => {
  it("支付成功组：旧「资金已托管/担保托管进入履约」不复存在", () => {
    expect(wechatSrc).not.toContain("资金已托管");
    expect(wechatSrc).not.toContain("平台担保托管，合同进入履约");
    expect(wechatSrc).toContain("款项已到平台暂存");
  });

  it("极速直签组：旧「极速预授权直签」气泡与标题不复存在，锚点已同步", () => {
    expect(preauthSrc).not.toContain("极速预授权直签已自动托管生效");
    expect(preauthSrc).not.toContain("合同已托管付款（预授权直签）");
    expect(preauthSrc).toContain("极速直签已生效");
    expect(journeySrc).toContain('includes("极速直签已生效")');
    expect(journeySrc).not.toContain('includes("极速预授权直签")');
  });

  it("补充费用组：旧「现场增项/补足托管」通知文案不复存在", () => {
    expect(addendumsSrc).not.toContain("服务方发起了现场增项申请");
    expect(addendumsSrc).not.toContain("并补足托管");
    expect(addendumsSrc).toContain("服务方申请了一笔补充费用");
    expect(addendumsSrc).toContain("下单人已确认补充费用");
  });

  it("周期单组：旧「周期契约/确认托管」不复存在", () => {
    expect(recurringSrc).not.toContain("周期契约第");
    expect(recurringSrc).not.toContain("请确认托管");
    expect(recurringSrc).toContain("周期服务第");
  });

  it("安全探询组：旧「本次履约」不复存在", () => {
    expect(ridecheckSrc).not.toContain("本次履约");
    expect(wakeupSrc).not.toContain("本次履约");
    expect(wakeupSrc).toContain("这次服务超时还没报平安");
  });

  it("代付完成通知走大白话（proxyPayDoneContent 纯函数）", () => {
    expect(PROXY_PAY_DONE_TITLE).toBe("家人已代付完成");
    const txt = proxyPayDoneContent(200);
    expect(txt).toContain("付到平台暂存");
    expect(txt).not.toContain("托管款");
    expect(txt).not.toContain("履约");
  });
});
