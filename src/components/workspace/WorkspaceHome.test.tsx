// @vitest-environment jsdom
/** 第6刀考卷：ProviderView 按需 dynamic 懒加载——需求方视图首屏不渲染（不下载）服务方大厅。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const viewState = vi.hoisted(() => ({ view: "demander" as string }));

vi.mock("@/components/workspace/WorkspaceNav", () => ({
  useWorkspaceView: () => ({ view: viewState.view }),
}));
vi.mock("@/components/workspace/DemanderView", () => ({
  default: () => <div data-testid="demander-view-stub" />,
}));
vi.mock("@/components/workspace/ProviderView", () => ({
  default: () => <div data-testid="provider-view-stub" />,
}));

import WorkspaceHome from "./WorkspaceHome";

function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<WorkspaceHome capsulePrices={{}} />);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("WorkspaceHome 双视图懒加载（第6刀）", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    viewState.view = "demander";
  });

  it("需求方视图：只渲染 DemanderView，ProviderView 不进入渲染树", async () => {
    viewState.view = "demander";
    const h = mount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(h.container.querySelector("[data-testid='demander-view-stub']")).not.toBeNull();
    expect(h.container.querySelector("[data-testid='provider-view-stub']")).toBeNull();
    h.unmount();
  });

  it("服务方视图：切到 provider 后懒加载 ProviderView 并呈现", async () => {
    viewState.view = "provider";
    const h = mount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(h.container.querySelector("[data-testid='provider-view-stub']")).not.toBeNull();
    h.unmount();
  });
});
