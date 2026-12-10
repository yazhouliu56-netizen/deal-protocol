import { NextResponse } from "next/server";
import { streamChat, completeText } from "@/adapters/ai/gateway/engine";
import { aiIpGuard } from "@/lib/ai-public-guard";
import { configureLlmCompleteText } from "@/base/ai/llm-port";

configureLlmCompleteText(completeText);

export const runtime = "nodejs";
export const maxDuration = 60;

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
};

interface ChatBody {
  messages?: Array<{ role?: string; content?: unknown }>;
}

/**
 * 薄层：body 校验 → Gateway 引擎（ADR-0005 provider 表 + per-provider
 * 配额 + 意图缓存）。行为与旧实现一致：200 SSE 流式 / 503 交客户端
 * MockEngine 降级。
 */
export async function POST(req: Request) {
  // Phase0 F-03：波次聊天属游客 AI——IP 限流 20/min + 消息条数/单条长度收口。
  const limited = aiIpGuard(req, "waves-chat", 20);
  if (limited) return limited;
  let body: ChatBody = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const rawMessages = body.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return NextResponse.json({ error: "messages required" }, { status: 400 });
  }
  const messages = rawMessages.slice(-50).map((m) => ({
    ...m,
    content: typeof m.content === "string" ? m.content.slice(0, 4000) : m.content,
  }));

  const outcome = await streamChat(messages);
  if (outcome.status !== 200) {
    return NextResponse.json(
      { error: outcome.error || "no LLM provider configured (see providers.ts)" },
      { status: 503 }
    );
  }
  if (outcome.sse !== undefined) {
    return new NextResponse(outcome.sse, { status: 200, headers: SSE_HEADERS });
  }
  return new NextResponse(outcome.stream!, { status: 200, headers: SSE_HEADERS });
}