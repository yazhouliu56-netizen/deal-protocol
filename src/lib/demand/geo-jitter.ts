import { createHmac, randomBytes } from "node:crypto";

/**
 * 大厅地图点位脱敏抖动（不可逆加盐）：
 * 偏移由 HMAC-SHA256(secret, demand.id) 派生，密钥取服务端环境变量
 * GEO_JITTER_SECRET / PII_ENCRYPTION_KEY；未配置时用进程级随机盐
 * （重启即变、但同进程内稳定）。绝不再以公开 demand.id 作无密钥种子，
 * 杜绝由 id 反算精确坐标。
 */
let processSalt: string | null = null;

export function resolveGeoJitterSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.GEO_JITTER_SECRET?.trim() || env.PII_ENCRYPTION_KEY?.trim();
  if (configured) return configured;
  if (!processSalt) processSalt = randomBytes(32).toString("hex");
  return processSalt;
}

export function jitterPoint(
  id: string,
  lat: number,
  lng: number,
  secret: string = resolveGeoJitterSecret(),
): { lat: number; lng: number } {
  const digest = createHmac("sha256", secret).update(String(id)).digest();
  const dLat = (digest[0] / 255 - 0.5) * 0.03;
  const dLng = (digest[1] / 255 - 0.5) * 0.03;
  return { lat: lat + dLat, lng: lng + dLng };
}
