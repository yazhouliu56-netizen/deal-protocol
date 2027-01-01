/** 第2-1B刀安心简报展示卡考卷：正文/标签/隐患/计数渲染，无数据不渲染。 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SafetyBriefingCard from "./SafetyBriefingCard";

describe("SafetyBriefingCard", () => {
  it("无简报不渲染", () => {
    expect(renderToStaticMarkup(<SafetyBriefingCard briefing={null} />)).toBe("");
  });

  it("AI 润色简报：正文、隐患标签、凭证计数与时间齐显", () => {
    const html = renderToStaticMarkup(
      <SafetyBriefingCard
        briefing={{
          polishedText: "今日简报正文，现场已整理妥当。",
          fallRisks: ["浴室缺少防滑垫", "地毯门槛易滑"],
          createdAt: "2026-12-20T12:00:00Z",
          aiPolished: true,
          proofCount: 3,
        }}
      />,
    );
    expect(html).toContain("今日安心简报");
    expect(html).toContain("今日简报正文");
    expect(html).toContain("AI 润色整理");
    expect(html).toContain("浴室缺少防滑垫");
    expect(html).toContain("地毯门槛易滑");
    expect(html).toContain("3");
    expect(html).toContain("safety-briefing-card");
  });

  it("原文直出标签：aiPolished=false 时显示原文直出", () => {
    const html = renderToStaticMarkup(
      <SafetyBriefingCard
        briefing={{
          polishedText: "现场已整理完毕",
          fallRisks: ["暂未发现明显隐患"],
          createdAt: null,
          aiPolished: false,
          proofCount: 0,
        }}
      />,
    );
    expect(html).toContain("原文直出");
    expect(html).toContain("暂未发现明显隐患");
  });
});
