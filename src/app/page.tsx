import { Suspense } from "react";
import WorkspaceShell from "@/components/workspace/WorkspaceNav";
import WorkspaceHome from "@/components/workspace/WorkspaceHome";
import { AuthUrlGate } from "@/components/shared/auth/AuthUrlGate";
import { loadCapsuleStartPrices } from "@/lib/services/catalog";

/**
 * 正式首页 `/`（4A 接管）：浅色双身份真实工作台，即原 /workspace 主体。
 * 旧 3D 演示宇宙已隔离至 /demo；/workspace 及子路由继续有效（共用同一组件）。
 * AuthUrlGate 保证 /?auth=open 在正式首页同样唤起登录抽屉（且能消费 ?next= 回跳）。
 * 批17A：服务端读模板价注入胶囊起价锚（宪法 #4，禁前端写死价）；
 * 22A：首页首屏信任条下线，信任文案浓缩为对话舱底部细字（cabin-trust-line）；
 * 首页对话舱 C 位不变，不改造成宫格商城。
 */
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const capsulePrices = await loadCapsuleStartPrices().catch(() => ({} as Record<string, number>));
  return (
    <WorkspaceShell>
      <WorkspaceHome capsulePrices={capsulePrices} />
      <Suspense fallback={null}>
        <AuthUrlGate />
      </Suspense>
    </WorkspaceShell>
  );
}
