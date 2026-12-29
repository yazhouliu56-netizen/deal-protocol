"use client";

/**
 * UI 第 2 刀：首页未开口态「业务大类场景卡片」分流入口。
 * 状态仍由 AiDemandCabin 持有（sceneKind + onlineOnly/topologyMode 绑定在舱内切换函数中）；
 * 本组件只渲染大卡 + 当前大类胶囊，胶囊点击行为（游客预填/登录解读）由舱内回调执行。
 * 搭子/团队大卡严格受 platform_config.features 控制：关闭不渲染不占位，直达路由不受影响。
 */
import { Clapperboard, HeartHandshake, House, Monitor, PenLine, PenTool, Users, type LucideIcon } from "lucide-react";
import type { PlatformFeatures } from "@/lib/platform/features";

export type SceneKind = "home" | "online" | "buddy" | "team";

export const SCENE_LABELS: Record<SceneKind, string> = {
  home: "居家生活服务",
  online: "纯线上技能交付",
  buddy: "互助搭子 / 拼玩（0 佣金）",
  team: "团队 / 多人协同",
};

export interface SceneCapsule {
  icon: LucideIcon;
  label: string;
  sentence: string;
  preset: { category: string; time: string; area: string; budgetYuan: number; note: string };
}

/** 纯线上大类精选胶囊（游客预填类目按 preset 派生场景，onlineOnly 由大卡选中时绑定）。 */
const ONLINE_CAPSULES: SceneCapsule[] = [
  { icon: PenTool, label: "设计活动海报", sentence: "帮我设计一张活动促销海报，预算200元，线上交付源文件", preset: { category: "平面设计", time: "本周内", area: "", budgetYuan: 200, note: "帮我设计一张活动促销海报，预算200元，线上交付源文件" } },
  { icon: Clapperboard, label: "剪辑短视频", sentence: "帮我把素材剪成一条30秒短视频，预算300元，线上交付成片", preset: { category: "视频剪辑", time: "本周内", area: "", budgetYuan: 300, note: "帮我把素材剪成一条30秒短视频，预算300元，线上交付成片" } },
  { icon: PenLine, label: "写品牌文案", sentence: "帮我写一篇品牌介绍文案，预算150元，线上交付文档", preset: { category: "文案写作", time: "本周内", area: "", budgetYuan: 150, note: "帮我写一篇品牌介绍文案，预算150元，线上交付文档" } },
];

const SCENE_CARDS: Array<{ kind: SceneKind; icon: LucideIcon; title: string; desc: string }> = [
  { kind: "home", icon: House, title: SCENE_LABELS.home, desc: "轻养老陪伴 · 精致家政 · 陪诊 · 适老维修 · 跑腿" },
  { kind: "online", icon: Monitor, title: SCENE_LABELS.online, desc: "设计 · 剪辑 · 写文案 · 编程 · 线上咨询" },
  { kind: "buddy", icon: HeartHandshake, title: SCENE_LABELS.buddy, desc: "约伴组局 · 守约金可退 · 0 佣金" },
  { kind: "team", icon: Users, title: SCENE_LABELS.team, desc: "多人席位 · 分工协作 · 总价透明" },
];

export function visibleSceneKinds(features: Pick<PlatformFeatures, "buddyScene" | "multiSeatScene">): SceneKind[] {
  return SCENE_CARDS.map((c) => c.kind).filter(
    (k) => (k !== "buddy" || features.buddyScene) && (k !== "team" || features.multiSeatScene),
  );
}

interface SceneCategoryCardsProps {
  scene: SceneKind;
  onSceneChange: (s: SceneKind) => void;
  features: Pick<PlatformFeatures, "buddyScene" | "multiSeatScene">;
  homeCapsules: SceneCapsule[];
  capsulePriceFor?: (category: string) => number | null | undefined;
  onCapsule: (ex: SceneCapsule) => void;
  busy?: boolean;
}

export default function SceneCategoryCards({ scene, onSceneChange, features, homeCapsules, capsulePriceFor, onCapsule, busy }: SceneCategoryCardsProps) {
  const visible = visibleSceneKinds(features);
  const capsules = scene === "online" ? ONLINE_CAPSULES : homeCapsules;
  return (
    <div className="text-left" data-testid="scene-category-cards">
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="业务大类">
        {SCENE_CARDS.filter((c) => visible.includes(c.kind)).map((c) => (
          <button
            key={c.kind}
            type="button"
            role="radio"
            aria-checked={scene === c.kind}
            data-testid={`scene-card-${c.kind}`}
            onClick={() => onSceneChange(c.kind)}
            className={`min-h-[64px] rounded-3xl border bg-white px-3.5 py-3 text-left shadow-sm transition hover:border-[var(--color-duo-blue)] ${
              scene === c.kind ? "border-[var(--color-duo-blue)] ring-2 ring-[var(--color-duo-blue)]/40" : "border-[var(--color-duo-swan)]"
            }`}
          >
            <span className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]">
              <c.icon className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />{c.title}
            </span>
            <span className="mt-1 block text-xs leading-5 text-[var(--color-duo-wolf)]">{c.desc}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2 pt-3" aria-label="情境示例" data-testid="scene-capsules">
        {capsules.map((ex, exIdx) => (
          <button
            key={ex.label}
            type="button"
            disabled={busy}
            onClick={() => onCapsule(ex)}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-eel)] shadow-sm transition hover:border-[var(--color-duo-blue)] hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50"
          >
            <span aria-hidden><ex.icon className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /></span>
            {ex.label}
            {capsulePriceFor?.(ex.preset.category) != null && (
              <span aria-hidden="true" data-testid={`capsule-price-${exIdx}`} className="text-xs font-bold text-[var(--color-duo-blue-ink)]">
                · ¥{capsulePriceFor(ex.preset.category)} 起
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 对话舱顶部柔和场景徽章：当前大类 + 一键切换（关闭的搭子/团队不出现）。 */
export function SceneBadge({ scene, onSceneChange, features }: { scene: SceneKind; onSceneChange: (s: SceneKind) => void; features: Pick<PlatformFeatures, "buddyScene" | "multiSeatScene"> }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="scene-badge" aria-label="当前业务大类">
      <span className="inline-flex min-h-[32px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]">
        场景：{SCENE_LABELS[scene]}
      </span>
      {visibleSceneKinds(features).filter((k) => k !== scene).map((k) => (
        <button
          key={k}
          type="button"
          data-testid={`scene-switch-${k}`}
          onClick={() => onSceneChange(k)}
          className="inline-flex min-h-[32px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-2.5 text-xs font-medium text-[var(--color-duo-wolf)] shadow-sm hover:border-[var(--color-duo-blue)]"
        >
          换到{SCENE_LABELS[k]}
        </button>
      ))}
    </div>
  );
}
