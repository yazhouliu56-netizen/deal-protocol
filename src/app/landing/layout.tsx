import { DebugRouteGuard } from "@/lib/debug-route-guard";

/** 22A：旧演示页 /landing 服务端门禁，非管理员且非本地开发一律 404。 */
export default function LandingLayout({ children }: { children: React.ReactNode }) {
  return <DebugRouteGuard>{children}</DebugRouteGuard>;
}
