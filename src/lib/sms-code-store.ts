import { timingSafeEqual } from "node:crypto";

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
  const stored = Buffer.from(entry.code, "utf8");
  const given = Buffer.from(String(code ?? ""), "utf8");
  let matched = false;
  if (stored.length === given.length) {
    matched = timingSafeEqual(stored, given);
  } else {
    // 等长哑比对：消除长度差异带来的时序侧信道
    timingSafeEqual(stored, stored);
  }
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
