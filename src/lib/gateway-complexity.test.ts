import { describe, expect, it } from "vitest";
import { applyPromptCacheControl } from "@/adapters/ai/gateway/engine";
import {
  classifyChatComplexity,
  orderChatProviders,
  providerTier,
  type ProviderEntry,
} from "@/adapters/ai/gateway/providers";

const entry = (name: string, model: string, ordering = 0): ProviderEntry => ({
  name,
  endpoint: "https://example.test/v1/chat/completions",
  apiKey: "k",
  model,
  tasks: ["chat"],
  ordering: { chat: ordering },
  minGapMs: 0,
  cooldownMs: 1000,
});

const chain = [
  entry("gemini", "gemini-2.5-flash", 0),
  entry("gemini-heavy", "gemini-3.5-flash", 0),
  entry("gemini-lite", "gemini-2.5-flash-lite", 1),
  entry("zhipu", "glm-4.7-flash", 2),
];

describe("复杂度判定（纯本地规则）", () => {
  it("短句确认/改时间地点 → lite", () => {
    expect(classifyChatComplexity("好的")).toBe("lite");
    expect(classifyChatComplexity("明天下午三点可以吗")).toBe("lite");
    expect(classifyChatComplexity("地址改到朝阳区")).toBe("lite");
  });

  it("医疗合规/纠纷议价/多条件/长段 → heavy", () => {
    expect(classifyChatComplexity("老人有高血压和过敏史，打针前要注意什么禁忌")).toBe("heavy");
    expect(classifyChatComplexity("这单我不接受，能不能便宜点少收点")).toBe("heavy");
    expect(classifyChatComplexity("先上门评估，而且要带工具，并且全程录像，同时开票")).toBe("heavy");
    expect(classifyChatComplexity("细节".repeat(90))).toBe("heavy");
  });
});

describe("快慢双脑链重排", () => {
  it("lite 优先 lite 档，heavy 优先 heavy 档，同档保持原序不丢供应商", () => {
    expect(providerTier(chain[2])).toBe("lite");
    expect(providerTier(chain[1])).toBe("heavy");
    expect(orderChatProviders(chain, "lite").map((p) => p.name)).toEqual([
      "gemini-lite", "gemini", "zhipu", "gemini-heavy",
    ]);
    expect(orderChatProviders(chain, "heavy").map((p) => p.name)).toEqual([
      "gemini-heavy", "gemini", "zhipu", "gemini-lite",
    ]);
  });
});

describe("cache_control 透传", () => {
  it("只给首条文本部件打标，不改内容与顺序", () => {
    const msgs = [
      { role: "system", content: "静态前缀" },
      { role: "user", content: "你好" },
    ];
    const out = applyPromptCacheControl(msgs) as Array<Record<string, unknown>>;
    expect(out[0].content).toEqual([
      { type: "text", text: "静态前缀", cache_control: { type: "ephemeral" } },
    ]);
    expect(out[1]).toEqual({ role: "user", content: "你好" });
    // 原数组不变（纯函数）
    expect(msgs[0].content).toBe("静态前缀");
  });

  it("数组部件时给首个文本部件打标，空数组原样返回", () => {
    const out = applyPromptCacheControl([
      { role: "system", content: [{ type: "text", text: "前缀" }, { type: "text", text: "第二段" }] },
    ]) as Array<{ content: Array<Record<string, unknown>> }>;
    expect(out[0].content[0].cache_control).toEqual({ type: "ephemeral" });
    expect(out[0].content[1]).not.toHaveProperty("cache_control");
    expect(applyPromptCacheControl([])).toEqual([]);
  });
});
