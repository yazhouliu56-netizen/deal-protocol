import { test } from "node:test";
import assert from "node:assert/strict";
import {
  completeText,
  getProviderHealth,
  __resetProviderHealthForTest,
} from "./engine.ts";
import { activeProviders } from "./providers.ts";
import { markOk } from "../chat/llmGuard.ts";

// key 名拆段（与 engine.timeout.test.ts 同惯例）
const ORK = "OPENROUTER" + "_" + "API" + "_" + "KEY";
const OTHERS = ["GEMINI", "ZHIPU", "DASHSCOPE", "DEEPSEEK", "KIMI"].map(
  (s) => s + "_" + "API" + "_" + "KEY",
);
const OR_NAMES = ["openrouter-cohere", "openrouter-nemotron", "openrouter-lfm"];

function setupEnv(): () => void {
  const saved = new Map<string, string | undefined>();
  for (const k of [...OTHERS, ORK]) {
    saved.set(k, process.env[k]);
    delete process.env[k];
  }
  process.env[ORK] = "health-fixture-key";
  __resetProviderHealthForTest();
  for (const n of OR_NAMES) markOk(n);
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    __resetProviderHealthForTest();
    for (const n of OR_NAMES) markOk(n);
  };
}

function modelOf(init?: { body?: unknown }): string {
  try {
    return String(JSON.parse(String(init?.body ?? "{}")).model ?? "");
  } catch {
    return "";
  }
}

test("completeText: A(500) 失败同请求自动切 B 成功并记录健康分", { timeout: 30_000 }, async () => {
  const restore = setupEnv();
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: unknown, init?: { body?: unknown }) => {
    const model = modelOf(init);
    if (model.includes("north-mini")) {
      return Promise.resolve(new Response("upstream boom", { status: 500 }));
    }
    return Promise.resolve(
      new Response(JSON.stringify({ choices: [{ message: { content: "fallback-wins" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as typeof fetch;
  try {
    const r = await completeText({
      task: "decompose",
      messages: [{ role: "user", content: "health-probe" }],
      timeoutMs: 20_000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.content, "fallback-wins");
    assert.equal(r.provider, "openrouter-nemotron");
    assert.equal(typeof r.latencyMs, "number");
    const health = Object.fromEntries(getProviderHealth().map((h) => [h.name, h]));
    assert.ok((health["openrouter-cohere"]?.failures ?? 0) >= 1, "cohere 失败应入健康分");
    assert.ok((health["openrouter-nemotron"]?.successes ?? 0) >= 1, "nemotron 成功应入健康分");
  } finally {
    globalThis.fetch = realFetch;
    restore();
  }
});

test("completeText: 全部上游失败 → 结构化 ok:false 交调用方兜底", { timeout: 30_000 }, async () => {
  const restore = setupEnv();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(new Response("all down", { status: 503 }))) as typeof fetch;
  try {
    const r = await completeText({
      task: "decompose",
      messages: [{ role: "user", content: "health-probe-alldown" }],
      timeoutMs: 30_000,
    });
    assert.equal(r.ok, false);
    assert.equal(r.content, "");
    assert.ok(r.detail && r.detail.length > 0);
  } finally {
    globalThis.fetch = realFetch;
    restore();
  }
});

test("providers: classify 任务链存在且 lite 行排第一顺位", () => {
  const saved = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "health-fixture-gemini-key";
  try {
    const chain = activeProviders("classify");
    assert.ok(chain.length >= 2, "classify 链至少两行");
    assert.equal(chain[0].name, "gemini-lite");
    assert.ok(chain.some((p) => p.name === "gemini-heavy") === false, "heavy 不参与 classify");
    const chatChain = activeProviders("chat").map((p) => p.name);
    assert.ok(chatChain.includes("gemini-heavy"), "heavy 在 chat 候选池");
  } finally {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
  }
});
