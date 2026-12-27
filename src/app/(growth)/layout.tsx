import { DebugRouteGuard } from "@/lib/debug-route-guard";

/** 22A：增长调试/演示路由（/lab、/f20、/m20）统一服务端门禁，非管理员且非本地开发一律 404。 */
export default function GrowthLayout({ children }: { children: React.ReactNode }) {
  return <DebugRouteGuard>{children}</DebugRouteGuard>;
}
