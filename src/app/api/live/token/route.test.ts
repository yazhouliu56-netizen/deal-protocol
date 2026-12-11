// @vitest-environment node
/**
 * 7A /api/live/token 考卷：未登录 401（withAuth 测试替身）、限流 429、
 * 约束注入（uses=1/AUDIO/NON_BLOCKING 工具/系统提示锁定）、绝不下发长效 Key、降级错误码。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  rateAllowed: true,
  failCreate: false,
  createCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/api-auth", () => ({
  // 测试替身：无 x-test-user 头即 401（与真实 withAuth 的未登录语义同构）
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => Promise<unknown>) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) {
        return {
          status: 401,
          json: async () => ({ error: "Unauthorized" }),
        };
      }
      return fn(req, { id: uid }, ...rest);
    },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () =>
    state.rateAllowed
      ? { allowed: true, remaining: 4, resetAt: 0 }
      : { allowed: false, remaining: 0, resetAt: Date.now() + 60000 },
  rateLimitResponse: () => ({
    status: 429,
    json: async () => ({ error: "请求过于频繁，请稍后再试" }),
  }),
}));

vi.mock("@google/genai", () => ({
  Modality: { AUDIO: "AUDIO", TEXT: "TEXT" },
  GoogleGenAI: class FakeGoogleGenAI {
    authTokens = {
      create: async (params: { config: Record<string, unknown> }) => {
        state.createCalls.push(params.config);
        if (state.failCreate) throw new Error("upstream exploded with secret internals");
        return {
          name: "auth_tokens/fake-ephemeral-token",
          expireTime: "2026-12-11T12:15:00Z",
          newSessionExpireTime: "2026-12-11T12:01:00Z",
        };
      },
    };
  },
}));

import { POST } from "./route";

const handler = POST as unknown as (
  req: Request,
) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;

const savedKey = process.env.GEMINI_API_KEY;
const savedModel = process.env.GEMINI_LIVE_MODEL;
function setEnv(k: string, v: string | undefined) {
  if (v === undefined) delete (process.env as Record<string, string>)[k];
  else (process.env as Record<string, string>)[k] = v;
}

function call(body: unknown, userId: string | null = "user-1") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (userId) headers["x-test-user"] = userId;
  return handler(
    new Request("http://localhost/api/live/token", {
      method: "POST",
      headers,
      body: JSON.stringify(body ?? {}),
    }),
  );
}

beforeEach(() => {
  state.rateAllowed = true;
  state.failCreate = false;
  state.createCalls = [];
  setEnv("GEMINI_API_KEY", "test-server-key-must-never-leak");
  setEnv("GEMINI_LIVE_MODEL", undefined);
});
afterEach(() => {
  setEnv("GEMINI_API_KEY", savedKey);
  setEnv("GEMINI_LIVE_MODEL", savedModel);
});

describe("POST /api/live/token", () => {
  it("未登录 401 且不调用签发", async () => {
    const res = await call({}, null);
    expect(res.status).toBe(401);
    expect(state.createCalls).toHaveLength(0);
  });

  it("限流 429 且不调用签发", async () => {
    state.rateAllowed = false;
    const res = await call({});
    expect(res.status).toBe(429);
    expect(state.createCalls).toHaveLength(0);
  });

  it("成功：短期令牌 + 锁定约束（uses=1/AUDIO/转写/NON_BLOCKING 工具/系统提示），且响应不含长效 Key", async () => {
    const res = await handler(
      new Request("http://localhost/api/live/token", {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "user-1" },
        body: JSON.stringify({
          mode: "demander",
          draftSnapshot: { category: "同城跑腿", budgetYuan: 40, evil: "inject-me-not" },
        }),
      }),
    );
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("test-server-key-must-never-leak");
    expect(text).not.toContain("inject-me-not");
    const j = JSON.parse(text) as { token: string; model: string; apiVersion: string };
    expect(j.token).toBe("auth_tokens/fake-ephemeral-token");
    expect(j.model).toBe("gemini-4-live");
    expect(j.apiVersion).toBe("v1alpha");

    expect(state.createCalls).toHaveLength(1);
    const cfg = state.createCalls[0];
    expect(cfg.uses).toBe(1);
    expect(typeof cfg.expireTime).toBe("string");
    expect(typeof cfg.newSessionExpireTime).toBe("string");
    const constraints = cfg.liveConnectConstraints as {
      model: string;
      config: {
        responseModalities: string[];
        inputAudioTranscription?: unknown;
        outputAudioTranscription?: unknown;
        systemInstruction: string;
        tools: Array<{ functionDeclarations: Array<{ name: string; behavior: string }> }>;
      };
    };
    expect(constraints.model).toBe("gemini-4-live");
    expect(constraints.config.responseModalities).toEqual(["AUDIO"]);
    expect(constraints.config.inputAudioTranscription).toEqual({});
    expect(constraints.config.outputAudioTranscription).toEqual({});
    expect(constraints.config.systemInstruction).toContain("智能交易经纪人");
    expect(constraints.config.systemInstruction).toContain("同城跑腿");
    const names = constraints.config.tools[0].functionDeclarations.map((d) => d.name).sort();
    expect(names).toEqual([
      "patch_contract_draft",
      "patch_negotiation_draft",
      "set_guided_widgets",
      "suggest_camera_inspection",
    ]);
    for (const d of constraints.config.tools[0].functionDeclarations) {
      expect(d.behavior).toBe("NON_BLOCKING");
    }
  });

  it("7B negotiate 模式：系统提示含微调协商上下文且白名单外字段不透传", async () => {
    const res = await call({
      mode: "negotiate",
      draftSnapshot: { category: "装修合同", budgetYuan: 5000, apiKey: "never-leak-me" },
    });
    expect(res.status).toBe(200);
    const cfg = state.createCalls[state.createCalls.length - 1];
    const constraints = cfg.liveConnectConstraints as { config: { systemInstruction: string } };
    expect(constraints.config.systemInstruction).toContain("微调协商");
    expect(constraints.config.systemInstruction).toContain("装修合同");
    expect(constraints.config.systemInstruction).not.toContain("never-leak-me");
  });

  it("GEMINI_LIVE_MODEL 环境变量覆盖默认模型", async () => {
    setEnv("GEMINI_LIVE_MODEL", "gemini-3.8-live");
    const res = await call({});
    expect(res.status).toBe(200);
    const j = (await res.json()) as { model: string };
    expect(j.model).toBe("gemini-3.8-live");
  });

  it("无 Key → 503 LIVE_NOT_CONFIGURED；签发异常 → 502 不泄内部细节", async () => {
    setEnv("GEMINI_API_KEY", "");
    const noKey = await call({});
    expect(noKey.status).toBe(503);
    expect(((await noKey.json()) as { error: string }).error).toBe("LIVE_NOT_CONFIGURED");

    setEnv("GEMINI_API_KEY", "test-server-key-must-never-leak");
    state.failCreate = true;
    const failed = await call({});
    expect(failed.status).toBe(502);
    const bodyText = JSON.stringify(await failed.json());
    expect(bodyText).toContain("LIVE_TOKEN_FAILED");
    expect(bodyText).not.toContain("upstream exploded");
    expect(bodyText).not.toContain("test-server-key");
  });
});
