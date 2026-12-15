/**
 * 批17B 超范围申辩 AI 初审建议（确定性信号纯函数，与模块10 规则小法官同族）：
 * 结合原合同类目、需求方申请文字、服务方申辩文字与双方举证完整度给出建议档，
 * 只供管理员裁定参考——申辩期间不扣分，裁定权在管理员（/admin/disputes 质保复核区）。
 */
export interface WarrantyScopeAdvice {
  recommendation: "uphold_scope" | "in_warranty" | "manual";
  score: number;
  rationale: string[];
}

const SCOPE_PATTERNS: Array<[RegExp, string]> = [
  [/超范围|超出.{0,8}(约定|合同|范围)|不在.{0,8}范围|不属于.{0,8}(本次|原合同|约定)/, "服务方明确主张超出原合同约定范围"],
  [/新损坏|另一处|其他部位|新的问题|与本次无关|非本次施工/, "服务方指认系新损坏/另一部位问题"],
  [/人为破坏|使用不当|自行改动|第三方损坏/, "服务方主张系人为或第三方原因"],
];

const RECURRENCE_PATTERNS: Array<[RegExp, string]> = [
  [/复发|未修好|没修好|仍漏|继续漏|问题依旧|原位置|同一处/, "需求方描述指向原问题复发/未修复"],
  [/没达到|未达标|效果差|不满意原/, "需求方主张原交付未达约定效果"],
];

const CATEGORY_WORDS = ["装修", "水电", "家电", "保洁", "按摩", "跑腿", "陪护", "看护"];

export function adviseWarrantyScope(input: {
  contractCategory?: string | null;
  claimReason: string;
  providerReason: string;
  customerPhotoCount: number;
  providerPhotoCount: number;
}): WarrantyScopeAdvice {
  const rationale: string[] = [];
  let score = 50;
  const providerText = String(input.providerReason ?? "");
  const claimText = String(input.claimReason ?? "");

  for (const [re, label] of SCOPE_PATTERNS) {
    if (re.test(providerText)) {
      score += 20;
      rationale.push(label);
    }
  }
  for (const [re, label] of RECURRENCE_PATTERNS) {
    if (re.test(claimText) || re.test(providerText)) {
      score -= 20;
      rationale.push(label);
    }
  }
  const cat = String(input.contractCategory ?? "");
  const otherCats = CATEGORY_WORDS.filter((w) => providerText.includes(w) && !cat.includes(w));
  if (otherCats.length > 0) {
    score += 10;
    rationale.push(`服务方申辩指向其他工种（${otherCats.join("/")}），与原合同类目（${cat || "未注明"}）不一`);
  }
  if (input.customerPhotoCount > 0 && input.providerPhotoCount > 0) {
    rationale.push("双方均已附照片举证，证据链完整可供复核比对");
  } else if (input.customerPhotoCount === 0) {
    rationale.push("需求方未附问题照片（本单应已拦截，出现即异常）");
  }
  if (input.providerPhotoCount === 0) {
    rationale.push("服务方申辩未附现场照片，举证完整度不足");
    score -= 10;
  }
  score = Math.max(0, Math.min(100, score));
  const recommendation = score >= 65 ? "uphold_scope" : score <= 35 ? "in_warranty" : "manual";
  if (rationale.length === 0) rationale.push("双方文字均未命中明确的超范围或复发信号，建议人工复核");
  return { recommendation, score, rationale };
}
