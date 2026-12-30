import { test } from "node:test";
import assert from "node:assert/strict";
import { activeProviders, allProviders, extraBodyFor } from "./providers.ts";

const ALL: Array<[string, string | undefined]> = [
  ["GEMINI_API_KEY", undefined],
  ["ZHIPU_API_KEY", undefined],
  ["DASHSCOPE_API_KEY", undefined],
  ["OPENROUTER_API_KEY", undefined],
  ["DEEPSEEK_API_KEY", undefined],
  ["KIMI_API_KEY", undefined],
  ["MOONSHOT_API_KEY", undefined],
  ["DEEPSEEK_BASE_URL", undefined],
];

/** 全量声明 env 变量，隔离真实进程环境。 */
function withEnv(env: Array<[string, string | undefined]>, fn: () => void) {
  const wanted = new Map(env);
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of ALL) {
    const target = wanted.has(k) ? wanted.get(k) : v;
    saved.set(k, process.env[k]);
    if (target === undefined) delete process.env[k];
    else process.env[k] = target;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("allProviders declares the ten rows (groq removed; +gemini-lite decompose 2026-09-06; openrouter×3 free rotation 2026-09-07; +gemini-heavy chat/judge 3A)", () => {
  assert.deepEqual(
    allProviders().map((p) => p.name).sort(),
    ["deepseek", "gemini", "gemini-heavy", "gemini-lite", "kimi", "openrouter-cohere", "openrouter-lfm", "openrouter-nemotron", "qwen", "zhipu"]
  );
});

test("chat ordering: gemini 0 = gemini-heavy 0 < zhipu 1 < qwen 2 < deepseek 4 < kimi 5 < openrouter×2 99 (rank order; 4A: lfm 移出 chat)", () => {
  const names = allProviders()
    .filter((p) => p.tasks.includes("chat"))
    .sort((a, b) => (a.ordering.chat ?? 99) - (b.ordering.chat ?? 99))
    .map((p) => p.name);
  assert.deepEqual(names, ["gemini", "gemini-heavy", "zhipu", "qwen", "deepseek", "kimi", "openrouter-cohere", "openrouter-nemotron"]);
});

test("4A matrix cleanup: outdated aliases retired, 2.6B free model classify-only, excluded from judge chain", () => {
  const byName = new Map(allProviders().map((p) => [p.name, p]));
  assert.equal(byName.get("qwen")?.model, "qwen3-30b-a3b-instruct-2507");
  assert.equal(byName.get("kimi")?.model, "kimi-k2-0905");
  const lfm = byName.get("openrouter-lfm");
  assert.deepEqual(lfm?.tasks, ["classify"]);
  assert.equal(lfm?.supportsJsonMode, false);
  assert.ok(!allProviders().some((p) => p.model === "qwen-plus" || p.model === "moonshot-v1-32k" || p.model === "gemini-1.5-flash"));
  withEnv([["OPENROUTER_API_KEY", "demo-key-or"]], () => {
    assert.ok(!activeProviders("judge").some((p) => p.name === "openrouter-lfm"));
    assert.deepEqual(activeProviders("classify").map((p) => p.name), ["openrouter-cohere", "openrouter-nemotron", "openrouter-lfm"]);
  });
});

test("voice-intent ordering: zhipu first, openrouter last", () => {
  const names = allProviders()
    .filter((p) => p.tasks.includes("voice-intent"))
    .sort((a, b) => (a.ordering["voice-intent"] ?? 99) - (b.ordering["voice-intent"] ?? 99))
    .map((p) => p.name);
  assert.equal(names[0], "zhipu");
  assert.equal(names[names.length - 1], "openrouter-nemotron");
});

test("activeProviders skips providers without a key", () => {
  withEnv(
    [
      ["ZHIPU_API_KEY", "demo-key-zhipu"],
      ["OPENROUTER_API_KEY", "demo-key-or"],
    ],
    () => {
      const chain = activeProviders("chat").map((p) => p.name);
      assert.deepEqual(chain, ["zhipu", "openrouter-cohere", "openrouter-nemotron"]);
    }
  );
});

test("activeProviders order follows per-task ordering", () => {
  withEnv(
    [
      ["GEMINI_API_KEY", "demo-key-gemini"],
      ["ZHIPU_API_KEY", "demo-key-zhipu"],
      ["DASHSCOPE_API_KEY", "demo-key-qwen"],
      ["DEEPSEEK_API_KEY", "demo-key-ds"],
      ["KIMI_API_KEY", "demo-key-kimi"],
      ["OPENROUTER_API_KEY", "demo-key-or"],
    ],
    () => {
      assert.deepEqual(activeProviders("chat").map((p) => p.name), [
        "gemini",
        "gemini-heavy",
        "zhipu",
        "qwen",
        "deepseek",
        "kimi",
        "openrouter-cohere",
        "openrouter-nemotron",
      ]);
      assert.deepEqual(activeProviders("voice-intent").map((p) => p.name), [
        "zhipu",
        "gemini",
        "gemini-lite",
        "openrouter-cohere",
        "openrouter-nemotron",
      ]);
    }
  );
});

test("qwen does not join voice-intent", () => {
  withEnv(
    [
      ["GEMINI_API_KEY", "demo-key-gemini"],
      ["ZHIPU_API_KEY", "demo-key-zhipu"],
      ["DASHSCOPE_API_KEY", "demo-key-qwen"],
    ],
    () => {
      const names = activeProviders("voice-intent").map((p) => p.name);
      assert.ok(!names.includes("qwen"));
    }
  );
});

test("structured tasks: cluster/diagnose lead zhipu>gemini; decompose leads zhipu>gemini-lite, no gemini-flash", () => {
  withEnv(
    [
      ["GEMINI_API_KEY", "demo-key-gemini"],
      ["ZHIPU_API_KEY", "demo-key-zhipu"],
      ["DASHSCOPE_API_KEY", "demo-key-qwen"],
      ["OPENROUTER_API_KEY", "demo-key-or"],
    ],
    () => {
      for (const task of ["cluster", "diagnose"] as const) {
        const names = activeProviders(task).map((p) => p.name);
        assert.equal(names[0], "zhipu", `${task} leads with zhipu`);
        assert.equal(names[1], "gemini", `${task} second is gemini`);
        assert.ok(!names.includes("qwen"), `${task} excludes qwen`);
      }
      {
        const names = activeProviders("decompose").map((p) => p.name);
        assert.deepEqual(names, ["zhipu", "gemini-lite", "openrouter-cohere", "openrouter-nemotron"]);
      }
    }
  );
});

test("extraBodyFor returns zhipu thinking-disable, nothing for others", () => {
  assert.deepEqual(extraBodyFor("zhipu"), { thinking: { type: "disabled" } });
  assert.deepEqual(extraBodyFor("gemini"), {});
  assert.deepEqual(extraBodyFor("nope"), {});
});

test("deepseek/kimi are chat-only (task isolation, not in small-model tasks)", () => {
  withEnv(
    [
      ["DEEPSEEK_API_KEY", "demo-key-ds"],
      ["KIMI_API_KEY", "demo-key-kimi"],
    ],
    () => {
      assert.deepEqual(activeProviders("chat").map((p) => p.name).sort(), ["deepseek", "kimi"]);
      assert.equal(activeProviders("voice-intent").length, 0);
      assert.equal(activeProviders("cluster").length, 0);
      assert.equal(activeProviders("decompose").length, 0);
      assert.equal(activeProviders("diagnose").length, 0);
      assert.equal(activeProviders("judge").length, 0);
    },
  );
});

