import { checkRateLimit } from "@/lib/rate-limit";

/**
 * 游客解读配额（模块1 防薅算力）：未登录按 IP 每 24 小时最多 3 次真实 AI 调用。
 * 超额后路由层走本地规则应答（assembleInterpret 零补丁），绝不再触 LLM / visionFacts。
 */
export const GUEST_INTERPRET_LIMIT = { windowMs: 24 * 60 * 60 * 1000, maxRequests: 3 } as const;
export const GUEST_INTERPRET_MAX_TEXT = 200;

export function consumeGuestInterpretQuota(ip: string): { allowed: boolean; remaining: number; resetAt: number } {
  return checkRateLimit(`guest-interpret:${ip || "unknown"}`, GUEST_INTERPRET_LIMIT);
}
