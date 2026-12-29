// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Inbox } from "lucide-react";
import DuoEmpty from "./DuoEmpty";
import HelpPage from "@/app/help/page";

describe("批14 DuoEmpty 空状态组件", () => {
  it("图标版：渲染描述、行动键与透传 testid", () => {
    const html = renderToStaticMarkup(
      <DuoEmpty
        icon={Inbox}
        title="暂无需求"
        desc="还没有发布过需求，先在上方发一单试试。"
        action="发布第一笔需求"
        onAction={() => {}}
        testId="demands-empty"
        launchTestId="demands-empty-action"
      />,
    );
    expect(html).toContain('data-testid="demands-empty"');
    expect(html).toContain('data-testid="demands-empty-action"');
    expect(html).toContain("还没有发布过需求");
    expect(html).toContain("发布第一笔需求");
    expect(html).toContain("<svg");
  });

  it("吉祥物回落版：旧签名（mascot）仍可用", () => {
    const html = renderToStaticMarkup(
      <DuoEmpty
        mascot="beast-empty"
        desc="暂时还没有服务方报价，等待师傅提交中…"
        action="知道了"
        onAction={() => {}}
        testId="quotes-empty"
        launchTestId="quotes-empty-action"
      />,
    );
    expect(html).toContain("暂时还没有服务方报价");
  });
});

describe("批14 帮助中心 /help 渲染", () => {
  it("五段规则齐全：担保/诚意金/整改和解/抽佣提现/SOS", () => {
    const html = renderToStaticMarkup(<HelpPage />);
    expect(html).toContain('data-testid="help-page"');
    expect(html).toContain("全款保障怎么保安全");
    expect(html).toContain("防刷诚意金何时退");
    expect(html).toContain("退回整改与争议和解");
    expect(html).toContain("抽佣与提现");
    expect(html).toContain("SOS 安全守护");
    expect(html).toContain("成交并完成付款到平台暂存后自动原路退回");
  });
});
