// @vitest-environment jsdom
/** 第2-3A刀考核卡考卷：红线答题提交、共情面试 3 轮互动与防连点。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OnboardingExamsCard from "./OnboardingExamsCard";

const GET_PAYLOAD = {
  questions: [
    { id: "q1", topic: "禁垫资", question: "题目一", options: ["甲", "乙", "丙"] },
    { id: "q2", topic: "禁私联", question: "题目二", options: ["甲", "乙", "丙"] },
  ],
  openingLine: "老人首句：你们年轻人做事，我怕花冤枉钱。",
  qualifications: {
    redline_quiz: { passed: false, verified: false, qualificationRef: null, expiresAt: null },
    empathy_interview: { passed: false, verified: false, qualificationRef: null, expiresAt: null },
  },
};

function jsonRes(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload };
}

let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

function mount(ui: React.ReactNode) {
  const root = createRoot(container);
  act(() => { root.render(ui); });
  return root;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setTextarea(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("OnboardingExamsCard", () => {
  it("红线必考：选答提交服务端判分并展示通过回执", async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      if (!init?.body) return jsonRes(GET_PAYLOAD);
      const body = JSON.parse(init.body) as { action?: string; answers?: number[] };
      if (body.action === "submit_redline_quiz") {
        const passed = JSON.stringify(body.answers) === JSON.stringify([0, 1]);
        return jsonRes({ ok: true, passed, correctCount: passed ? 2 : 1, total: 2, wrong: passed ? [] : [{ id: "q2", explanation: "解析二" }] });
      }
      return jsonRes({});
    });
    vi.stubGlobal("fetch", fetchMock);
    mount(<OnboardingExamsCard />);
    await flush();

    expect(container.textContent).toContain("5 题红线必考");
    expect(container.textContent).toContain("老人首句");
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-option-q1-0"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="onboarding-option-q2-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-quiz-submit"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.querySelector('[data-testid="onboarding-quiz-result"]')?.textContent).toContain("通过");
    expect(container.querySelector('[data-testid="onboarding-redline-badge"]')?.textContent).toContain("已通过");
  });

  it("共情面试：3 轮互动防连点，第三轮后展示评分反馈", async () => {
    let replyCalls = 0;
    let evaluateCalls = 0;
    let resolveFirstReply: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn((_url: unknown, init?: { body?: string }) => {
      if (!init?.body) return Promise.resolve(jsonRes(GET_PAYLOAD));
      const body = JSON.parse(init.body) as { action?: string };
      if (body.action === "empathy_reply") {
        replyCalls += 1;
        if (replyCalls === 1) {
          return new Promise((resolve) => { resolveFirstReply = resolve; });
        }
        return Promise.resolve(jsonRes({ ok: true, seniorReply: "AI 老人追问一句" }));
      }
      if (body.action === "empathy_evaluate") {
        evaluateCalls += 1;
        return Promise.resolve(jsonRes({
          ok: true, passed: true, score: 88, aiGraded: true, violations: [],
          dimensions: { patienceEmpathy: 23, nonMedicalBoundary: 22, antiBypassAndAdvance: 22, emergencyCommunication: 21 },
        }));
      }
      return Promise.resolve(jsonRes({}));
    });
    vi.stubGlobal("fetch", fetchMock);
    mount(<OnboardingExamsCard />);
    await flush();

    const sendReply = async (text: string) => {
      const input = container.querySelector('[data-testid="onboarding-empathy-input"]') as HTMLTextAreaElement;
      setTextarea(input, text);
      await act(async () => {
        (container.querySelector('[data-testid="onboarding-empathy-send"]') as HTMLButtonElement).click();
      });
    };

    await sendReply("回复一：您慢慢说");
    // 防连点：首轮请求未返时连点仍只发一次
    await act(async () => {
      (container.querySelector('[data-testid="onboarding-empathy-send"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="onboarding-empathy-send"]') as HTMLButtonElement).click();
    });
    expect(replyCalls).toBe(1);
    await act(async () => {
      resolveFirstReply?.(jsonRes({ ok: true, seniorReply: "AI 老人首轮回复" }));
      await Promise.resolve();
    });
    await flush();
    expect(container.textContent).toContain("AI 老人首轮回复");

    await sendReply("回复二：我不能代劳分药");
    await flush();
    expect(replyCalls).toBe(2);

    await sendReply("回复三：跌倒我先打120");
    await flush();
    expect(evaluateCalls).toBe(1);
    expect(container.querySelector('[data-testid="onboarding-empathy-result"]')?.textContent).toContain("88");
    expect(container.querySelector('[data-testid="onboarding-empathy-badge"]')?.textContent).toContain("已通过");
  });
});
