"use client";

import DemanderView from "@/components/workspace/DemanderView";
import ProviderView from "@/components/workspace/ProviderView";
import { useWorkspaceView } from "@/components/workspace/WorkspaceNav";

/**
 * 工作台首页主体（4A）：正式首页 `/` 与兼容路由 `/workspace` 共用同一实现，
 * 区别仅在外层是否套 WorkspaceShell（布局负责标题栏/视角上下文）。
 */
export default function WorkspaceHome({ capsulePrices }: { capsulePrices?: Record<string, number> } = {}) {
  const { view } = useWorkspaceView();
  return (
    <div>
      <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">
        {view === "demander" ? "需求方工作台：发布需求，托管付款，验收放款" : "服务方工作台：大厅接单，履约赚钱"}
      </h1>
      <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
        双窗口玩法：一个浏览器窗口登录需求方测试号，另一个无痕窗口登录服务方测试号，铃铛会实时送达匹配与协议通知。
      </p>
      <div className="mt-5">{view === "demander" ? <DemanderView capsulePrices={capsulePrices} /> : <ProviderView />}</div>
    </div>
  );
}
