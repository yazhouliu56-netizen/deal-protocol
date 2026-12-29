import type { SceneKind } from "@/components/cabin/SceneCategoryCards";

/** 截图体验刀：对话舱底部信任细字按场景分支（纯函数，文案口径与考卷同源）。 */
export function cabinTrustLineFor(sceneKind: SceneKind, onlineOnly: boolean): string {
  if (sceneKind === "buddy") return "0 佣金互助搭子 · 实名隐私严格保密 · 行程安全守护";
  if (sceneKind === "online" || onlineOnly) return "全款付款到平台暂存 · 平台保障 · 成果验收后放款 · 实名隐私严格保密 · 防盗预览与 3 次免费修改";
  return "全款付款到平台暂存 · 平台保障 · 验收后放款 · 实名隐私严格保密 · 结案 24h 自动隐门牌 · 线下服务行程守护";
}
