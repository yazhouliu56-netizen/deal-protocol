// @vitest-environment jsdom
/**
 * 5B 对话需求舱考卷：示例胶囊 → interpret 追问/引导芯片 → 草案预览 → 桥接真实发单体。
 * 语音 Hook 打桩（原生通道在 useVoiceConversation.test 已覆盖）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/adapters/ai/voice/useVoiceConversation", () => ({
  useVoiceConversation: () => ({
    webSpeechSupported: true,
    browserTtsSupported: true,
    listening: false,
    speaking: false,
    level: 0,
    startListening: vi.fn(async () => {}),
    stopListening: vi.fn(),
    cancelListening: vi.fn(),
    speakText: vi.fn(async () => {}),
    stopSpeaking: vi.fn(),
  }),
}));

// 7B Live Hook 打桩：状态可控、选项可捕获（驱动 onPatch/onWidgets 验证联动）。
const liveMockState = vi.hoisted(() => ({
  state: "idle" as string,
  options: null as Record<string, unknown> | null,
  connect: vi.fn(async () => {}),
  disconnect: vi.fn(),
  interrupt: vi.fn(),
  setMuted: vi.fn(),
  sendImageFrame: vi.fn(),
}));
vi.mock("@/lib/live/useGeminiLiveSession", () => ({
  useGeminiLiveSession: (opts: Record<string, unknown>) => {
    liveMockState.options = opts;
    return {
      state: liveMockState.state,
      muted: false,
      connect: liveMockState.connect,
      disconnect: liveMockState.disconnect,
      interrupt: liveMockState.interrupt,
      setMuted: liveMockState.setMuted,
      sendImageFrame: liveMockState.sendImageFrame,
      sendText: vi.fn(),
    };
  },
}));

import AiDemandCabin from "./AiDemandCabin";

const interpretQueue: Array<Record<string, unknown>> = [];
function jsonRes(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => "application/json" },
  };
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(el);
  });
  mounted.push({ root, container });
  return container;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  try {
    window.sessionStorage.clear();
  } catch {
    /* ignore */
  }
  liveMockState.state = "idle";
  liveMockState.options = null;
  liveMockState.connect.mockClear();
  liveMockState.disconnect.mockClear();
  interpretQueue.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/publish/interpret")) {
        return jsonRes(interpretQueue.shift() ?? { error: "no queued response" }, 200);
      }
      if (String(url).includes("/api/growth/ammo")) {
        return jsonRes({ ok: true, ammoId: "errand-v1" });
      }
      void init;
      return jsonRes({ error: "unhandled" }, 500);
    }),
  );
});
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  vi.unstubAllGlobals();
});

const baseDraft = {
  category: "同城跑腿",
  time: "明天下午",
  area: "国贸",
  budgetYuan: 40,
  note: "文件比较贵重",
};
const extras = {
  domainProfile: { scene: "同城跑腿", focusTags: ["取送双址核销", "贵重物品保价"] },
  suggestedStages: [{ title: "取送交接", weightPct: 100, acceptance: "双端核销拍照" }],
  liveProtocolPreview: {
    title: "同城跑腿服务协议",
    responsibilities: ["按时取送并双端核销"],
    acceptanceRules: ["取送交接（100%）：双端核销拍照"],
    breachNotes: ["超时未送达按约定赔付"],
  },
};

