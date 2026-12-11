import { NextResponse } from "next/server";
import { GoogleGenAI, Modality } from "@google/genai";
import type { LiveConnectConfig } from "@google/genai";
import { withAuth } from "@/lib/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import {
  LIVE_SYSTEM_INSTRUCTION,
  LIVE_TOOL_DECLARATIONS,
  composeLiveSessionContext,
  resolveLiveModelName,
} from "@/base/live/tools";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * 7A Layer-1：Live 一次性短期令牌签发（POST /api/live/token）。
 * 安全边界：withAuth 登录态 + IP/用户双限流；真实 GEMINI_API_KEY 永不下发，
 * 客户端只拿到为本会话约束锁定（模型/AUDIO/转写/系统提示/NON_BLOCKING 工具）的短期 token。
 * 无 Key → 503 LIVE_NOT_CONFIGURED；签发失败 → 502 LIVE_TOKEN_FAILED（不回显内部细节）。
 */
const RULE_LIVE_TOKEN = { windowMs: 60_000, maxRequests: 5 };
const API_VERSION = "v1alpha";

export const POST = withAuth(async (req: Request, user) => {
  const lim = checkRateLimit(`live-token:${user.id}`, RULE_LIVE_TOKEN);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);

  const apiKey = process.env.GEMINI_API_KEY ?? "";
  if (!apiKey || apiKey === "mock") {
    return NextResponse.json(
      { error: "LIVE_NOT_CONFIGURED", message: "实时语音服务未配置，请稍后再试" },
      { status: 503 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    mode?: unknown;
    draftSnapshot?: unknown;
  };
  const model = resolveLiveModelName(process.env.GEMINI_LIVE_MODEL);
  const contextSummary = composeLiveSessionContext({ mode: body.mode, draftSnapshot: body.draftSnapshot });
  const systemInstruction = contextSummary
    ? `${LIVE_SYSTEM_INSTRUCTION}\n\n当前会话上下文（客户端已确认的草案状态）：\n${contextSummary}`
    : LIVE_SYSTEM_INSTRUCTION;

  const now = Date.now();
  const expireTime = new Date(now + 15 * 60_000).toISOString();
  const newSessionExpireTime = new Date(now + 60_000).toISOString();
  const constraintsConfig: LiveConnectConfig = {
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    systemInstruction,
    tools: LIVE_TOOL_DECLARATIONS as unknown as LiveConnectConfig["tools"],
  };

  try {
    const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: API_VERSION } });
    const token = await ai.authTokens.create({
      config: {
        uses: 1,
        expireTime,
        newSessionExpireTime,
        liveConnectConstraints: { model, config: constraintsConfig },
      },
    });
    if (!token?.name) {
      return NextResponse.json(
        { error: "LIVE_TOKEN_FAILED", message: "实时会话令牌签发失败，请稍后再试" },
        { status: 502 },
      );
    }
    return NextResponse.json({
      token: token.name,
      model,
      apiVersion: API_VERSION,
      expireTime: token.expireTime ?? expireTime,
      newSessionExpireTime: token.newSessionExpireTime ?? newSessionExpireTime,
    });
  } catch {
    return NextResponse.json(
      { error: "LIVE_TOKEN_FAILED", message: "实时会话令牌签发失败，请稍后再试" },
      { status: 502 },
    );
  }
});
