import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { stripPotentialPiiText } from "@/base/concierge/space-projector";
import { loadMemoryContext, saveMemoryBank } from "@/lib/concierge/memory-distiller";
import type { DistilledMemoryItem } from "@/base/concierge/harness";

export const runtime = "nodejs";

/**
 * 个人蒸馏备忘接口（第 5 切片，全部 withAuth）：
 * GET 读备忘与折叠摘要；POST 手动新增一条习惯备忘（合规 + PII 清洗）；
 * DELETE 按 id 删除单条，或 resetSummary 重置折叠摘要。完全透明可控。
 */

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

export const GET = withAuth(async (_req, user) => {
  const ctx = await loadMemoryContext(user.id, getServiceClient()).catch(() => null);
  if (!ctx) return NextResponse.json({ error: "备忘读取失败" }, { status: 500 });
  return NextResponse.json({
    distilledMemory: ctx.distilledMemory,
    compactedSummary: ctx.compactedSummary,
    compactedUntilAt: ctx.compactedUntilAt,
  });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const summary = stripPotentialPiiText(str(body.summary ?? body.content, 120));
  if (!summary) {
    return NextResponse.json({ reason: "备忘内容不能为空，也请不要填写手机号或具体门牌", code: "MEMORY_TEXT_REQUIRED" }, { status: 400 });
  }
  const comp = checkTextsCompliance([summary], { ...(await loadComplianceContext()), category: null });
  if (comp.tier === "hard") {
    return NextResponse.json(
      { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
      { status: 400 },
    );
  }
  const svc = getServiceClient();
  const ctx = await loadMemoryContext(user.id, svc);
  if (ctx.distilledMemory.some((m) => m.summary === summary)) {
    return NextResponse.json({ ok: true, distilledMemory: ctx.distilledMemory, duplicated: true });
  }
  const item: DistilledMemoryItem = {
    id: `distilled-manual-${randomUUID().slice(0, 8)}`,
    key: str(body.key, 40) || "note",
    category: stripPotentialPiiText(str(body.category, 30)) || "习惯备忘",
    summary,
    source: "手动添加",
    updatedAt: new Date().toISOString(),
  };
  const next = [...ctx.distilledMemory, item].slice(0, 20);
  const ok = await saveMemoryBank(user.id, { distilledMemory: next }, svc);
  if (!ok) return NextResponse.json({ error: "备忘保存失败，请稍后再试" }, { status: 500 });
  return NextResponse.json({ ok: true, distilledMemory: next }, { status: 201 });
});

export const DELETE = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const svc = getServiceClient();
  const ctx = await loadMemoryContext(user.id, svc);

  if (body.resetSummary === true || str(body.action, 30) === "resetSummary") {
    const ok = await saveMemoryBank(user.id, { resetSummary: true }, svc);
    if (!ok) return NextResponse.json({ error: "重置失败，请稍后再试" }, { status: 500 });
    return NextResponse.json({ ok: true, distilledMemory: ctx.distilledMemory, compactedSummary: null });
  }

  const id = str(body.id, 80);
  if (!id) return NextResponse.json({ reason: "没指定要删除的备忘", code: "MEMORY_ID_REQUIRED" }, { status: 400 });
  const next = ctx.distilledMemory.filter((m) => m.id !== id);
  const ok = await saveMemoryBank(user.id, { distilledMemory: next }, svc);
  if (!ok) return NextResponse.json({ error: "删除失败，请稍后再试" }, { status: 500 });
  return NextResponse.json({ ok: true, distilledMemory: next });
});
