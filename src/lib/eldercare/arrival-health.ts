/**
 * 高龄陪伴/陪诊到场初态互认留痕（第 5 刀，IO 层）：
 * - 互认记录合并写入 contracts.terms（照 revisionsUsed 重读合并 + 原文 CAS 先例，防并发条款覆盖）；
 * - 有现场照 URL 时同步落 evidence_log.payload 审计锚（GENESIS 起链，照 confirm-arrival 先例形态）；
 * - 全程 best-effort：任一落库失败仅返回未记录标志，绝不回滚已成功的到场状态推进。
 */
import { computeEvidenceHash } from "@/base/safe/evidence-chain";
import { sanitizeArrivalPhotoUrl } from "@/base/contracts/eldercare-arrival";
import type { getServiceClient } from "@/lib/supabase-client";

type Svc = ReturnType<typeof getServiceClient>;

function parseTermsObj(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export interface EldercareArrivalHealthRecord {
  termsRecorded: boolean;
  anchored: boolean;
}

export async function recordEldercareArrivalHealth(
  svc: Svc,
  input: {
    contractId: string;
    demandId: string;
    providerId: string;
    photoUrl?: unknown;
    nowIso?: string;
  },
): Promise<EldercareArrivalHealthRecord> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const photoUrl = sanitizeArrivalPhotoUrl(input.photoUrl);
  let termsRecorded = false;

  try {
    for (let attempt = 0; attempt < 2 && !termsRecorded; attempt++) {
      const { data: fresh } = await svc.from("contracts").select("terms").eq("id", input.contractId).maybeSingle();
      const freshRaw = (fresh as { terms?: unknown } | null)?.terms;
      const merged = {
        ...parseTermsObj(freshRaw),
        eldercareArrivalHealth: {
          confirmed: true,
          confirmedAt: nowIso,
          by: input.providerId,
          photoUrl,
        },
      };
      let q = svc.from("contracts").update({ terms: JSON.stringify(merged) }).eq("id", input.contractId);
      if (typeof freshRaw === "string") q = q.eq("terms", freshRaw);
      const { data: updated } = await q.select("id");
      if (updated && (updated as unknown[]).length > 0) termsRecorded = true;
    }
  } catch {
    termsRecorded = false;
  }

  let anchored = false;
  try {
    const payload = {
      demandId: input.demandId,
      kind: "eldercare_arrival_health",
      confirmedAt: nowIso,
      by: input.providerId,
      photoUrl,
    };
    const hash = computeEvidenceHash(input.demandId, "ELDERCARE_ARRIVAL_HEALTH", payload, "GENESIS", nowIso);
    const { error } = await (svc.from("evidence_log") as unknown as {
      insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
    }).insert({
      order_id: null,
      event_type: "ELDERCARE_ARRIVAL_HEALTH",
      payload,
      payload_ref: null,
      captured_by: input.providerId,
      hash,
      prev_hash: "GENESIS",
    });
    anchored = !error;
  } catch {
    anchored = false;
  }

  return { termsRecorded, anchored };
}
