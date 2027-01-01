/** 第2-2B刀防伪电子工牌考卷：大字展示名/实名态/短单号/核销码/今日核验提示。 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DigitalIdBadge from "./DigitalIdBadge";

describe("DigitalIdBadge", () => {
  it("无工牌数据不渲染", () => {
    expect(renderToStaticMarkup(<DigitalIdBadge digitalId={null} />)).toBe("");
  });

  it("展示公开名、实名徽标、短单号与4位核销码及今日核验提示", () => {
    const html = renderToStaticMarkup(
      <DigitalIdBadge
        digitalId={{
          displayName: "张**",
          verified: true,
          verifiedLabel: "实名已核验（平台全要素核验通过）",
          contractShortCode: "456789",
          arrivalCode: "4321",
        }}
      />,
    );
    expect(html).toContain("digital-id-badge");
    expect(html).toContain("张**");
    expect(html).toContain("实名已核验");
    expect(html).toContain("456789");
    expect(html).toContain("4321");
    expect(html).toContain("仅供今日订单核验");
  });

  it("核销码未生成时诚实提示尚未生成", () => {
    const html = renderToStaticMarkup(
      <DigitalIdBadge
        digitalId={{
          displayName: "李师傅",
          verified: false,
          contractShortCode: "88",
          arrivalCode: null,
        }}
      />,
    );
    expect(html).toContain("未完成实名核验");
    expect(html).toContain("尚未生成");
  });
});
