import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 模块1 本人信用明细：只读自己在 credit_events 的增量记录（增量/维度/理由/时间），
 * 服务端强制 user_id=登录态，任何人都读不到他人明细。表缺席（未迁移）回空列表不 500。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data, error } = await svc
    .from("credit_events")
    .select("id, dimension, delta, previous_score, new_score, reason, category, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(30);
  if (error) {
    return NextResponse.json({ events: [] });
  }
  return NextResponse.json({ events: data ?? [] });
});
