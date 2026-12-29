"use client";

import DemanderView from "@/components/workspace/DemanderView";
import dynamic from "next/dynamic";

// 第6刀：服务方大厅按需懒加载——默认下单人/游客首屏不再打包整套供给端视图
const ProviderView = dynamic(() => import("@/components/workspace/ProviderView"), { ssr: false });
import { useWorkspaceView } from "@/components/workspace/WorkspaceNav";

/**
 * 工作台首页主体（4A）：正式首页 `/` 与兼容路由 `/workspace` 共用同一实现，
 * 区别仅在外层是否套 WorkspaceShell（布局负责标题栏/视角上下文）。
 */
export default function WorkspaceHome({ capsulePrices }: { capsulePrices?: Record<string, number> } = {}) {
  const { view } = useWorkspaceView();
  return (
    <div>
      <h1 className="sr-only">
        {view === "demander" ? "下单人工作台：发布需求，付款到平台暂存，验收放款" : "服务方工作台：大厅接单，服务赚钱"}
      </h1>
      <div>{view === "demander" ? <DemanderView capsulePrices={capsulePrices} /> : <ProviderView />}</div>
    </div>
  );
}
