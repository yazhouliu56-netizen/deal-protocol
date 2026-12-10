import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { getRouteClient } from "@/lib/supabase-route-client";
import { isLabAllowed } from "@/lib/lab-access";

/**
 * 4B /lab 访问门禁：增长实验页含内部调试与示例句。
 * 非生产（本地开发）放行；生产仅已登录管理员放行，其余 notFound（不泄露页面存在性）。
 */
export default async function LabLayout({ children }: { children: React.ReactNode }) {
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
  if (!isLabAllowed(process.env.NODE_ENV, isAdmin)) notFound();
  return <>{children}</>;
}
