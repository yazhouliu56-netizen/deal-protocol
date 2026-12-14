import { configurePiiEncryptionKey, isPiiEncryptionKeyConfigured } from "@/base/safe/pii-crypto";

/**
 * PII 密钥组合根（批11）：API 装配层统一从环境变量注入底座（底座零 env）。
 * 返回是否可用；不可用时调用方必须写库前以结构化配置错误拒绝，绝不裸存明文、绝不通用 500 黑盒。
 * 幂等：每次路由入口调用即可（已注入同值不重复生效亦无害）。
 */
export function ensurePiiKeyConfigured(): boolean {
  const raw = process.env.PII_ENCRYPTION_KEY;
  if (!raw) return false;
  configurePiiEncryptionKey(raw);
  return isPiiEncryptionKeyConfigured();
}
