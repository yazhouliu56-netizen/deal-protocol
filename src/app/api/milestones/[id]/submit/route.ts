import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { MilestoneRowError, submitStageRow } from "@/lib/milestone/rows";

/**
 * 阶段交验（C 全功能 M1）：服务方将 PENDING/HELD 行推至 SUBMITTED。
 * POST /api/milestones/[id]/submit（body 空，时钟取服务端）。
 *
 * 第2-1B刀凭证兜底（不改 rows.ts）：先只读核验合同守卫前置条件——仅当合同存在、HELD、
 * 未暂停、无开放争议且调用者确为该合同服务方时，才要求至少一条现场凭证存证；其余情形
 * 一律放行给 submitStageRow 的原守卫顺序（暂停 409 CONTRACT_PAUSED / 身份 403 等优先），
 * 确保暂停探针与 rows 直调单测行为不变。
 */
const DISPUTE_FROZEN_STATES = new Set(["OPEN", "PENDING_REVIEW"]);

async function hasAnySubmitProof(svc: ReturnType<typeof getServiceClient>, contractId: string): Promise<boolean> {
  const { data: rows } = await svc
    .from("evidence_log")
    .select("order_id, event_type, payload")
    .in("event_type", ["proof_upload", "performance_upload", "safety_briefing"])
    .order("created_at", { ascending: false })
    .limit(50);
  return ((rows ?? []) as Array<{ order_id?: string | null; event_type?: string; payload?: Record<string, unknown> }>).some(
    (r) =>
      r.order_id === contractId ||
      r.payload?.contract_id === contractId,
  );
}
export const POST = withAuth(
  async (_request: Request, user, ...rest: unknown[]) => {
    const { id: rowId } = await (
      rest[0] as { params: Promise<{ id: string }> }
    ).params;
    if (!rowId) {
      return NextResponse.json({ error: "缺少阶段行 id" }, { status: 400 });
    }
    const svc = getServiceClient();
    // 第2-1B刀：凭证校验仅在原守卫全部通过的前提下执行（预检失败/不满足前提即回落原守卫链）。
    try {
      const { data: rowDim } = await svc
        .from("milestone_schedules")
        .select("contract_id")
        .eq("id", rowId)
        .maybeSingle();
      const preContractId = (rowDim as { contract_id?: string | null } | null)?.contract_id ?? null;
      if (preContractId) {
        const { data: preContract } = await svc
          .from("contracts")
          .select("provider_id, fund_status, dispute_status, paused_at, certificate_images")
          .eq("id", preContractId)
          .maybeSingle();
        const pc = preContract as {
          provider_id?: string | null; fund_status?: string | null;
          dispute_status?: string | null; paused_at?: string | null;
          certificate_images?: unknown;
        } | null;
        const guardsPass =
          !!pc &&
          pc.provider_id === user.id &&
          pc.fund_status === "HELD" &&
          !pc.paused_at &&
          !(pc.dispute_status != null && DISPUTE_FROZEN_STATES.has(pc.dispute_status));
        if (guardsPass) {
          const hasCertImages = Array.isArray(pc.certificate_images) && pc.certificate_images.length > 0;
          if (!hasCertImages && !(await hasAnySubmitProof(svc, preContractId))) {
            return NextResponse.json(
              {
                error: "请先上传至少一张现场凭证照片或发送《今日安心简报》后再发起交验",
                code: "PROOF_REQUIRED",
              },
              { status: 400 },
            );
          }
        }
      }
    } catch {
      /* 预检异常不阻断：交由 submitStageRow 原守卫处理 */
    }
    try {
      const r = await submitStageRow(svc, rowId, user.id);
      return NextResponse.json(r);
    } catch (e) {
      if (e instanceof MilestoneRowError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      return NextResponse.json({ error: "阶段交验失败" }, { status: 500 });
    }
  },
);
