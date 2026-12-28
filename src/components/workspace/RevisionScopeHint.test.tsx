// @vitest-environment jsdom
/** 第5刀退回范围提示考卷：第2次起显示温和建议、第1次不显示、非纯线上不显示（均不阻断提交）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import RevisionScopeHint, { RevisionScopeAdviceNote } from "./RevisionScopeHint";

function stubEvidence(j: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => j })),
  );
}

async function mount(props: { comment: string; scopeSummary?: string }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <RevisionScopeHint contractId="c1" comment={props.comment} scopeSummary={props.scopeSummary} />,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("RevisionScopeHint", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("第2次退回 + 新增类诉求：显示疑似超范围温和提示且不阻断（仅文本）", async () => {
    stubEvidence({ isRemote: true, revisionsUsed: 1 });
    const h = await mount({ comment: "顺便再加一间主卧精细打扫", scopeSummary: "客厅保洁" });
    const el = h.container.querySelector("[data-testid='revision-scope-hint']");
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain("第2次免费修改");
    expect(el?.textContent).toContain("疑似新增需求");
    expect(el?.textContent).toContain("不影响你正常退回");
    h.unmount();
  });

  it("第1次退回（used=0）不显示；非纯线上单不显示", async () => {
    stubEvidence({ isRemote: true, revisionsUsed: 0 });
    const h1 = await mount({ comment: "顺便再加一间", scopeSummary: "保洁" });
    expect(h1.container.querySelector("[data-testid='revision-scope-hint']")).toBeNull();
    h1.unmount();

    stubEvidence({ isRemote: false, revisionsUsed: 2 });
    const h2 = await mount({ comment: "还没修好", scopeSummary: "维修" });
    expect(h2.container.querySelector("[data-testid='revision-scope-hint']")).toBeNull();
    h2.unmount();
  });

  it("服务方留痕条：展示上次建议档，无建议时零渲染", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <RevisionScopeAdviceNote
          advice={{ label: "常规契约内微调", rationale: ["原范围未修好"], round: 2 }}
        />,
      );
    });
    expect(container.querySelector("[data-testid='revision-scope-advice-note']")?.textContent).toContain("常规契约内微调");
    act(() => {
      root.render(<RevisionScopeAdviceNote advice={null} />);
    });
    expect(container.querySelector("[data-testid='revision-scope-advice-note']")).toBeNull();
    act(() => root.unmount());
    container.remove();
  });
});
