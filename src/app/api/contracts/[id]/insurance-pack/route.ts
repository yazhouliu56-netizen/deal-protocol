import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { buildInsurancePack, RemoteError } from "@/lib/remote/service";

/** 批21 一键导出标准化保险理赔证据包（脱敏条款+事件+SHA-256 哈希存证+模拟电子保单号）。 */
export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  const admin = isAdminProfile(profile as { role?: string; roles?: unknown } | null);
  try {
    const pack = await buildInsurancePack(svc, contractId, user.id, admin);
    return NextResponse.json(pack);
  } catch (e) {
    if (e instanceof RemoteError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
