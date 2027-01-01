import WorkspaceShell from "@/components/workspace/WorkspaceNav";
import ConciergeWorkspace from "@/components/concierge/ConciergeWorkspace";
import { AuthUrlGate } from "@/components/shared/auth/AuthUrlGate";
import { Suspense } from "react";

/**
 * 小肥肥 AI 管家工作台（/concierge，第 1 切片）：与首页同壳的完整工作台页。
 * 宪法对照：#1 浅色工作台唯一门面（套 WorkspaceShell 保持导航/登录态/大字模式一致）；
 * #2 接口保守（只复用现有 API 与本地隔离存储，本切片不新增迁移）。
 */
export const dynamic = "force-dynamic";

export default function ConciergePage() {
  return (
    <WorkspaceShell>
      <ConciergeWorkspace />
      <Suspense fallback={null}>
        <AuthUrlGate />
      </Suspense>
    </WorkspaceShell>
  );
}
