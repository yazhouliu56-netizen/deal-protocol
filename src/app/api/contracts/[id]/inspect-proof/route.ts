import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { outcomeOfError, recordAiHealth } from "@/lib/ai-health";
import {
  buildInspectPrompt,
  INSPECT_FALLBACK_HINT,
  parseInspectProofResult,
  sanitizeInspectDescription,
  sanitizeInspectImages,
  sanitizeStoredProofImages,
} from "@/base/ai/proof-inspect";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * 6 批第四层：履约 AI 视觉初检（仅供买家参考，绝不自动放款）。
 * POST /api/contracts/[id]/inspect-proof { milestoneId?, images?(dataURL ≤3), description? }
 * → { ok, degraded, verdictHint, matchedPoints, riskPoints, acceptanceStandard, sceneFacts }
 * 鉴权：withAuth + 仅合同 customer_id/provider_id 当事方（403）+ 限流 6/min。
 * 降级：无图/无 Key/模型失败一律 200 degraded（不阻塞主链，仍由买家点确认放款）。
 */
const RULE_INSPECT = { windowMs: 60_000, maxRequests: 6 };

interface StageLike {
  title: string;
  weightPct?: number;
  acceptance?: string;
}

function sceneFactsOf(categoryFields: unknown): string[] {
  if (!categoryFields || typeof categoryFields !== "object") return [];
  const cf = categoryFields as Record<string, unknown>;
  const bp = (cf.bizParams ?? {}) as Record<string, unknown>;
  const df = (bp.domainFocus ?? {}) as Record<string, unknown>;
  const raw = df.photoFacts;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
    .map((f) => f.trim().slice(0, 60))
    .slice(0, 3);
}

async function visionInspect(args: {
  images: string[];
  prompt: string;
}): Promise<string | null> {
  // 批13：视觉健康日志；批19C：统一视觉网关路由（配置优先国产视觉）
  const startedAt = Date.now();
  const { resolveVisionRoute, visionRouteHeaders } = await import("@/lib/ai/vision-router");
  const route = resolveVisionRoute();
  const key = process.env[route.apiKeyEnv];
  if (!key || key === "mock" || args.images.length === 0) {
    void recordAiHealth("inspect_proof", "skipped", 0);
    return null;
  }
  try {
    const res = await fetch(route.endpoint, {
      method: "POST",
      headers: visionRouteHeaders(process.env as Record<string, string | undefined>, route),
      body: JSON.stringify({
        model: route.model,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: args.prompt },
              ...args.images.map((url) => ({ type: "image_url", image_url: { url } })),
            ],
          },
        ],
        temperature: 0,
        max_tokens: 400,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      void recordAiHealth("inspect_proof", "fail", Date.now() - startedAt, { status: String(res.status) });
      return null;
    }
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    void recordAiHealth("inspect_proof", typeof content === "string" && content ? "ok" : "empty", Date.now() - startedAt);
    return typeof content === "string" ? content : null;
  } catch (e) {
    void recordAiHealth("inspect_proof", outcomeOfError(e), Date.now() - startedAt);
    return null;
  }
}

/** 模块5 原图画廊：从存证记录取该期真实完工图（有界）与说明，供买卖双方直览核对。 */
async function loadStoredProofs(
  svc: ReturnType<typeof getServiceClient>,
  contractId: string,
  milestoneId: string,
): Promise<{ images: string[]; description: string }> {
  const { data: proofs } = await svc
    .from("evidence_log")
    .select("payload")
    .eq("order_id", contractId)
    .eq("event_type", "proof_upload")
    .order("created_at", { ascending: false })
    .limit(5);
  const rows = (proofs ?? []) as Array<{ payload?: Record<string, unknown> }>;
  const pick =
    rows.find((r) => r.payload?.milestoneId === milestoneId && Array.isArray(r.payload?.images)) ??
    rows.find((r) => Array.isArray(r.payload?.images));
  const images = sanitizeStoredProofImages(pick?.payload?.images);
  const description = sanitizeInspectDescription(
    typeof pick?.payload?.description === "string" ? pick.payload.description : null,
  );
  return { images, description };
}

