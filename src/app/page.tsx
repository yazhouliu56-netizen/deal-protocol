import { Suspense } from "react";
import WorkspaceShell from "@/components/workspace/WorkspaceNav";
import WorkspaceHome from "@/components/workspace/WorkspaceHome";
import { AuthUrlGate } from "@/components/oto-ui/auth/AuthUrlGate";

/**
 * 正式首页 `/`（4A 接管）：浅色双身份真实工作台，即原 /workspace 主体。
 * 旧 3D 演示宇宙已隔离至 /demo；/workspace 及子路由继续有效（共用同一组件）。
 * AuthUrlGate 保证 /?auth=open 在正式首页同样唤起登录抽屉（且能消费 ?next= 回跳）。
 */
export default function HomePage() {
  return (
    <WorkspaceShell>
      <WorkspaceHome />
      <Suspense fallback={null}>
        <AuthUrlGate />
      </Suspense>
    </WorkspaceShell>
  );
}
