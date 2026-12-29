/** UI 第 2 刀考卷：大类场景卡 features 门控与 E2E 全开可见性（纯渲染）。 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SceneCategoryCards, { SceneBadge, visibleSceneKinds } from "./SceneCategoryCards";
import { DEFAULT_PLATFORM_FEATURES, ALL_PLATFORM_FEATURES_ON } from "@/lib/platform/features";

const baseProps = {
  scene: "home" as const,
  onSceneChange: () => {},
  homeCapsules: [],
  onCapsule: () => {},
};

describe("SceneCategoryCards 大类分流", () => {
  it("features 关闭时仅居家/纯线上两大卡（首月极简）", () => {
    expect(visibleSceneKinds(DEFAULT_PLATFORM_FEATURES)).toEqual(["home", "online"]);
    const html = renderToStaticMarkup(<SceneCategoryCards {...baseProps} features={DEFAULT_PLATFORM_FEATURES} />);
    expect(html).toContain("居家生活服务");
    expect(html).toContain("纯线上技能交付");
    expect(html).not.toContain("互助搭子");
    expect(html).not.toContain("团队 / 多人协同");
  });

  it("features 全开（E2E 夹具）时四卡齐显", () => {
    expect(visibleSceneKinds(ALL_PLATFORM_FEATURES_ON)).toEqual(["home", "online", "buddy", "team"]);
    const html = renderToStaticMarkup(<SceneCategoryCards {...baseProps} features={ALL_PLATFORM_FEATURES_ON} />);
    expect(html).toContain("互助搭子 / 拼玩（0 佣金）");
    expect(html).toContain("团队 / 多人协同");
  });

  it("搭子/团队分别可开", () => {
    expect(visibleSceneKinds({ buddyScene: true, multiSeatScene: false })).toEqual(["home", "online", "buddy"]);
    expect(visibleSceneKinds({ buddyScene: false, multiSeatScene: true })).toEqual(["home", "online", "team"]);
  });

  it("SceneBadge 只给可见大类切换钮", () => {
    const off = renderToStaticMarkup(<SceneBadge scene="home" onSceneChange={() => {}} features={DEFAULT_PLATFORM_FEATURES} />);
    expect(off).toContain("场景：居家生活服务");
    expect(off).toContain("scene-switch-online");
    expect(off).not.toContain("scene-switch-buddy");
    const on = renderToStaticMarkup(<SceneBadge scene="buddy" onSceneChange={() => {}} features={ALL_PLATFORM_FEATURES_ON} />);
    expect(on).toContain("scene-switch-team");
    expect(on).not.toContain("scene-switch-buddy");
  });
});