export const GET = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id")
    .eq("id", contractId)
    .single();
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const c = contract as { customer_id?: string | null; provider_id?: string | null };
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可查看交验凭证" }, { status: 403 });
  }
  const milestoneId = new URL(req.url).searchParams.get("milestoneId") ?? "";
  const { images, description } = await loadStoredProofs(svc, contractId, milestoneId);
  return NextResponse.json({ images, description });
});

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;

  const lim = checkRateLimit(`inspect-proof:${user.id}:${contractId}`, RULE_INSPECT);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);

  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, protocol_id, terms, demand_id")
    .eq("id", contractId)
    .single();
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const c = contract as {
    id: string;
    customer_id?: string | null;
    provider_id?: string | null;
    protocol_id?: string | null;
    terms?: string | null;
    demand_id?: string | null;
  };
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可使用 AI 初检" }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    milestoneId?: unknown;
    images?: unknown;
    description?: unknown;
  };
  const images = sanitizeInspectImages(body.images);
  const description = sanitizeInspectDescription(body.description);
  const milestoneId = typeof body.milestoneId === "string" ? body.milestoneId : "";

  // 验收标准：terms.stages 按里程碑序号对位（取不到则回落首期/通用口径）。
  let stages: StageLike[] = [];
  try {
    const t = c.terms ? (JSON.parse(c.terms) as { stages?: StageLike[] }) : {};
    if (Array.isArray(t.stages)) stages = t.stages;
  } catch {
    stages = [];
  }
  let acceptanceStandard = "";
  let sceneFacts: string[] = [];
  if (milestoneId) {
    const { data: ms } = await svc
      .from("milestone_schedules")
      .select("id, contract_id, title, step_number")
      .eq("id", milestoneId)
      .eq("contract_id", contractId)
      .maybeSingle();
    const row = ms as { title?: string; step_number?: number } | null;
    const stage = row?.step_number ? stages[row.step_number - 1] : stages[0];
    acceptanceStandard = stage
      ? `${stage.title}：${stage.acceptance ?? "验收确认"}`
      : (row?.title ?? stages[0]?.title ?? "");
  }
  // 场景事实经需求行找协议行（contracts.protocol_id 是定义 id，非协议行 UUID）
  if (c.demand_id) {
    const { data: demRow } = await svc.from("demands").select("protocol_id").eq("id", c.demand_id).maybeSingle();
    const protoUuid = (demRow as { protocol_id?: string | null } | null)?.protocol_id;
    if (protoUuid) {
      const { data: proto } = await svc
        .from("protocols")
        .select("category_fields")
        .eq("id", protoUuid)
        .maybeSingle();
      sceneFacts = sceneFactsOf((proto as { category_fields?: unknown } | null)?.category_fields);
    }
  }

  // 7B 真图联动：请求未带图时，从存证记录取该期真实完工图（有界压缩图）做多模态比对。
  let usedStoredImages = false;
  let effectiveImages = images;
  if (effectiveImages.length === 0 && milestoneId) {
    const { images: stored } = await loadStoredProofs(svc, contractId, milestoneId);
    if (stored.length > 0) {
      effectiveImages = stored;
      usedStoredImages = true;
    }
  }

  const prompt = buildInspectPrompt({ acceptanceStandard, sceneFacts, description });
  const raw = await visionInspect({ images: effectiveImages, prompt });
  const parsed = raw ? parseInspectProofResult(raw) : null;
  if (parsed) {
    return NextResponse.json({
      ok: true,
      degraded: false,
      verdictHint: parsed.verdictHint,
      matchedPoints: parsed.matchedPoints,
      riskPoints: parsed.riskPoints,
      acceptanceStandard,
      sceneFacts,
      usedStoredImages,
      imageCount: effectiveImages.length,
    });
  }
  return NextResponse.json({
    ok: true,
    degraded: true,
    verdictHint: "AI 初检未完成",
    matchedPoints: [] as string[],
    riskPoints: [
      acceptanceStandard ? `请对照标准核对：${acceptanceStandard}` : "请按协议约定逐项核对交付凭证",
      INSPECT_FALLBACK_HINT,
    ],
    acceptanceStandard,
    sceneFacts,
    usedStoredImages,
    imageCount: effectiveImages.length,
  });
});
