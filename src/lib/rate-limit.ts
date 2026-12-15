import { NextResponse } from 'next/server'
import type { SupabaseClient } from "@supabase/supabase-js"
import { getServiceClient } from "@/lib/supabase-client"

interface WindowEntry {
  count: number
  resetAt: number
}

const windows = new Map<string, WindowEntry>()

const CLEANUP_INTERVAL = 60_000
let lastCleanup = Date.now()

function cleanup() {
  const now = Date.now()
  if (now - lastCleanup < CLEANUP_INTERVAL) return
  lastCleanup = now
  for (const [key, entry] of windows) {
    if (entry.resetAt <= now) windows.delete(key)
  }
}

export interface RateLimitConfig {
  windowMs: number
  maxRequests: number
}

export const RULE_SMS: RateLimitConfig = { windowMs: 60_000, maxRequests: 1 }
export const RULE_DEFAULT: RateLimitConfig = { windowMs: 60_000, maxRequests: 10 }

export function checkRateLimit(
  key: string,
  config: RateLimitConfig = RULE_DEFAULT,
): { allowed: boolean; remaining: number; resetAt: number } {
  cleanup()
  const now = Date.now()
  const entry = windows.get(key)

  if (!entry || entry.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + config.windowMs })
    return { allowed: true, remaining: config.maxRequests - 1, resetAt: now + config.windowMs }
  }

  if (entry.count >= config.maxRequests) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt }
  }

  entry.count++
  return { allowed: true, remaining: config.maxRequests - entry.count, resetAt: entry.resetAt }
}

/**
 * 批13 DB 原子限流（consume_rate_limit RPC）：多实例共享计数，生产有库时必走 DB；
 * 无库沙盒/单测/ RPC 异常 → 回落上方进程内 Map（行为与旧实现逐字一致，不阻断主链）。
 */
export async function checkRateLimitDb(
  key: string,
  config: RateLimitConfig = RULE_DEFAULT,
  svc?: SupabaseClient,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  try {
    const client = svc ?? getServiceClient();
    const { data, error } = await client.rpc("consume_rate_limit", {
      p_key: key,
      p_window_ms: config.windowMs,
      p_max: config.maxRequests,
    });
    if (error) throw error;
    const row = (Array.isArray(data) ? data[0] : data) as
      | { allowed?: unknown; current_count?: unknown; reset_at?: unknown }
      | undefined;
    if (!row || typeof row.allowed !== "boolean") throw new Error("consume_rate_limit empty result");
    const resetMs = Date.parse(String(row.reset_at ?? ""));
    return {
      allowed: row.allowed,
      remaining: Math.max(0, config.maxRequests - Number(row.current_count ?? 0)),
      resetAt: Number.isFinite(resetMs) ? resetMs : Date.now() + config.windowMs,
    };
  } catch {
    return checkRateLimit(key, config);
  }
}

export function rateLimitResponse(resetAt: number): NextResponse {
  return NextResponse.json(
    { error: '请求过于频繁，请稍后再试' },
    {
      status: 429,
      headers: {
        'Retry-After': String(Math.ceil((resetAt - Date.now()) / 1000)),
        'X-RateLimit-Reset': String(resetAt),
      },
    },
  )
}
