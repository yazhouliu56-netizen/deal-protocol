import { describe, expect, it } from "vitest";
import {
  CHAT_WINDOW_MESSAGES,
  draftSummaryPromptText,
  extractDraftSummary,
  fastPathReply,
  sanitizeDraftSummary,
  windowChatMessages,
} from "./chat-context";

describe("chat 窗口截断", () => {
  it("50 轮只带最近窗口（默认 12 条）", () => {
    const msgs = Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }));
    const w = windowChatMessages(msgs);
    expect(w).toHaveLength(CHAT_WINDOW_MESSAGES);
    expect(w[0].content).toBe("m88");
    expect(w[w.length - 1].content).toBe("m99");
  });
});

describe("草案摘要", () => {
  it("白名单收口 + 截断 + 丢弃非白名单字段", () => {
    const s = sanitizeDraftSummary({
      category: "日常保洁",
      budget: 200,
      service_time: "明天下午",
      address_hint: "x".repeat(200),
      secret_field: "should-drop",
      special_requirements: ["要带sasa工具", 42, ""],
    });
    expect(s).toMatchObject({ category: "日常保洁", budget: 200, service_time: "明天下午" });
    expect((s as { address_hint: string }).address_hint.length).toBeLessThanOrEqual(60);
    expect(s).not.toHaveProperty("secret_field");
    expect(s?.special_requirements).toEqual(["要带sasa工具"]);
  });

  it("从最近 PROTOCOL_JSON 提取（旧块不优先），无块回 null", () => {
    const old = `[PROTOCOL_JSON]{"category":"保洁","budget":100}[/PROTOCOL_JSON]`;
    const newer = `好的。\n[PROTOCOL_JSON]{"category":"维修","budget":300,"service_time":"周六上午"}[/PROTOCOL_JSON]`;
    expect(extractDraftSummary([old, newer])).toMatchObject({ category: "维修", budget: 300 });
    expect(extractDraftSummary(["纯聊天", null])).toBeNull();
  });

  it("摘要为空时尾段为空串", () => {
    expect(draftSummaryPromptText(null)).toBe("");
    expect(draftSummaryPromptText({ category: "保洁" })).toContain("【当前需求草案摘要】");
  });
});

describe("零算力快路径", () => {
  it("纯空白/寒暄/致谢回预设短句", () => {
    expect(fastPathReply("")).toContain("我在呢");
    expect(fastPathReply("  。。 ")).toContain("我在呢");
    expect(fastPathReply("你好！")).toContain("在呢");
    expect(fastPathReply("谢谢")).toContain("不客气");
  });

  it("带诉求的句子不拦截，走正常模型链", () => {
    expect(fastPathReply("你好，我想找阿姨做保洁")).toBeNull();
    expect(fastPathReply("明天上午十点可以吗")).toBeNull();
    expect(fastPathReply("好的，那明天下午三点见")).toBeNull();
  });
});
