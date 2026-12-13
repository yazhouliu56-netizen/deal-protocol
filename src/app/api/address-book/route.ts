import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { loadComplianceContext } from "@/lib/compliance/context";

/**
 * 模块2 常用地址簿：仅本人读写（RLS 之外服务端再强制 user_id=登录态）。
 * 精确门牌只在本人发单时作为 exactAddress 上行，绝不进入大厅公开面。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data, error } = await svc
    .from("user_saved_addresses")
    .select("id, label, public_area, exact_address, latitude, longitude, is_default, created_at")
    .eq("user_id", user.id)
    .order("is_default", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return NextResponse.json({ error: "地址簿读取失败" }, { status: 500 });
  return NextResponse.json({ addresses: data ?? [] });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as {
    label?: unknown; publicArea?: unknown; exactAddress?: unknown;
    latitude?: unknown; longitude?: unknown; isDefault?: unknown;
  };
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 30) : "常用地址";
  const publicArea = typeof body.publicArea === "string" ? body.publicArea.trim().slice(0, 120) : "";
  const exactAddress = typeof body.exactAddress === "string" ? body.exactAddress.trim().slice(0, 200) : "";
  if (!publicArea && !exactAddress) {
    return NextResponse.json({ error: "地址不能为空" }, { status: 400 });
  }
  // 模块10 补齐合规：地址名称/商圈/门牌文本同样过三级判定并落审计（堵裸奔入口）
  const comp = checkContentCompliance([label, publicArea, exactAddress].join(" "), await loadComplianceContext());
  if (comp.tier !== "ok") {
    await logComplianceHit({ userId: user.id, source: "address_book", tier: comp.tier, reasons: comp.reasons, text: [label, publicArea, exactAddress].join(" "), categoryKey: "常用地址" });
  }
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }
  const lat = typeof body.latitude === "number" && Number.isFinite(body.latitude) ? body.latitude : null;
  const lng = typeof body.longitude === "number" && Number.isFinite(body.longitude) ? body.longitude : null;
  if ((lat === null) !== (lng === null) || (lat !== null && (lat < -90 || lat > 90 || lng! < -180 || lng! > 180))) {
    return NextResponse.json({ error: "坐标不合法" }, { status: 400 });
  }
  const svc = getServiceClient();
  const isDefault = body.isDefault === true;
  if (isDefault) {
    await svc.from("user_saved_addresses").update({ is_default: false }).eq("user_id", user.id).eq("is_default", true);
  }
  const { data, error } = await svc
    .from("user_saved_addresses")
    .insert({
      user_id: user.id,
      label,
      public_area: publicArea,
      exact_address: exactAddress,
      latitude: lat,
      longitude: lng,
      is_default: isDefault,
    })
    .select("id, label, public_area, exact_address, latitude, longitude, is_default, created_at")
    .single();
  if (error) return NextResponse.json({ error: "地址保存失败" }, { status: 500 });
  return NextResponse.json({ address: data }, { status: 201 });
});
