/**
 * 模块2 隐私分层：精确门牌 → 脱敏商圈（大厅公开面），完整地址只留履约链路。
 * 纯函数：剥离楼栋/单元/房号/楼层与联系方式，保留区/路/商圈/小区名级粒度。
 */

const PHONE_RE = /1[3-9]\d{9}/g;
const WECHAT_RE = /(微信|vx|wx|v信|加我|联系我)\s*[:：]?\s*[A-Za-z0-9_-]{4,}/gi;
const DOOR_RE =
  /第?\d+\s*(号楼|栋|幢|单元|室|户|号房|房间|楼层|门牌号?|层(?:\s*\d+)?(?:室|户|号)?)|\d+\s*单元\s*\d+\s*(室|户|号)?|\d+\s*(室|户)\b|T\s*\d+\s*座?|[A-Z]\s*座/g;
const TAIL_NOISE_RE = /[\s,，、·\-—–/]+$/;

/** 文本擦洗：手机号/微信号/精确门牌片段一律抹除（用于 description 与关注点摘要下发前）。 */
export function scrubSensitiveText(text: string | null | undefined): string {
  if (!text) return "";
  let t = String(text);
  t = t.replace(PHONE_RE, "***");
  t = t.replace(WECHAT_RE, "微信***");
  t = t.replace(DOOR_RE, "");
  return t.replace(/\s{2,}/g, " ").trim();
}

/**
 * 精确地址 → 脱敏商圈：
 * - 例「幸福家园3号楼2单元802室」→「幸福家园附近」
 * - 例「朝阳区国贸大厦3层3301室」→「朝阳区国贸大厦附近」
 * - 已粗粒度（小区/商圈名）直接补「附近」后缀语义。
 */
export function maskPublicArea(input: string | null | undefined): string {
  const raw = String(input ?? "").trim();
  if (!raw) return "附近区域";
  if (raw.includes("纯线上")) return "纯线上远程交付";
  let t = scrubSensitiveText(raw);
  // 门牌常见尾巴：单元后全截断 / 室户号尾巴 / 裸数字房号再清一遍
  t = t
    .replace(/\d+\s*单元.*$/, "")
    .replace(/\d+\s*(室|户|号)\s*$/, "")
    .replace(/\d{2,}\s*$/, "")
    .trim();
  t = t.replace(TAIL_NOISE_RE, "").replace(/[·・]\s*$/, "").trim();
  if (!t) return "附近区域";
  if (/附近|商圈|远程交付/.test(t)) return t;
  return `${t}附近`;
}

/** 是否看起来含精确门牌（发单桥分流 exact/public 时用）。 */
export function looksExactAddress(input: string | null | undefined): boolean {
  const t = String(input ?? "");
  return DOOR_RE.test(t) || /\d{3,}\s*(室|户|号)/.test(t) || /Room\s*\d+/i.test(t);
}
