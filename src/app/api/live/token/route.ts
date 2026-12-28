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
import { getServiceClient } from "@/lib/supabase-client";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";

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

/** 模块8 用户级每日配额（环境变量可调）：每日新会话数与累计估时秒数双闸，落库持久化。 */
function liveQuotaLimits(): { sessions: number; seconds: number } {
  const s = Number(process.env.LIVE_DAILY_SESSION_LIMIT);
  const sec = Number(process.env.LIVE_DAILY_SECONDS_LIMIT);
  return {
    sessions: Number.isFinite(s) && s > 0 ? Math.floor(s) : 10,
    seconds: Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 900,
  };
}

/**
 * 批19C 实时语音区域提供商开关（服务端配置，终端用户界面零显露）：
 * LIVE_PROVIDER=gemini（默认·已测通）| qwen_omni（阿里百炼，预留）| glm_realtime（智谱，预留）。
 * 非 gemini 时返回结构化未开通错误并引导回落文字输入（协议契约见 docs/BATCH19C_DESIGN.md）。
 */
function resolveLiveProvider(): "gemini" | "qwen_omni" | "glm_realtime" {
  const v = String(process.env.LIVE_PROVIDER ?? "gemini").trim().toLowerCase();
  return v === "qwen_omni" || v === "glm_realtime" || v === "gemini" ? v : "gemini";
}
const ESTIMATED_SECONDS_PER_TOKEN = 60;

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export const POST = withAuth(async (req: Request, user) => {
  const lim = checkRateLimit(`live-token:${user.id}`, RULE_LIVE_TOKEN);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const ipLim = checkRateLimit(`live-token-ip:${clientIp(req)}`, RULE_LIVE_TOKEN);
  if (!ipLim.allowed) return rateLimitResponse(ipLim.resetAt);

  // 模块8 每日配额（先读后判，铸领成功后回写；重连免扣上限 = 已有会话数 × 2）
  const bodyEarly = (await req.json().catch(() => ({}))) as { mode?: unknown; draftSnapshot?: unknown; reconnect?: unknown };
  const isReconnect = bodyEarly.reconnect === true;
  // 批19C 区域提供商门（默认 gemini 保持已测通链路；国产实时语音预留契约未开通时结构化回落）
  const liveProvider = resolveLiveProvider();
  if (liveProvider !== "gemini") {
    return NextResponse.json(
      { error: "LIVE_PROVIDER_NOT_READY", code: "LIVE_PROVIDER_NOT_READY", provider: liveProvider, message: "该区域实时语音通道尚未开通，请先使用文字输入" },
      { status: 503 },
    );
  }
  // 批19C 会员额度放大：有效会员每日会话上限 20 次（基础 10 次不变）
  let limits = liveQuotaLimits();
  try {
    const { loadMembership } = await import("@/lib/membership/service");
    const mv = await loadMembership(getServiceClient(), user.id);
    if (mv.active && !process.env.LIVE_DAILY_SESSION_LIMIT) {
      limits = { ...limits, sessions: 20 };
    }
  } catch {
    /* 会员表缺席按基础额度 */
  }
  const usageDate = new Date().toISOString().slice(0, 10);
  const svc = getServiceClient();
  const { data: quotaRow } = await svc
    .from("live_usage_quotas")
    .select("session_count, reconnect_count, estimated_seconds")
    .eq("user_id", user.id)
    .eq("usage_date", usageDate)
    .maybeSingle();
  const q = (quotaRow ?? { session_count: 0, reconnect_count: 0, estimated_seconds: 0 }) as {
    session_count?: number; reconnect_count?: number; estimated_seconds?: number;
  };
  const sessionsUsed = Number(q.session_count ?? 0);
  const reconnectsUsed = Number(q.reconnect_count ?? 0);
  const secondsUsed = Number(q.estimated_seconds ?? 0);
  const freeReconnect = isReconnect && sessionsUsed > 0 && reconnectsUsed < sessionsUsed * 2;
  if (!freeReconnect && (sessionsUsed >= limits.sessions || secondsUsed >= limits.seconds)) {
    return NextResponse.json(
      {
        error: "LIVE_QUOTA_EXCEEDED",
        code: "LIVE_QUOTA_EXCEEDED",
        message: "今日实时语音通话体验次数已用完，已为您保留全部当前草案，请使用文字或语音输入按钮继续完成",
        quota: { sessionsUsed, dailyLimit: limits.sessions, secondsUsed, secondsLimit: limits.seconds },
      },
      { status: 429 },
    );
  }

  const apiKey = process.env.GEMINI_API_KEY ?? "";
  if (!apiKey || apiKey === "mock") {
    return NextResponse.json(
      { error: "LIVE_NOT_CONFIGURED", message: "实时语音服务未配置，请稍后再试" },
      { status: 503 },
    );
  }

  const body = bodyEarly;
  const model = resolveLiveModelName(process.env.GEMINI_LIVE_MODEL);
  const contextSummary = scrubPiiForModel(composeLiveSessionContext({ mode: body.mode, draftSnapshot: body.draftSnapshot }));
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
    // 模块8 铸领成功后持久化计数（重连免扣只记 reconnect_count；估时每令牌 +60s）
    await svc
      .from("live_usage_quotas")
      .upsert(
        {
          user_id: user.id,
          usage_date: usageDate,
          session_count: sessionsUsed + (freeReconnect ? 0 : 1),
          reconnect_count: reconnectsUsed + (freeReconnect ? 1 : 0),
          estimated_seconds: secondsUsed + ESTIMATED_SECONDS_PER_TOKEN,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,usage_date" },
      )
      .then(() => {}, () => {});
    return NextResponse.json({
      token: token.name,
      model,
      apiVersion: API_VERSION,
      expireTime: token.expireTime ?? expireTime,
      newSessionExpireTime: token.newSessionExpireTime ?? newSessionExpireTime,
      quota: {
        sessionsUsed: sessionsUsed + (freeReconnect ? 0 : 1),
        dailyLimit: limits.sessions,
        secondsUsed: secondsUsed + ESTIMATED_SECONDS_PER_TOKEN,
        secondsLimit: limits.seconds,
        freeReconnect,
      },
    });
  } catch {
    return NextResponse.json(
      { error: "LIVE_TOKEN_FAILED", message: "实时会话令牌签发失败，请稍后再试" },
      { status: 502 },
    );
  }
});
