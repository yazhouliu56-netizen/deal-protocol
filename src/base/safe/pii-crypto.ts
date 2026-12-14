/**
 * PII 密态加解密（批次 3b 自 src/lib/pii-encrypt.ts 平移，条文 #8 隐私血液）：
 * AES-256-GCM 认证加密 + 掩码工具。
 *
 * SERVER-ONLY：依赖 node:crypto 与进程环境变量 PII_ENCRYPTION_KEY（hex 32 字节），
 * 严禁进入客户端 bundle 或 base 纯函数考卷之外的浏览器路径。
 */

import { randomBytes, createCipheriv, createDecipheriv } from "crypto";

const ALGORITHM = "aes-256-gcm";
const ENCODING = "base64";

/**
 * Microkernel 2.0 战役 2：底座零 env——密钥改由组合根显式注入
 * （configurePiiEncryptionKey），API 装配层负责从环境变量读取并传入。
 */
let configuredPiiKey: Buffer | null = null;

export function configurePiiEncryptionKey(hexKey: string): void {
  const buf = Buffer.from(hexKey, "hex");
  // 仅接受合法 32 字节密钥；空串/非法长度视为"未配置"（交由 getKey 显式抛错）
  configuredPiiKey = buf.length === 32 ? buf : null;
}

function getKey(): Buffer {
  if (!configuredPiiKey) {
    throw new Error(
      "PII encryption key not configured: call configurePiiEncryptionKey() at composition root",
    );
  }
  return configuredPiiKey;
}

/** 组合根探针：密钥是否已成功注入（32 字节）。路由层前置检查用，绝不回显密钥本身。 */
export function isPiiEncryptionKeyConfigured(): boolean {
  return configuredPiiKey !== null;
}

/**
 * 是否为本模块的密文信封（iv:ciphertext:authTag 三段 base64，iv/tag 各 16 字节）。
 * 历史明文存量（真名等旧行）必然不满足该形状——据此区分新旧行，二者都不误伤。
 */
export function isEncryptedPIIEnvelope(value: string | null | undefined): boolean {
  if (!value || typeof value !== "string") return false;
  const parts = value.split(":");
  if (parts.length !== 3) return false;
  const isB64 = (s: string) => /^[A-Za-z0-9+/]+={0,2}$/.test(s);
  if (!parts.every(isB64)) return false;
  try {
    return Buffer.from(parts[0], ENCODING).length === 16 && Buffer.from(parts[2], ENCODING).length === 16;
  } catch {
    return false;
  }
}

/** 安全解码：信封 → 解密明文（失败/未配置回 null，绝不把密文当明文用）；历史明文原样返回。 */
export function resolvePiiPlaintext(value: string | null | undefined): string | null {
  if (value == null || value === "") return null;
  if (!isEncryptedPIIEnvelope(value)) return value;
  try {
    return decryptPII(value);
  } catch {
    return null;
  }
}

export function encryptPII(plaintext: string): string {
  const key = getKey();
  const iv = randomBytes(16);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(plaintext, "utf8", ENCODING);
  encrypted += cipher.final(ENCODING);
  const authTag = cipher.getAuthTag().toString(ENCODING);
  return iv.toString(ENCODING) + ":" + encrypted + ":" + authTag;
}

export function decryptPII(ciphertext: string): string {
  const key = getKey();
  const parts = ciphertext.split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed ciphertext envelope");
  }
  const iv = Buffer.from(parts[0], ENCODING);
  const encrypted = parts[1];
  const authTag = Buffer.from(parts[2], ENCODING);
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encrypted, ENCODING, "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

export function maskPII(value: string, visibleChars: number = 4): string {
  if (value.length <= visibleChars) return value;
  const visible = value.slice(-visibleChars);
  const masked = "*".repeat(value.length - visibleChars);
  return masked + visible;
}
