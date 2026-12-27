"use client";

import DemanderView from "@/components/workspace/DemanderView";
import ProviderView from "@/components/workspace/ProviderView";
import { useWorkspaceView } from "@/components/workspace/WorkspaceNav";

/**
 * 22A 我的订单（顶栏主 Tab）：历史订单从发单区剥离后统一落此页，
 * 按需求方/服务方视角切换展示（视角由顶栏角色分段同步 ?view=），带发布成功深链高亮。
 */
export default function WorkspaceOrdersPage() {
  const { view, setView } = useWorkspaceView();
  return (
    <div className="space-y-5" data-testid="orders-page">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">我的订单</h1>
        <div className="ml-auto flex rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-1 text-sm" role="tablist" aria-label="订单视角切换">
          <button
            type="button"
            role="tab"
            aria-selected={view === "demander"}
            data-testid="orders-tab-demander"
            onClick={() => setView("demander")}
            className={`min-h-[44px] rounded-full px-4 transition-colors ${view === "demander" ? "bg-[var(--color-duo-green)] font-bold text-neutral-900 shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
          >
            我发布的需求
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "provider"}
            data-testid="orders-tab-provider"
            onClick={() => setView("provider")}
            className={`min-h-[44px] rounded-full px-4 transition-colors ${view === "provider" ? "bg-[var(--color-duo-eel)] font-bold text-white shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
          >
            我参与的合同
          </button>
        </div>
      </div>
      {view === "demander" ? <DemanderView ordersOnly /> : <ProviderView ordersOnly />}
    </div>
  );
}
