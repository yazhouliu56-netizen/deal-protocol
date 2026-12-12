import { getServiceClient } from "@/lib/supabase-client";

/**
 * 合规命中审计（12 批）：脱敏摘录 + 档位 + 来源落 compliance_audit_logs。
 * best-effort：失败只告警，绝不阻断主流程（审计表缺失/本地未迁移时静默降级）。
 */
function maskExcerpt(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "***@***")
    .replace(/1\d{10}/g, "***")
    .slice(0, 60);
}

export async function logComplianceHit(input: {
  userId?: string | null;
  source: string;
  tier: "hard" | "soft";
  reasons: string[];
  text?: string;
  categoryKey?: string | null;
  regionCode?: string;
}): Promise<void> {
  try {
    const svc = getServiceClient();
    await svc.from("compliance_audit_logs").insert({
      user_id: input.userId ?? null,
      source: input.source,
      tier: input.tier,
      reasons: input.reasons,
      masked_excerpt: input.text ? maskExcerpt(input.text) : null,
      category_key: input.categoryKey ?? null,
      region_code: input.regionCode ?? "CN",
    });
  } catch (err) {
    console.warn("[compliance-audit] insert skipped:", err);
  }
}
