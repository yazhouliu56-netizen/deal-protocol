// @vitest-environment jsdom
/** 6 批 GuidedWidget 考卷：白名单映射、非法回落、toggle/number_step 回送口径。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GuidedField } from "@/base/order/publish-draft";
import GuidedWidget from "./GuidedWidget";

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

const base: GuidedField = {
  key: "k",
  question: "是什么物品？",
  options: ["普通物品", "易碎品"],
  required: true,
  value: "",
};

function clickBtn(c: HTMLElement, label: string) {
  const b = [...c.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`button not found: ${label}`);
  act(() => {
    (b as HTMLButtonElement).click();
  });
}

describe("GuidedWidget", () => {
  it("chips：点选以统一口径回送", () => {
    const onAnswer = vi.fn();
    const c = mount(<GuidedWidget field={{ ...base, widget: "chips" }} onAnswer={onAnswer} />);
    clickBtn(c, "易碎品");
    expect(onAnswer).toHaveBeenCalledWith("物品：易碎品");
  });

  it("toggle：双态分段（包工包料示例）", () => {
    const onAnswer = vi.fn();
    const c = mount(
      <GuidedWidget
        field={{ ...base, question: "耗材谁准备？", options: ["技师自带耗材", "自己准备"], widget: "toggle" }}
        onAnswer={onAnswer}
      />,
    );
    clickBtn(c, "自己准备");
    expect(onAnswer).toHaveBeenCalledWith("耗材：自己准备");
  });

  it("8A 非法微件类型回落为卡内真输入框（不渲染注入内容；回车即答）", () => {
    const onAnswer = vi.fn();
    const evil = { ...base, options: [], widget: "<img src=x onerror=alert(1)>" as never };
    const c = mount(<GuidedWidget field={evil} onAnswer={onAnswer} />);
    expect(c.querySelector("img")).toBeNull();
    expect(c.textContent).not.toContain("在下方直接打字或语音回答这题");
    const input = c.querySelector("input") as HTMLInputElement;
    expect(input).toBeTruthy();
    act(() => {
      // React 受控输入：用原生 setter + input 事件触发 onChange
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setter) throw new Error("value setter unavailable");
      setter.call(input, "手工填写的地址");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onAnswer).toHaveBeenCalledWith("物品：手工填写的地址");
  });

  it("8C chips 声明但选项为空 → 强制真输入框（绝不空白卡）", () => {
    const onAnswer = vi.fn();
    const c = mount(
      <GuidedWidget
        field={{ ...base, question: "请提供详细地址（小区/门牌号）", options: [], required: true, value: "", widget: "chips" }}
        onAnswer={onAnswer}
      />,
    );
    const input = c.querySelector("[data-widget='text'] input") as HTMLInputElement | null;
    expect(input).toBeTruthy();
    expect(input?.getAttribute("aria-label")).toBe("请提供详细地址（小区/门牌号）");
  });

  it("8A toggle 真选中态（aria-pressed）", () => {
    const onAnswer = vi.fn();
    const c = mount(
      <GuidedWidget
        field={{ ...base, question: "耗材谁准备？", options: ["技师自带耗材", "自己准备"], widget: "toggle" }}
        onAnswer={onAnswer}
      />,
    );
    clickBtn(c, "技师自带耗材");
    const btn = [...c.querySelectorAll("button")].find((b) => b.textContent?.trim() === "技师自带耗材")!;
    expect(btn.getAttribute("aria-pressed")).toBe("true");
  });

  it("number_step：步进后确认回送数字", () => {
    const onAnswer = vi.fn();
    const c = mount(
      <GuidedWidget field={{ ...base, question: "面积多大？", options: [], widget: "number_step" }} onAnswer={onAnswer} />,
    );
    clickBtn(c, "＋");
    clickBtn(c, "＋");
    clickBtn(c, "确认");
    expect(onAnswer).toHaveBeenCalledWith("面积：2");
  });

  it("第2A刀 multiple：预设多选可切换、自定义叠加不互顶，确认才回送拼接值", () => {
    const onAnswer = vi.fn();
    const field: GuidedField = {
      key: "home_rules", question: "居家禁忌", required: false, value: "", widget: "chips", multiple: true,
      options: ["优先同性别服务者", "家中有宠物", "不接受推销"],
    };
    const c = mount(<GuidedWidget field={field} onAnswer={onAnswer} />);
    clickBtn(c, "优先同性别服务者");
    clickBtn(c, "家中有宠物");
    clickBtn(c, "优先同性别服务者"); // 再次点击取消勾选
    const input = c.querySelector('input[aria-label="自定义补充：居家禁忌"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "怕油漆味");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    clickBtn(c, "加入自定义");
    expect(onAnswer).not.toHaveBeenCalled();
    clickBtn(c, "确认多选");
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith("居家禁忌：家中有宠物；怕油漆味");
  });

  it("已有值时只显示已确认、无可点按钮", () => {
    const onAnswer = vi.fn();
    const c = mount(<GuidedWidget field={{ ...base, value: "易碎品", widget: "chips" }} onAnswer={onAnswer} />);
    expect(c.textContent).toContain("已确认：易碎品");
    expect(c.querySelectorAll("button").length).toBe(0);
  });
});
