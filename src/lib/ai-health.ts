import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批13 直连 AI 健康日志：visionFacts / inspect-proof 等绕网关直连 Gemini 的路径，
 * 统一把结果与长尾延迟落 metric_events（name=ai.<场景>，value=毫秒，tags.outcome/bucket），
 * best-effort：落库失败绝不阻断 AI 主链（#10）。
 */
export type AiHealthOutcome = "ok" | "fail" | "empty" | "timeout" | "skipped";

export function latencyBucket(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "unknown";
  if (ms < 1000) return "<1s";
  if (ms < 3000) return "1-3s";
  if (ms < 8000) return "3-8s";
  if (ms < 15000) return "8-15s";
  return ">=15s";
}

export async function recordAiHealth(
  scene: string,
  outcome: AiHealthOutcome,
  latencyMs: number,
  extraTags?: Record<string, string>,
): Promise<void> {
  try {
    const svc = getServiceClient();
    await svc.from("metric_events").insert({
      name: `ai.${scene}`,
      value: Math.round(latencyMs),
      tags: { outcome, bucket: latencyBucket(latencyMs), ...(extraTags ?? {}) },
    });
  } catch {
    /* 健康日志 best-effort */
  }
}

export function outcomeOfError(e: unknown): AiHealthOutcome {
  const name = e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : String(e ?? "");
  if (name === "TimeoutError" || name === "AiTimeoutError" || /TIMEOUT|timed out|abort/i.test(msg)) return "timeout";
  return "fail";
}
