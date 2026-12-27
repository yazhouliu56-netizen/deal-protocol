import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { auth } from "@/lib/auth";
import { getRouteClient } from "@/lib/supabase-route-client";
import { isDebugRouteAllowed } from "@/lib/lab-access";

/**
 * 22A 调试/演示路由服务端门禁（/f20、/m20、/landing 共用，与 /lab 同口径）：
 * 非生产环境放行；生产环境仅 role=admin 放行，其余 notFound（404）。
 */
export async function DebugRouteGuard({ children }: { children: ReactNode }) {
  let isAdmin = false;
  try {
    const session = await auth();
    if (session?.user?.id) {
      const supabase = await getRouteClient();
      const { data } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", session.user.id)
        .maybeSingle();
      isAdmin = String((data as { role?: string } | null)?.role ?? "").toLowerCase() === "admin";
    }
  } catch {
    isAdmin = false;
  }
  if (!isDebugRouteAllowed(process.env.NODE_ENV, isAdmin)) notFound();
  return <>{children}</>;
}