describe("AiDemandCabin 对话舱", () => {
  it("示例胶囊触发第一轮分析，引导芯片渲染，确认后经桥发单", async () => {
    interpretQueue.push({
      draft: baseDraft,
      missing: [],
      question: null,
      source: "llm",
      photoFacts: [],
      ...extras,
      guidedFields: [
        { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "易碎品"], required: true, value: "" },
      ],
    });
    interpretQueue.push({
      draft: baseDraft,
      missing: [],
      question: null,
      source: "llm",
      photoFacts: [],
      ...extras,
      guidedFields: [
        { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "易碎品"], required: true, value: "易碎品" },
      ],
    });

    const onPublish = vi.fn(async () => ({ ok: true, message: "发布成功！系统已开始为你匹配服务方。" }));
    const c = mount(<AiDemandCabin onPublish={onPublish} />);

    // 欢迎与四示例（22A 欢迎态标题，问候语气泡收进开聊后对话区）
    expect(c.textContent).toContain("今天想办什么事");
    expect(c.textContent).toContain("同城急件跑腿");
    expect(c.textContent).toContain("医院陪护看护");
    expect(c.textContent).toContain("卫生间/厨房装修");
    expect(c.textContent).toContain("90分钟上门按摩");
    expect(c.textContent).toContain("语音说");
    // 截图刀：底部信任细字默认居家口径、无 AES 黑话
    expect(c.querySelector('[data-testid="cabin-trust-line"]')?.textContent).toContain("线下服务行程守护");
    expect(c.querySelector('[data-testid="cabin-trust-line"]')?.textContent).not.toContain("AES");

    // 点示例跑腿 → 第一轮
    const chip = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("同城急件跑腿"))!;
    await act(async () => {
      chip.click();
      await wait(30);
    });
    expect(c.textContent).toContain("取送双址核销");
    expect(c.textContent).toContain("是什么物品？贵重或易碎吗？");

    // 点引导芯片「易碎品」→ 第二轮回填
    const opt = [...c.querySelectorAll("button")].find((b) => b.textContent?.trim() === "易碎品")!;
    await act(async () => {
      opt.click();
      await wait(30);
    });
    expect(c.querySelector("[data-testid='confirmed-bar']")?.textContent).toContain("易碎品");
    // 9 批：分期默认关闭时只显示整单摘要；截图刀后开关收进高级抽屉，先展开抽屉再拨开才见阶段编辑器
    expect(c.textContent).toContain("整单完工一次验收放款");
    const advToggle = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    if (advToggle && advToggle.getAttribute("aria-expanded") !== "true") {
      await act(async () => { advToggle.click(); await wait(30); });
    }
    const stagedToggle = [...c.querySelectorAll("button")].find((b) => b.getAttribute("data-testid") === "staged-toggle")!;
    await act(async () => {
      stagedToggle.click();
      await wait(30);
    });
    expect((c.querySelector("input[aria-label='阶段1名称']") as HTMLInputElement | null)?.value).toBe("取送交接");

    // 确认发布 → 桥组装 + onPublish 收到真实体
    const confirm = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("确认协议草案并发布匹配"))!;
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      confirm.click();
      await wait(30);
    });
    expect(onPublish).toHaveBeenCalledTimes(1);
    const body = (onPublish.mock.calls as unknown as Array<[Record<string, unknown>]>)[0][0];
    expect(body.ammoId).toBe("errand-v1");
    expect(body.category).toBe("同城跑腿");
    expect(body.budget).toBe(40);
    const biz = body.bizParams as Record<string, unknown>;
    const focus = biz.domainFocus as Record<string, unknown>;
    expect((focus.guided as Record<string, string>).itemInfo).toBe("易碎品");
    // 22A 成功提示三合一：只剩 published-card 一处成功面（不再有 publishMsg 成功横幅复述）
    expect(c.querySelector("[data-testid='published-card']")?.textContent).toContain("已成功发布");
  });

  it("根治第3刀：smartPromises 标签点选写入交付约定、再点移出", async () => {
    const promise = "贵重物品单独拍照留底";
    interpretQueue.push({
      draft: baseDraft,
      missing: [],
      question: null,
      source: "llm",
      photoFacts: [],
      ...extras,
      smartPromises: [promise],
      guidedFields: [],
    });
    const onPublish = vi.fn(async () => ({ ok: true }));
    const c = mount(<AiDemandCabin onPublish={onPublish} />);
    const chip = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("同城急件跑腿"))!;
    await act(async () => { chip.click(); await wait(30); });

    const advToggle = c.querySelector('[data-testid="advanced-drawer-toggle"]') as HTMLButtonElement | null;
    await act(async () => { advToggle?.click(); await wait(30); });
    const promiseChip = () => c.querySelector('[data-testid="smart-promise-chip"]') as HTMLButtonElement | null;
    expect(promiseChip()?.textContent).toContain(promise);
    expect(promiseChip()?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => { promiseChip()?.click(); await wait(30); });
    expect(promiseChip()?.getAttribute("aria-pressed")).toBe("true");
    // 打开价格/交付抽屉核对文本域已合入
    const ppcToggle = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    if (ppcToggle?.getAttribute("aria-expanded") !== "true") {
      await act(async () => { ppcToggle?.click(); await wait(30); });
    }
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')).not.toBeNull();
    const respValues = () =>
      [...c.querySelectorAll("textarea")].filter((t) => t.getAttribute("aria-label")?.startsWith("交付要求")).map((t) => (t as HTMLTextAreaElement).value);
    expect(respValues()).toContain(promise);

    await act(async () => { promiseChip()?.click(); await wait(30); });
    expect(promiseChip()?.getAttribute("aria-pressed")).toBe("false");
    expect(respValues()).not.toContain(promise);
  });

  it("第4刀 Live 门控：未显式开启不暴露通话按钮；开启后未登录点击走登录引导", async () => {
    liveMockState.connect.mockClear();
    const onPublish = vi.fn(async () => ({ ok: true }));
    const onRequestLogin = vi.fn();
    // 默认（未开 NEXT_PUBLIC_GEMINI_LIVE_ENABLED）：国内用户不见直连境外入口
    const c0 = mount(<AiDemandCabin onPublish={onPublish} isAuthed onRequestLogin={onRequestLogin} />);
    expect([...c0.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "实时通话")).toBeUndefined();
    // 显式开启后恢复既有门控行为（未登录点通话走登录引导）
    process.env.NEXT_PUBLIC_GEMINI_LIVE_ENABLED = "true";
    try {
      const c = mount(<AiDemandCabin onPublish={onPublish} isAuthed={false} onRequestLogin={onRequestLogin} />);
      const callBtn = [...c.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "实时通话")!;
      expect(callBtn).toBeTruthy();
      await act(async () => {
        callBtn.click();
      });
      expect(onRequestLogin).toHaveBeenCalledTimes(1);
      expect(liveMockState.connect).not.toHaveBeenCalled();
    } finally {
      delete process.env.NEXT_PUBLIC_GEMINI_LIVE_ENABLED;
    }
  });

  it("7B 实时通话：patch 增量合并进契约卡，widgets 动态渲染并可点选同步", async () => {
    // 第6刀：Live 桥懒加载——须显式开启开关并点击「通话」后桥才挂载并 connect（默认零加载 SDK）
    liveMockState.state = "listening";
    process.env.NEXT_PUBLIC_GEMINI_LIVE_ENABLED = "true";
    try {
    const onPublish = vi.fn(async () => ({ ok: true }));
    const c = mount(<AiDemandCabin onPublish={onPublish} />);
    const callBtn = [...c.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "实时通话")!;
    expect(callBtn).toBeTruthy();
    await act(async () => {
      callBtn.click();
      // 收官期治本：固定 80ms 等待在全量并行负载下偶发不足（懒加载桥挂载未完成）；
      // 改轮询就绪（最长 2s），文本出现即停，不再赌固定时延。
      for (let i = 0; i < 40 && !c.textContent?.includes("正在聆听"); i++) await wait(50);
    });
    expect(liveMockState.connect).toHaveBeenCalled();
    expect(c.textContent).toContain("正在聆听");
    expect(c.textContent).toContain("给 AI 看一眼现场");

    const opts = liveMockState.options as unknown as {
      onPatch: (p: Record<string, unknown>) => void;
      onWidgets: (w: unknown[]) => void;
      onInputTranscript: (t: string, f: boolean) => void;
      onOutputTranscript: (t: string) => void;
      onTurnComplete: () => void;
    };
    await act(async () => {
      opts.onInputTranscript("我要找人跑腿", true);
      opts.onOutputTranscript("好的，我来记。");
      opts.onTurnComplete();
      opts.onPatch({ category: "同城跑腿", budgetYuan: 40, needsComparisonPhoto: true });
      opts.onWidgets([{ key: "itemInfo", question: "物品贵重吗？", widget: "chips", options: ["贵重"] }]);
    });
    expect(c.textContent).toContain("我要找人跑腿");
    expect(c.textContent).toContain("好的，我来记。");
    expect(c.textContent).toContain("同城跑腿");
    expect(c.textContent).toContain("对比照片");

    const chip = [...c.querySelectorAll("[data-testid='guided-fields'] button")].find(
      (b) => b.textContent?.trim() === "贵重",
    )! as HTMLButtonElement;
    expect(chip).toBeTruthy();
    await act(async () => {
      chip.click();
    });
    // 10 批：已确认项收拢顶部标签栏（✓ 问题：值），不再以「已确认：」文案常驻
    expect(c.querySelector("[data-testid='confirmed-bar']")?.textContent).toContain("贵重");
    } finally {
      liveMockState.state = "idle";
      delete process.env.NEXT_PUBLIC_GEMINI_LIVE_ENABLED;
    }
  });

  it("信息不完备时确认按钮禁用并提示还差什么", async () => {
    interpretQueue.push({
      draft: { category: "同城跑腿", time: "", area: "", budgetYuan: 0, note: "" },
      missing: ["time", "area", "budget"],
      question: "希望什么时候上门？",
      source: "llm",
      photoFacts: [],
      ...extras,
      guidedFields: [],
    });
    const onPublish = vi.fn(async () => ({ ok: true }));
    const c = mount(<AiDemandCabin onPublish={onPublish} />);
    // 22A：欢迎态不渲染草案卡，先点灵感胶囊开聊（队列首响即信息不完备草案）
    const chip = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("同城急件跑腿"))!;
    await act(async () => {
      chip.click();
      await wait(30);
    });
    const confirm = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("确认协议草案并发布匹配"))!;
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(c.textContent).toContain("期望时间");
  });

  it("UI 第 2 刀：features 关闭隐藏搭子/团队大卡，纯线上大卡绑定 onlineOnly + 线上胶囊游客预填", async () => {
    const onPublish = vi.fn(async () => ({ ok: true }));
    const c = mount(<AiDemandCabin onPublish={onPublish} isAuthed={false} />);
    // 首月默认关：仅居家/纯线上两大卡，搭子/团队不占位
    expect(c.querySelector('[data-testid="scene-card-home"]')).not.toBeNull();
    expect(c.querySelector('[data-testid="scene-card-online"]')).not.toBeNull();
    expect(c.querySelector('[data-testid="scene-card-buddy"]')).toBeNull();
    expect(c.querySelector('[data-testid="scene-card-team"]')).toBeNull();
    // 点纯线上大卡 → 绑定 onlineOnly 且胶囊切换为线上精选
    const onlineCard = c.querySelector('[data-testid="scene-card-online"]') as HTMLButtonElement;
    await act(async () => { onlineCard.click(); await wait(10); });
    expect(onlineCard.getAttribute("aria-checked")).toBe("true");
    const capsule = [...(c.querySelector('[data-testid="scene-capsules"]')?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("设计活动海报"))!;
    expect(capsule).toBeTruthy();
    await act(async () => { capsule.click(); await wait(30); });
    // 游客预填开聊后：顶部场景徽章、纯线上隐私口径、无精确门牌输入、纯线上开关为开
    expect(c.querySelector('[data-testid="scene-badge"]')?.textContent).toContain("纯线上技能交付");
    expect(c.querySelector('[data-testid="draft-privacy-note"]')?.textContent).toContain("纯线上服务");
    expect(c.querySelector('[data-testid="exact-address-input"]')).toBeNull();
    expect(c.querySelector('[data-testid="online-only-toggle"]')?.getAttribute("aria-checked")).toBe("true");
  });
});
