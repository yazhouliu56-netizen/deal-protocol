// @vitest-environment jsdom
/** 第2-3B刀无犯罪证明卡考卷：核验徽标、上传提交、防连点与待复核原因回显。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PoliceClearanceCard from "./PoliceClearanceCard";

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
    await new Promise((r) => setTimeout(r, 10));
  });
}

async function selectFile() {
  const input = container.querySelector('[data-testid="police-clearance-file"]') as HTMLInputElement;
  const file = new File(["fake-cert-bytes"], "police.png", { type: "image/png" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}

describe("PoliceClearanceCard", () => {
  it("GET 已核验时展示通过徽标与有效期", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({
      ok: true, verified: true, expiresAt: "2027-06-01T00:00:00.000Z", qualificationRef: "AI_VERIFIED", lastAttempt: null,
    })));
    mount(<PoliceClearanceCard />);
    await flush();
    const badge = container.querySelector('[data-testid="police-clearance-badge"]');
    expect(badge?.textContent).toContain("已 AI 核验通过");
    expect(badge?.textContent).toContain("2027");
  });

  it("上传证明提交：防连点只发一次，待复核原因回显", async () => {
    let resolvePost: ((v: unknown) => void) | null = null;
    let postCalls = 0;
    const fetchMock = vi.fn((_url: unknown, init?: { body?: string }) => {
      if (!init?.body) {
        return Promise.resolve(jsonRes({ ok: true, verified: false, expiresAt: null, qualificationRef: null, lastAttempt: null }));
      }
      postCalls += 1;
      return new Promise((resolve) => { resolvePost = resolve; });
    });
    vi.stubGlobal("fetch", fetchMock);
    mount(<PoliceClearanceCard />);
    await flush();
    await selectFile();

    await act(async () => {
      (container.querySelector('[data-testid="police-clearance-submit"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="police-clearance-submit"]') as HTMLButtonElement).click();
    });
    expect(postCalls).toBe(1);

    await act(async () => {
      resolvePost?.(jsonRes({ ok: true, status: "pending_review", verified: false, reasons: ["未能确认官方公章或标识，请上传带公章的清晰截图"] }));
      await Promise.resolve();
    });
    await flush();
    const result = container.querySelector('[data-testid="police-clearance-result"]');
    expect(result?.textContent).toContain("待复核");
    expect(result?.textContent).toContain("公章");
  });
});
