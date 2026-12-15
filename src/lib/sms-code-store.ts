import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";

const smsCodes = new Map<string, { code: string; expiresAt: number; attempts: number }>();

/** 验证码连续错误锁定上限（批11）：错满即作废，须重新发送。 */
export const SMS_MAX_ATTEMPTS = 5;

export function setSmsCode(phone: string, code: string): void {
  smsCodes.set(phone, { code, expiresAt: Date.now() + 5 * 60 * 1000, attempts: 0 });
}

export function getSmsCode(phone: string): string | null {
  const entry = smsCodes.get(phone);
  if (!entry || entry.expiresAt < Date.now()) {
    smsCodes.delete(phone);
    return null;
  }
  return entry.code;
}

export function deleteSmsCode(phone: string): void {
  smsCodes.delete(phone);
}

export type SmsCodeCheck = "ok" | "wrong" | "locked" | "expired";

/** 恒定时间比对（长度不一致也做等长哑比对，不泄漏长度时序）。 */
export function timingSafeMatch(storedCode: string, givenCode: string): boolean {
  const stored = Buffer.from(storedCode, "utf8");
  const given = Buffer.from(String(givenCode ?? ""), "utf8");
  if (stored.length === given.length) return timingSafeEqual(stored, given);
  timingSafeEqual(stored, stored);
  return false;
}

/**
 * 恒定时间比对 + 失败计数锁定（批11）：
 * - 命中作答即删码（一次性）；错答 attempts+1，满 SMS_MAX_ATTEMPTS 立即作废并回 locked；
 * - 无码/过期回 expired；长度不一致不走 timingSafeEqual（先以等长缓冲做无用功再判负，时序不泄漏长度）。
 */
export function checkSmsCode(phone: string, code: string): SmsCodeCheck {
  const entry = smsCodes.get(phone);
  if (!entry || entry.expiresAt < Date.now()) {
    smsCodes.delete(phone);
    return "expired";
  }
  const matched = timingSafeMatch(entry.code, String(code ?? ""));
  if (matched) {
    smsCodes.delete(phone);
    return "ok";
  }
  entry.attempts += 1;
  if (entry.attempts >= SMS_MAX_ATTEMPTS) {
    smsCodes.delete(phone);
    return "locked";
  }
  return "wrong";
}

// ── 批13 DB 落库版（多实例共享；无库/异常回落上方内存实现，语义逐字一致）──

function resolveSvc(svc?: SupabaseClient): SupabaseClient | null {
  if (svc) return svc;
  try {
    return getServiceClient();
  } catch {
    return null;
  }
}

/** 落库写码（TTL 300s，覆盖既有码并重置尝试次数）；DB 不可用回落内存，返回 false 表示走了内存。 */
export async function setSmsCodeDb(phone: string, code: string, svc?: SupabaseClient): Promise<boolean> {
  const client = resolveSvc(svc);
  if (!client) {
    setSmsCode(phone, code);
    return false;
  }
  try {
    const now = new Date();
    const { error } = await client.from("sms_verification_codes").upsert(
      {
        phone,
        code,
        expires_at: new Date(now.getTime() + 300_000).toISOString(),
        attempts: 0,
        created_at: now.toISOString(),
      },
      { onConflict: "phone" },
    );
    if (error) throw error;
    return true;
  } catch {
    setSmsCode(phone, code);
    return false;
  }
}

/** 落库验码：恒定比对 + 错 5 次锁定作废（与内存版同一裁决表）；DB 不可用回落内存版。 */
export async function checkSmsCodeDb(phone: string, code: string, svc?: SupabaseClient): Promise<SmsCodeCheck> {
  const client = resolveSvc(svc);
  if (!client) return checkSmsCode(phone, code);
  try {
    const { data, error } = await client
      .from("sms_verification_codes")
      .select("code, expires_at, attempts")
      .eq("phone", phone)
      .maybeSingle();
    if (error) throw error;
    const row = data as { code?: string; expires_at?: string; attempts?: number } | null;
    if (!row?.code || !row.expires_at || Date.parse(row.expires_at) <= Date.now()) {
      await client.from("sms_verification_codes").delete().eq("phone", phone);
      return "expired";
    }
    if (timingSafeMatch(row.code, String(code ?? ""))) {
      await client.from("sms_verification_codes").delete().eq("phone", phone);
      return "ok";
    }
    const attempts = Number(row.attempts ?? 0) + 1;
    if (attempts >= SMS_MAX_ATTEMPTS) {
      await client.from("sms_verification_codes").delete().eq("phone", phone);
      return "locked";
    }
    await client.from("sms_verification_codes").update({ attempts }).eq("phone", phone);
    return "wrong";
  } catch {
    return checkSmsCode(phone, code);
  }
}
