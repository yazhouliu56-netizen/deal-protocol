/**
 * 防逃单温柔检测纯函数（13B）：识别"脱离平台私下交易"引导话术。
 * 原则：不阻断发送、不误杀正常留电话/门牌约定见面；命中仅打标 compliance_flag='anti_bypass'
 * 并在响应与气泡下附温柔担保安全提示。判定必须同时含「转移渠道」与「交易意图」两要素。
 */

const CHANNEL_RE = /微信|vx|wx|qq|QQ|电话|手机|支付宝|银行卡|线下|私下|脱离平台|绕开平台|平台外/;
// 模块6 去噪：「联系我」是正常约见表达（如"留电话联系我确认门牌"），移出高危意图词，
// 组合判定只认带交易动作的意图，避免误伤约定联系方式；强规则另行精准拦截真私转引导。
const INTENT_RE = /转账|付款|打款|打钱|汇款|收款|私转|直接付|先付|定金|加我|加个|聊聊|交易|省手续费|免佣金|取消订单|绕开|脱离/;

export interface BypassCheck {
  flagged: boolean;
  reasons: string[];
}

/** 命中条件：渠道词 + 交易意图词同现（允许少量间隔字），且非纯联系方式告知。 */
export function detectBypassRisk(text: string | null | undefined): BypassCheck {
  const t = String(text ?? "");
  if (!t.trim()) return { flagged: false, reasons: [] };
  const reasons: string[] = [];

  const strong = [
    { re: /加\s*(微信|vx|wx|qq)\s*(私转|转账|付款|付钱|交易|聊聊)|私转|脱离平台|绕开平台|平台外(交易|付款|转账)|线下(付款|转账|交易|付)/i, label: "引导脱离平台私下交易" },
    { re: /取消订单.{0,8}(转账|付款|打款|私下付)|撤单.{0,6}(转账|付款)/, label: "诱导取消订单后私下付款" },
    { re: /(转账|付款|打款|汇款)到(我|微信|支付宝|银行卡)|直接(付|打款|转账)给(我|微信)|先付.{0,6}(定金|押金).{0,10}(微信|支付宝|银行卡)/, label: "引导平台外直接付款" },
    { re: /省手续费.{0,10}(私下|线下|微信|支付宝)|免佣金.{0,10}(私下|线下)/, label: "以省手续费为名引导私下交易" },
  ];
  for (const s of strong) {
    if (s.re.test(t) && !reasons.includes(s.label)) reasons.push(s.label);
  }

  // 组合判定：渠道词与意图词在同一句内共现（中间间隔 ≤14 字）。
  if (reasons.length === 0 && CHANNEL_RE.test(t) && INTENT_RE.test(t)) {
    const ch = t.match(CHANNEL_RE);
    const it = t.match(INTENT_RE);
    if (ch && it && ch.index != null && it.index != null && Math.abs(ch.index - it.index) <= 20) {
      reasons.push("疑似引导脱离平台交易");
    }
  }

  return { flagged: reasons.length > 0, reasons };
}

export const ANTI_BYPASS_NOTICE =
  "🛡️ 安全提示：请通过平台全款担保交易，切勿私下提前转账，以防钱款与售后失去保障。";
