import { NextResponse } from "next/server";

/**
 * 纯存活探针（liveness）：零数据库依赖、零外部调用，仅回 200 { ok: true }。
 * 与 /api/health（readiness：查 profiles 表）分工——verify:scoped / restart-prod
 * 就绪轮询只打本端点，避免本地未启库时探针被 DB 慢查拖死（第 6 刀）。
 */
export async function GET() {
  return NextResponse.json({ ok: true });
}
