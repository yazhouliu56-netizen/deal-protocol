// @vitest-environment jsdom
/** 4A ConfirmDialog 考卷：渲染门 + 确认/取消回调 + 关闭态零渲染。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import ConfirmDialog from "./ConfirmDialog";

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];

function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(el);
  });
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
});

describe("ConfirmDialog 站内二次确认", () => {
  it("关闭时零渲染", () => {
    const c = mount(
      <ConfirmDialog open={false} title="确认付款" confirmLabel="确认付款" onConfirm={() => {}} onCancel={() => {}} />,
    );
    expect(c.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
  });

  it("打开时渲染标题/正文/双按钮；点确认触发回调", () => {
    const onConfirm = vi.fn();
    const c = mount(
      <ConfirmDialog
        open
        title="全款担保托管付款"
        body={<p>全款 ¥200，资金由平台担保保管</p>}
        confirmLabel="确认全款担保托管"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    const dialog = c.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("全款担保托管付款");
    expect(dialog!.textContent).toContain("¥200");
    act(() => {
      c.querySelector<HTMLButtonElement>('[data-action="confirm-dialog-confirm"]')!.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("点取消触发取消回调；危险态确认钮为红色系", () => {
    const onCancel = vi.fn();
    const c = mount(
      <ConfirmDialog
        open
        danger
        title="拒绝微调并作废协议"
        body="需求将重新回到大厅"
        confirmLabel="确认拒绝并作废"
        onConfirm={() => {}}
        onCancel={onCancel}
      />,
    );
    const confirmBtn = c.querySelector<HTMLButtonElement>('[data-action="confirm-dialog-confirm"]')!;
    expect(confirmBtn.className).toContain("bg-red-600");
    act(() => {
      c.querySelector<HTMLButtonElement>('[data-action="confirm-dialog-cancel"]')!.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
