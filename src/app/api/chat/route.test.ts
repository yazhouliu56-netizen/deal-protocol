/**
 * Phase0 F-02：chat 后门拆除考卷——
 * 无登录会话 + body 伪造 userContext → 401 且不调模型；
 * 有会话时伪造的信用/地址不进入系统提示词（恒显示「暂无/未设置」）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const authMock = vi.fn();
vi.mock("@/lib/auth", () => ({
  auth: (...args: unknown[]) => authMock(...(args as [])),
}));

const streamTextMock = vi.fn((opts: { system?: string; messages?: Array<{ role: string; content: string }> }) => {
  void opts;
  return { toUIMessageStreamResponse: () => new Response("ok", { status: 200 }) };
});
vi.mock("ai", () => ({
  streamText: (...args: unknown[]) => streamTextMock(...(args as [{ system?: string; messages?: Array<{ role: string; content: string }> }])),
}));

vi.mock("@/lib/ai-provider", () => ({
  getAIModel: () => ({}),
}));

vi.mock("@/lib/concierge-agent", () => ({
  buildConciergeContext: async () => [],
}));

const { POST } = await import("./route");

function makeReq(body: unknown): Request {
  return new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const FORGED_CONTEXT = {
  userId: "victim-id",
  name: "假名",
  creditScore: 9999,
  level: "伪造等级",
  address: "伪造地址-XYZ",
  role: "ADMIN",
};

describe("POST /api/chat · Phase0 F-02 后门拆除", () => {
  beforeEach(() => {
    authMock.mockReset();
    streamTextMock.mockClear();
  });

  it("负向：无登录会话但带伪造 userContext → 401 且不调模型", async () => {
    authMock.mockResolvedValue(null);
    const res = await POST(
      makeReq({ messages: [{ role: "user", content: "你好" }], userContext: FORGED_CONTEXT }),
    );
    expect(res.status).toBe(401);
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("正向：有会话 → 200 且伪造信用/地址不进提示词", async () => {
    authMock.mockResolvedValue({
      user: { id: "real-user-1", name: "真实用户", role: "CUSTOMER", roles: '["CUSTOMER"]' },
      supabase: {},
    });
    const res = await POST(
      makeReq({ messages: [{ role: "user", content: "我想找阿姨做保洁" }], userContext: FORGED_CONTEXT }),
    );
    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    const system = streamTextMock.mock.calls[0][0].system ?? "";
    expect(system).not.toContain("真实用户");
    expect(system).toContain("真实姓名不入模");
    expect(system).not.toContain("9999");
    expect(system).not.toContain("伪造地址-XYZ");
    expect(system).not.toContain("victim-id");
    expect(system).toContain("暂无");
    // 第 4 刀：顶部为静态豆包风前缀（无动态日期），动态上下文沉尾段；含短回复硬约束。
    const firstLine = system.split("\n")[0];
    expect(firstLine).toContain("豆包");
    expect(firstLine).not.toContain("动态上下文");
    expect(system.indexOf("【动态上下文】")).toBeGreaterThan(500);
    expect(system).toContain("15~55");
    expect(system).not.toContain(new Date().toISOString().split("T")[0] + "。请务必");
  });

  it("零算力快路径：纯寒暄直接回预设短句不调模型", async () => {
    authMock.mockResolvedValue({
      user: { id: "real-user-1", name: "真实用户", role: "CUSTOMER", roles: '["CUSTOMER"]' },
      supabase: {},
    });
    const res = await POST(makeReq({ messages: [{ role: "user", content: "你好" }] }));
    expect(res.status).toBe(200);
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(await res.text()).toContain("在呢");
  });

  it("长会话只带窗口 + 草案摘要：20 条消息收口为窗口12+摘要1", async () => {
    authMock.mockResolvedValue({
      user: { id: "real-user-1", name: "真实用户", role: "CUSTOMER", roles: '["CUSTOMER"]' },
      supabase: {},
    });
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content:
        i === 17
          ? '好的。\n[PROTOCOL_JSON]{"category":"维修","budget":300,"service_time":"周六上午"}[/PROTOCOL_JSON]'
          : `m${i}`,
    }));
    messages[19] = { role: "assistant", content: "m19" };
    messages.push({ role: "user", content: "明天下午可以吗" });
    const res = await POST(makeReq({ messages }));
    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    const sent = streamTextMock.mock.calls[0][0].messages ?? [];
    // concierge 打桩为空：窗口 12 + 草案摘要 1 = 13
    expect(sent).toHaveLength(13);
    expect(sent.some((m) => m.content === "m0")).toBe(false);
    const draftMsg = sent.find((m) => m.content.includes("当前需求草案摘要"));
    expect(draftMsg?.content).toContain('"budget":300');
    expect(draftMsg?.content).toContain("维修");
  });
});
