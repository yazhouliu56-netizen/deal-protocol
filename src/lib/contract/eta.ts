/**
 * 批18 买家侧轻 ETA 纯逻辑核：只出「公里档位 + 预计分钟」，绝不下发任何经纬度数值。
 * 距离为服务方当前位置（既有 provider location 心跳 POINT）与订单坐标的直线距离（粗粒度展示用）。
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * 解析 provider_categories.current_location：
 * PostgREST 对 geometry 列回 EWKB 十六进制（如 0101000020E6100000<lng f64 LE><lat f64 LE>），
 * 少数路径回 WKT 文本 POINT(lng lat)——双格式兼容，解析失败回 null（ETA 降级无距离档）。
 */
export function parsePointWkt(raw: unknown): LatLng | null {
  if (typeof raw !== "string" || !raw) return null;
  const m = raw.match(/POINT\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i);
  if (m) {
    const lng = Number(m[1]);
    const lat = Number(m[2]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  }
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length >= 42) {
    try {
      const buf = Buffer.from(raw, "hex");
      const littleEndian = buf[0] === 1;
      const off = (buf.readUInt32BE(1) & 0x80000000) !== 0 ? 9 : 5;
      // 跳过 SRID（标志位 0x20000000 置位时随后 4 字节为 SRID）
      const typeWord = littleEndian ? buf.readUInt32LE(1) : buf.readUInt32BE(1);
      const dataOff = off + ((typeWord & 0x20000000) !== 0 ? 4 : 0);
      const lng = littleEndian ? buf.readDoubleLE(dataOff) : buf.readDoubleBE(dataOff);
      const lat = littleEndian ? buf.readDoubleLE(dataOff + 8) : buf.readDoubleBE(dataOff + 8);
      return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    } catch {
      return null;
    }
  }
  return null;
}

export interface DistanceBand {
  label: string;
  minKm: number;
  maxKm: number | null;
}

/** 公里档位（粗粒度）：档位外不暴露更精细的距离数值。 */
export function distanceBand(km: number): DistanceBand {
  if (!Number.isFinite(km) || km < 0) return { label: "", minKm: 0, maxKm: null };
  if (km < 1) return { label: "约不到 1 公里", minKm: 0, maxKm: 1 };
  if (km < 3) return { label: "约 1–3 公里", minKm: 1, maxKm: 3 };
  if (km < 5) return { label: "约 3–5 公里", minKm: 3, maxKm: 5 };
  if (km < 10) return { label: "约 5–10 公里", minKm: 5, maxKm: 10 };
  return { label: "约 10 公里以上", minKm: 10, maxKm: null };
}

/** 预计到达分钟数（默认按 30km/h 城市速度粗估，5 分钟起步、5 的倍数）。 */
export function etaMinutesFor(km: number, speedKmh = 30): number {
  if (!Number.isFinite(km) || km < 0) return 0;
  const raw = (km / Math.max(1, speedKmh)) * 60;
  return Math.max(5, Math.round(raw / 5) * 5);
}

export function etaClockLabel(nowMs: number, etaMinutes: number): string {
  const d = new Date(nowMs + etaMinutes * 60_000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export type EtaStepState = "done" | "current" | "todo";
export interface EtaStep {
  key: "accepted" | "enroute" | "arrived" | "serving" | "submitted";
  label: string;
  state: EtaStepState;
  detail?: string;
}

/**
 * 时间线五步：已接单 → 在途（仅 DEPARTED 显示档位/ETA）→ 已到场 → 服务中 → 已交验。
 * demandStatus 为 demands 镜像状态；hasSubmittedProof 由里程碑 submitted_at 存在性给出。
 */
export function buildEtaSteps(input: {
  demandStatus: string | null | undefined;
  hasSubmittedProof: boolean;
  distanceKm: number | null;
  nowMs?: number;
}): EtaStep[] {
  const status = String(input.demandStatus ?? "").toUpperCase();
  const nowMs = input.nowMs ?? Date.now();
  const enrouteDetail = (() => {
    if (status !== "DEPARTED" || input.distanceKm == null) return undefined;
    const band = distanceBand(input.distanceKm);
    const mins = etaMinutesFor(input.distanceKm);
    return `距您${band.label}，正在赶来 · 预计 ${etaClockLabel(nowMs, mins)} 到达`;
  })();
  const rank: Record<string, number> = { ASSIGNED: 0, BOOKED: 0, DEPARTED: 1, ARRIVED: 2, STARTED: 3 };
  const currentIdx = input.hasSubmittedProof ? 4 : (rank[status] ?? 0);
  const keys: EtaStep["key"][] = ["accepted", "enroute", "arrived", "serving", "submitted"];
  const labels: Record<EtaStep["key"], string> = {
    accepted: "已接单",
    enroute: "在途赶来",
    arrived: "已到场核销",
    serving: "服务进行中",
    submitted: "已完工交验",
  };
  return keys.map((key, i) => ({
    key,
    label: labels[key],
    state: i < currentIdx ? "done" : i === currentIdx ? "current" : "todo",
    detail: key === "enroute" ? enrouteDetail : undefined,
  }));
}
