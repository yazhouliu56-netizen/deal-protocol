import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import {
  appendMessages,
  applyWorkspacePrefs,
  createSideThread,
  deleteSideThread,
  fetchConciergeState,
  importGuestState,
  syncConciergeOrderEvents,
  type AppendMessageInput,
  type GuestImportPayload,
} from "@/lib/concierge/cloud-sync";
import { sanitizeButlerName } from "@/lib/concierge/types";
import { sweepDueConciergeGoals } from "@/lib/concierge/proactive-service";

export const runtime = "nodejs";

/**
 * 管家云端状态接口（第 2 切片）：withAuth 登录专属。
 * GET：先静默同步订单事件（单条异常不阻塞），再返回完整工作台状态。
 * PUT：偏好/草稿更新、旁支线程创建与删除、消息追加（合规前置）、游客本地态幂等导入。
 * 六圈定位：L2 业务核心（跨端状态真源）。隐私：所有读写以 user.id 作用域强制隔离。
 */

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

function roleOf(v: unknown): AppendMessageInput["role"] {
  return v === "user" ? "user" : v === "assistant" ? "assistant" : "system_event";
}

export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  await syncConciergeOrderEvents(user.id, svc).catch(() => {});
  // 第 3 切片：打开管家页时静默巡检到期长期委托（无需常驻 Cron 进程），失败不阻塞主会话。
  await sweepDueConciergeGoals({ userId: user.id, svc }).catch(() => {});
  const state = await fetchConciergeState(user.id, svc).catch(() => null);
  if (!state) return NextResponse.json({ error: "管家状态读取失败" }, { status: 500 });
  return NextResponse.json({ state });
});

export const PUT = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const svc = getServiceClient();

  // 合规前置：追加/导入文本命中违法红线当场拦截（与 chat/demands 同口径）。
  const textsToCheck: string[] = [];
  const appendRaw = Array.isArray(body.appendMessages) ? (body.appendMessages as Array<Record<string, unknown>>) : [];
  for (const m of appendRaw.slice(0, 50)) {
    const t = str(m?.content, 4000);
    if (t) textsToCheck.push(t);
  }
  const importPayload = (body.importGuest ?? null) as GuestImportPayload | null;
  if (importPayload) {
    for (const m of (importPayload.messages ?? []).slice(-120)) {
      if (typeof m?.content === "string") textsToCheck.push(m.content.slice(0, 2000));
    }
    for (const topic of (importPayload.sideTopics ?? []).slice(0, 20)) {
      for (const m of (topic?.messages ?? []).slice(-60)) {
        if (typeof m?.content === "string") textsToCheck.push(m.content.slice(0, 2000));
      }
    }
  }
  if (textsToCheck.length) {
    const comp = checkTextsCompliance(textsToCheck, { ...(await loadComplianceContext()), category: null });
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }

  try {
    // 游客/离线态首次导入：幂等合并后回完整状态（前端据此水合并清本地 guest 冗余）。
    if (importPayload) {
      await importGuestState(user.id, importPayload, svc);
      const state = await fetchConciergeState(user.id, svc);
      return NextResponse.json({ ok: true, state });
    }

    const hasPrefs =
      body.butlerName !== undefined ||
      body.preferFixedProvider !== undefined ||
      body.householdGroupId !== undefined ||
      body.currentDraft !== undefined ||
      body.guidedFields !== undefined;
    if (hasPrefs) {
      await applyWorkspacePrefs(
        user.id,
        {
          butlerName: typeof body.butlerName === "string" ? sanitizeButlerName(body.butlerName) : undefined,
          preferFixedProvider: typeof body.preferFixedProvider === "boolean" ? body.preferFixedProvider : undefined,
          householdGroupId:
            body.householdGroupId === null || typeof body.householdGroupId === "string" ? (body.householdGroupId as string | null) : undefined,
          currentDraft: body.currentDraft !== undefined ? body.currentDraft : undefined,
          guidedFields: body.guidedFields !== undefined ? body.guidedFields : undefined,
        },
        svc,
      );
    }

    const createSide = (body.createSideThread ?? null) as { title?: unknown; sourceDemandId?: unknown } | null;
    if (createSide && typeof createSide === "object") {
      const thread = await createSideThread(
        user.id,
        {
          title: str(createSide.title, 60) || "旁支小窗",
          sourceDemandId: typeof createSide.sourceDemandId === "string" ? createSide.sourceDemandId : null,
        },
        svc,
      );
      return NextResponse.json({ ok: true, thread });
    }

    if (typeof body.deleteThreadId === "string" && body.deleteThreadId) {
      await deleteSideThread(user.id, body.deleteThreadId, svc);
      return NextResponse.json({ ok: true });
    }

    if (appendRaw.length) {
      const items: AppendMessageInput[] = [];
      for (const m of appendRaw.slice(0, 50)) {
        if (!m || typeof m !== "object") continue;
        const threadId = str(m.threadId, 80);
        const content = str(m.content, 4000);
        if (!threadId || !content) continue;
        const key = str(m.sourceEventKey, 160);
        items.push({
          threadId,
          role: roleOf(m.role),
          content,
          cardType: typeof m.cardType === "string" ? m.cardType.slice(0, 60) : null,
          cardPayload: m.cardPayload ?? null,
          sourceEventKey: key || null,
        });
      }
      const inserted = await appendMessages(user.id, items, svc);
      return NextResponse.json({ ok: true, inserted });
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "管家状态同步失败" }, { status: 500 });
  }
});
