/**
 * 管家服务端助手（仅 Route Handler 引用，禁止进入客户端包）：
 * 可选会话解析（与 interpret 同口径）与登录态家庭摘要安全自读脱敏。
 */
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { getServiceClient } from "@/lib/supabase-client";
import { listMyHouseholds } from "@/lib/household/service";
import { sanitizeHouseholdSummary } from "./logic";

export function conciergeClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/** 可选鉴权：会话解析失败按游客处理，返回用户 id 或 null。 */
export async function resolveOptionalUser(): Promise<string | null> {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) return null;
    const cookieStore = await cookies();
    const supabase = createServerClient(url, anon, {
      cookies: { getAll: () => cookieStore.getAll(), setAll: () => {} },
    });
    const { data } = await supabase.auth.getUser();
    return data.user?.id ?? null;
  } catch {
    return null;
  }
}

/** 登录态安全自读首个家庭共享资产并脱敏（精确门牌/联系方式永不入模）。 */
export async function loadServerHouseholdSummary(userId: string): Promise<Record<string, string>> {
  try {
    const mine = await listMyHouseholds(getServiceClient(), userId);
    const first = mine[0];
    if (!first) return {};
    return sanitizeHouseholdSummary(first.group.shared_assets);
  } catch {
    return {};
  }
}
