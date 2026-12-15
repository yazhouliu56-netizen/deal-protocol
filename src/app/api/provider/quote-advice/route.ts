import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { extractDomainFocus } from "@/lib/demand/domain-focus";
import { completeText } from "@/adapters/ai/gateway/engine";
import { timeoutRejection } from "@/lib/with-timeout";

/**
 * 模块10 服务方 AI 报价方案帮写：结合需求要点（标题/类目侧重点/描述）生成专业接单说明草稿。
 * 有大模型走网关（短超时），失败/未配置回落高质量模板合成（确定性、零编造政策）。
 * POST /api/provider/quote-advice { demandId, distanceKm? } → { message, source }
 */
export const POST = withAuth(async (req: Request, user) => {
  void user;
  const body = (await req.json().catch(() => ({}))) as { demandId?: unknown; distanceKm?: unknown };
  const demandId = typeof body.demandId === "string" ? body.demandId : "";
  if (!demandId) return NextResponse.json({ error: "缺少 demandId" }, { status: 400 });
  const distanceKm = typeof body.distanceKm === "number" && Number.isFinite(body.distanceKm) ? body.distanceKm : null;

  const svc = getServiceClient();
  const { data: demand } = await svc
    .from("demands")
    .select("id, title, description, price, protocol_id")
    .eq("id", demandId)
    .maybeSingle();
  const d = demand as { title?: string; description?: string | null; price?: number | null; protocol_id?: string | null } | null;
  if (!d) return NextResponse.json({ error: "需求不存在" }, { status: 404 });

  let scene = "本地服务";
  let tags: string[] = [];
  if (d.protocol_id) {
    const { data: proto } = await svc.from("protocols").select("category_fields").eq("id", d.protocol_id).maybeSingle();
    const focus = extractDomainFocus((proto as { category_fields?: unknown } | null)?.category_fields);
    if (focus) {
      scene = focus.scene ?? scene;
      tags = focus.tags ?? [];
    }
  }
  const title = d.title ?? "本次需求";
  const desc = String(d.description ?? "").slice(0, 300);
  const tagText = tags.length > 0 ? tags.slice(0, 4).join("、") : "按约履约、完工留痕";

  const templateMessage = `您好，我是${scene}服务方。针对「${title}」的${tagText}要求，我将按约定时间办理，完工提供照片与说明留痕并配合验收${distanceKm != null ? `；距您约 ${Math.round(distanceKm * 10) / 10} 公里，可按时到达` : ""}。如有特殊要求可随时沟通调整，期待为您服务。`;

  try {
    const raw = await Promise.race([
      completeText({
        task: "decompose",
        messages: [
          {
            role: "system",
            content:
              "你是本地生活服务平台的报价方案助手。基于给定需求要点写一段 2-3 句专业接单说明（亲切可信、突出履约与售后留痕，不承诺平台外价格政策、不编造资质）。只回正文，不要解释。",
          },
          {
            role: "user",
            content: `类目：${scene}\n需求标题：${title}\n核心要求：${tagText}\n描述：${desc || "（无）"}${distanceKm != null ? `\n服务方距需求地约 ${Math.round(distanceKm * 10) / 10} 公里` : ""}`,
          },
        ],
        temperature: 0.4,
        maxTokens: 200,
        timeoutMs: 5000,
      }) as Promise<{ content?: string } | string>,
      timeoutRejection(5500, "QUOTE_ADVICE_TIMEOUT"),
    ]) as { content?: string } | string;
    const text = (typeof raw === "string" ? raw : (raw?.content ?? "")).trim().slice(0, 500);
    if (text.length >= 20) return NextResponse.json({ message: text, source: "llm" });
  } catch {
    /* 回落模板合成 */
  }
  return NextResponse.json({ message: templateMessage, source: "template" });
});
