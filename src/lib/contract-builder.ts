/**
 * 《智能协议》生成引擎（3B Task2 双保险，整合激活）：
 * - 保险 1（AI 主引擎）：统一网关 judge 复杂任务链生成人话版 Markdown 正文
 *   （金额/阶段/退款数字一律以给定结构化数据为准，LLM 不得改数）；
 * - 保险 2（结构化兜底合成器）：任一失败（超时/无 provider/JSON 坏）毫秒级
 *   切入确定性模板合成——条款 JSON 始终由协议投影（refundRules/evidence/佣金）
 *   与阶段计划确定性组装，任何情况都产出完整协议，绝不抛错卡死接单。
 *
 * generateFormalContractDoc 为存量兼容面（按 protocol 行生成文档+哈希存证）；
 * 接单主链走 generateSmartAgreement 并把 terms 落 contracts.terms。
 */
import { completeText } from "@/adapters/ai/gateway/engine";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { extractJsonObject } from "@/base/ai/json-extract";
import { renderRefundMarkdown } from "@/lib/contract/refund-display";
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain";
import type { ProtocolJSON } from "@/lib/contracts";
import {
  defaultSingleStage,
  stageAmounts,
  validateStagePlan,
  type StagePlanItem,
} from "@/base/stages/plan";

type ProtoDef = NonNullable<ReturnType<typeof import("@/base/order/protocol-definitions").getProtocol>>;

export interface SmartAgreementInput {
  demandTitle: string;
  description?: string | null;
  category?: string | null;
  bizParams?: Record<string, unknown> | null;
  startsAt?: string | null;
  amountYuan: number;
  stages: StagePlanItem[];
  ammoId?: string | null;
  /** 期望的协议定义 id（protocol_housekeeping 等）；缺省由 ammoId/category 派生。 */
  protocolDefId?: string | null;
  customerName?: string | null;
  providerName?: string | null;
}

export interface SmartTermsStage {
  title: string;
  weightPct: number;
  acceptance: string;
  amountYuan: number;
}

export interface SmartTerms {
  title: string;
  category: string | null;
  amountYuan: number;
  startsAt: string | null;
  bizParams: Record<string, unknown> | null;
  stages: SmartTermsStage[];
  refundRules: unknown[];
  evidence: Array<{ type: string; label: string; required: boolean }>;
  commission: {
    platform: number;
    satisfactionHold: number;
    /** 批11 三维抽佣快照：整单佣金（元）与有效费率，结算/预计到账同源读此。 */
    commissionYuan?: number;
    effectiveRate?: number;
    capped?: boolean;
    valueType?: string;
    /** 批20 四维快照扩展：场景/直签/计佣基数/材料剔除/复约次数（结算分摊与保底锚同源）。 */
    scene?: string;
    isDirectContract?: boolean;
    commissionableYuan?: number;
    materialExcludedYuan?: number;
    repeatCount?: number;
    highDisputeRisk?: boolean;
  };
  deliveryStandards: string[];
  customNotes: string | null;
  arbitrationAgreement: boolean;
  generatedBy: "llm" | "structured-fallback";
  ammoId: string | null;
  protocolDefId: string;
  /** 模块3 合同来源模式：A1_DIRECT 快接 / A2_QUOTE 报价接单 / B_SELECTED_QUOTE 多人选标。 */
  sourceMode?: string;
  /** 批17B 质保天数建约快照（结算起算，模板后改不追溯）；缺席/0=无质保。 */
  warrantyDays?: number;
  /** 批19B 材料模式快照：labor_only 纯人工 / all_inclusive 包工包料 / inspect_first 先检测定损。 */
  materialMode?: "labor_only" | "all_inclusive" | "inspect_first";
  /** 批19B 上门检测定损费快照（inspect_first 时托管内预设、可抵扣；建约锁定不追溯）。 */
  inspectionFeeYuan?: number;
  /** 批19C 多席位拓扑快照（缺席=1:1 默认）：one_to_many / many_to_one / many_to_many / buddy_meetup。 */
  topologyMode?: "one_to_many" | "many_to_one" | "many_to_many" | "buddy_meetup";
  demanderSlots?: number;
  providerSlots?: number;
  /** 批20 家庭护航快照：质保 +30 天加成与双倍保障标识（建约锁，老单缺席为无加成）。 */
  householdWarrantyBonusDays?: number;
  householdMemberDoubleProtection?: boolean;
  /** 第2A刀：家庭共享禁忌脱敏快照（建约时自 bizParams 摘取，入合同边界条款；缺席不渲染该行）。 */
  householdTaboos?: string[];
  /** 批21 纯线上保护快照：建约写 isRemote 与免费修改轮次（默认 3 次，退回整改递减）。 */
  isRemote?: boolean;
  maxFreeRevisions?: number;
  revisionsUsed?: number;
}

export interface SmartAgreementResult {
  markdown: string;
  terms: SmartTerms;
  source: "llm" | "structured-fallback";
  latencyMs: number;
}

/** ammoId → 可被 getProtocol 解析的协议定义 id（官方三弹直映射，其余按动态投影约定）。 */
export function deriveProtocolDefId(
  ammoId?: string | null,
  category?: string | null,
): string {
  const known: Record<string, string> = {
    "housekeeping-v1": "protocol_housekeeping",
    "meetup-social-v1": "protocol_meetup",
    "companion-v1": "protocol_dating",
  };
  if (ammoId && known[ammoId]) return known[ammoId];
  if (ammoId) return `protocol_${ammoId}`;
  const c = category ?? "";
  if (/约会|陪玩|dating/i.test(c)) return "protocol_dating";
  if (/社交|组局|拼桌|拼局/.test(c)) return "protocol_meetup";
  return "protocol_housekeeping";
}

async function resolveProtocolDef(
  input: SmartAgreementInput,
): Promise<{ defId: string; def?: ProtoDef }> {
  const defId = input.protocolDefId ?? deriveProtocolDefId(input.ammoId, input.category);
  try {
    const { getProtocol } = await import("@/base/order/protocol-definitions");
    const direct = getProtocol(defId);
    if (direct) return { defId: direct.id, def: direct };
    if (input.ammoId) {
      const byAmmo = getProtocol(input.ammoId);
      if (byAmmo) return { defId: byAmmo.id, def: byAmmo };
      // 8A 根因修复：种子/落库模板若不在内存池（进程重启后常见），回查 ammo_templates
      // 直查定义投影——此前此类合同 refundRules/evidence 恒为空数组，条款摘要无内容。
      // （loadAmmoTemplate 的装配校验对种子定义偏严不可靠，故直查投影兜底，不依赖注册成功。）
      try {
        const { loadAmmoTemplate } = await import("@/ammo/template-store");
        await loadAmmoTemplate(input.ammoId).catch(() => null);
        const inPool = getProtocol(input.ammoId);
        if (inPool) return { defId: inPool.id, def: inPool };
        const { getServiceClient } = await import("@/lib/supabase-client");
        const { projectDynamicAmmo } = await import("@/base/order/protocol-definitions");
        const { data } = await getServiceClient()
          .from("ammo_templates")
          .select("definition")
          .eq("ammo_id", input.ammoId)
          .eq("enabled", true)
          .maybeSingle();
        const defJson = (data as { definition?: Record<string, unknown> } | null)?.definition;
        if (defJson?.ammoId) {
          const dynamicDef = projectDynamicAmmo({
            ammoId: String(defJson.ammoId),
            category: String(defJson.category ?? input.category ?? "综合服务"),
            holographic: defJson,
          } as unknown as Parameters<typeof projectDynamicAmmo>[0]);
          return { defId: dynamicDef.id, def: dynamicDef as unknown as ProtoDef };
        }
      } catch {
        /* 库表不可达 → 空兜底（生成不中断） */
      }
    }
  } catch {
    // 注册表不可用 → def 缺省，条款以空规则兜底（生成不中断）
  }
  return { defId };
}

/** bizParams 中家庭禁忌摘取（数组/单串归一；仅作合同条款素材，脱敏在条款组装时统一做）。 */
function taboosFromBizParams(bp: Record<string, unknown> | null | undefined): string[] {
  const v = bp?.householdTaboos;
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && !!x.trim());
  return typeof v === "string" && v.trim() ? [v] : [];
}

/** bizParams 中居家禁忌（home_rules）摘取：domainFocus.guided 优先，其次顶层 homeRules。 */
function homeRulesFromBizParams(bp: Record<string, unknown> | null | undefined): string | null {
  const guided = (bp?.domainFocus as { guided?: unknown } | undefined)?.guided;
  if (Array.isArray(guided)) {
    const hit = guided.find((g) => (g as { key?: string })?.key === "home_rules") as { value?: unknown } | undefined;
    if (typeof hit?.value === "string" && hit.value.trim()) return hit.value.trim();
  }
  return typeof bp?.homeRules === "string" && bp.homeRules.trim() ? bp.homeRules.trim() : null;
}

/**
 * 第2A刀服务边界与禁垫资条款（线下入户默认；纯线上不适用）。
 * 静态正文刻意不写阿拉伯数字与金额标注，避免误触 validateContractMarkdownNumbers 围栏；
 * 家庭禁忌/居家约定为脱敏后单行文本（每项 ≤180 字）。
 */
export function safetyBoundaryClause(opts?: {
  onlineOnly?: boolean;
  householdTaboos?: readonly string[];
  homeRules?: string | null;
}): string {
  if (opts?.onlineOnly) return "";
  const clean = (s: string) => maskEvidencePii(s.replace(/[\n\r]+/g, " ")).trim().slice(0, 180);
  const taboos = [...new Set((opts?.householdTaboos ?? []).map(clean).filter(Boolean))];
  const homeRules = opts?.homeRules ? clean(opts.homeRules) : "";
  return `\n## 服务边界与禁垫资（上门服务默认要求）\n严禁服务方私自垫付药费、买菜或购物等任何款项；确需购买须由需求方线上自付或先走增项，服务方不得先垫后结。本单不含洗浴、扶抱、如厕及触碰分装药物等侵入性医疗行为，不含高空爬梯及超重搬运；超出约定范围的须另行协商增项。${taboos.length ? `\n家庭共享禁忌（脱敏提示）：${taboos.join("；")}` : ""}${homeRules ? `\n居家特别约定：${homeRules}` : ""}\n`;
}

function safetyClauseForTerms(terms: SmartTerms): string {
  const bp = (terms.bizParams ?? null) as Record<string, unknown> | null;
  if (bp?.onlineOnly === true) return "";
  return safetyBoundaryClause({
    householdTaboos: [...(terms.householdTaboos ?? []), ...taboosFromBizParams(bp)],
    homeRules: homeRulesFromBizParams(bp),
  });
}

function buildTerms(
  input: SmartAgreementInput,
  defId: string,
  def: ProtoDef | undefined,
  generatedBy: "llm" | "structured-fallback",
  deliveryStandards: string[],
): SmartTerms {
  const stages = validateStagePlan(input.stages).length === 0 ? input.stages : defaultSingleStage();
  const amounts = stageAmounts(input.amountYuan, stages);
  const householdTaboos = taboosFromBizParams(input.bizParams);
  return {
    title: input.demandTitle,
    category: input.category ?? null,
    amountYuan: input.amountYuan,
    startsAt: input.startsAt ?? null,
    bizParams: input.bizParams ?? null,
    stages: stages.map((s, i) => ({ ...s, amountYuan: amounts[i] ?? 0 })),
    refundRules: (def?.refundRules ?? []) as unknown[],
    evidence: (def?.evidence ?? []).map((e) => ({
      type: e.type,
      label: e.label,
      required: e.required,
    })),
    commission: {
      platform: def?.funding.fees.platform_commission ?? 0.15,
      satisfactionHold: def?.funding.fees.satisfaction_hold ?? 0,
    },
    deliveryStandards,
    customNotes: null,
    arbitrationAgreement: false,
    generatedBy,
    ammoId: input.ammoId ?? null,
    protocolDefId: defId,
    // 第2A刀：家庭禁忌快照入 terms（合同边界条款素材；bizParams 原样仍保留）
    ...(householdTaboos.length > 0 ? { householdTaboos } : {}),
    // 批21 纯线上单建约快照：onlineOnly 即远程单，写入免费修改轮次（默认 3 次）
    ...(input.bizParams?.onlineOnly === true
      ? { isRemote: true, maxFreeRevisions: 3, revisionsUsed: 0 }
      : {}),
  };
}

/** 批21 纯线上专属条款（法律全文必含；结构化合成与 LLM 正文尾部追加同源）。 */
export function remoteProtectionClause(maxFreeRevisions: number): string {
  const max = Number.isFinite(maxFreeRevisions) && maxFreeRevisions > 0 ? Math.floor(maxFreeRevisions) : 3;
  return `\n## 纯线上远程交付专属保护（远程单）\n1. 交付防盗与预览锁：纯线上交付的图片/文件凭证在验收前仅作平台受控预览（带平台防盗水印、不可下载原文件）；需求方点击【确认验收并放款】后自动解锁完整原文件下载权限。\n2. 免费修改轮次：本合同含 ${max} 次免费修改（退回整改逐次递减并同步展示剩余次数）；超出次数后，双方通过轻量增项协商约定追加工时与费用，协商一致并补足托管后继续。\n3. 保密与知识产权：双方对履约中知悉的对方保密信息（个人信息、商业资料、未公开内容）负保密义务，保密期至交付完成后二年；交付成果的知识产权按本合同交付范围归需求方所有，服务方既往工具、模板与通用经验的权利不因本合同转移。\n4. 远程协同时长计费边界：远程实时协同（语音/视频/在线协作）的计时以双方确认的协同时段为界，约定窗口内费用已含在合同额内；超出约定窗口的续时须经双方另行协商确认后计费，未确认不计费、不得先行续时后结算。\n`;
}

function renderRefundLines(rules: unknown[], amountYuan?: number): string {
  // 8A：与页面同源的人话分组（责任方分段 + 按本单金额折算），不再直出阶段号数组。
  return renderRefundMarkdown(rules, amountYuan);
}

/**
 * 模块3 正文实时重生成：协商/确认后以最新 terms 确定性重建 Markdown 全文，
 * 杜绝"卡片新价、全文旧价"。走模板路径（数字逐字来自 terms，不再调 LLM）。
 */
export function buildContractMarkdownFromTerms(terms: SmartTerms, description?: string | null): string {
  // 缺字段旧数据/测试替身归一化：重生成永不因条款残缺抛错
  const safe: SmartTerms = {
    ...terms,
    title: terms.title || "服务订单",
    amountYuan: typeof terms.amountYuan === "number" ? terms.amountYuan : 0,
    stages: Array.isArray(terms.stages) ? terms.stages : [],
    refundRules: Array.isArray(terms.refundRules) ? terms.refundRules : [],
    evidence: Array.isArray(terms.evidence) ? terms.evidence : [],
    commission: terms.commission ?? { platform: 0.15, satisfactionHold: 0 },
    customNotes: terms.customNotes ?? null,
  };
  return buildFallbackMarkdown(
    {
      demandTitle: safe.title,
      description: description ?? null,
      category: safe.category,
      bizParams: safe.bizParams,
      startsAt: safe.startsAt,
      amountYuan: safe.amountYuan,
      stages: safe.stages,
      ammoId: safe.ammoId,
    },
    safe,
  );
}

function buildFallbackMarkdown(input: SmartAgreementInput, terms: SmartTerms): string {
  const stageLines = terms.stages
    .map((s, i) => `${i + 1}. ${s.title}（¥${s.amountYuan}，验收标准：${s.acceptance}）`)
    .join("\n");
  const evidenceLines = terms.evidence.length
    ? terms.evidence.map((e) => `- ${e.label}${e.required ? "（必填）" : ""}`).join("\n")
    : "- 完工照片";
  // 批19B：材料模式与检测费约定（建约快照入全文；模式缺席不渲染本节）
  const materialClause = (() => {
    const mode = terms.materialMode;
    if (mode === "labor_only") {
      return `\n## 材料与检测费约定（纯人工模式）\n本合同为纯人工安装/维修，用户自备材料与配件；若因自备配件错漏、型号不符无法完成安装，仍须支付基础空跑/上门检测费 ¥${Number(terms.inspectionFeeYuan ?? 0)}（到场检测后按约结清），剩余托管款按约退回。现场确需增项的，服务方须先发起增项单（工时费/材料费明细+故障照片），买家确认补足托管后方可施工。\n`;
    }
    if (mode === "inspect_first") {
      return `\n## 材料与检测费约定（先上门检测定损）\n本合同为先检测后施工模式：托管资金内预设上门检测定损费 ¥${Number(terms.inspectionFeeYuan ?? 0)}。继续维修时检测费直接抵扣总价；若买家决定不修，仅结清该检测费、剩余托管款原路退回。检测发现新增工时/材料需求的，服务方须先发起增项单（附故障照片与小票），买家确认补足托管后方可施工。\n`;
    }
    if (mode === "all_inclusive") {
      return `\n## 材料与检测费约定（一口价包工包料）\n本合同为包工包料一口价：约定范围内工时与材料均含在合同额内。现场确需超出原约定的新增工时/材料时，服务方须先发起增项单（附故障照片与小票），买家确认补足托管后方可施工，不得先行施工后加价。\n`;
    }
    return "";
  })();
  // 批19A：线下入户默认履约要求——收尾打扫整洁、恢复原貌并留收尾对比照（纯线上单不适用）
  const isOnlineOnly = (terms.bizParams as { onlineOnly?: unknown } | null)?.onlineOnly === true;
  const cleanupClause = isOnlineOnly
    ? ""
    : `\n## 现场收尾整洁（线下入户默认要求）\n服务结束前，服务方须打扫收尾、清理垃圾并恢复现场整洁原貌，交验时留存收尾对比照并勾选收尾整洁自检；未清理干净或未恢复原貌的，买家可直接退回整改、要求重清后再交验。\n`;
  // 批21 纯线上保护条款：terms 快照（含重生成路径的旧单回落 bizParams）触发
  const remoteClause =
    terms.isRemote === true || isOnlineOnly
      ? remoteProtectionClause(Number(terms.maxFreeRevisions ?? 3))
      : "";
  return `# 智能协议 · ${terms.title}

订单金额：¥${terms.amountYuan}${terms.startsAt ? `\n约定开始：${terms.startsAt}` : ""}${input.description ? `\n需求描述：${input.description}` : ""}

## 交付与验收
${stageLines}
${terms.customNotes ? `\n## 特别约定\n${terms.customNotes}\n` : ""}
## 款项托管与结算
全款先行托管至平台，验收通过后按阶段放款至服务方；平台抽佣 ${Math.round(terms.commission.platform * 100)}%。

## 取消与退款（违约规则）
${renderRefundLines(terms.refundRules, terms.amountYuan)}

## 履约证据
${evidenceLines}
${materialClause}${cleanupClause}${safetyClauseForTerms(terms)}${remoteClause}
${Number(terms.warrantyDays ?? 0) > 0 ? `\n## 质保期（售后保障）\n自合同结算之日起 ${Math.floor(Number(terms.warrantyDays))} 天为质保期。质保期内，原交付范围内出现不符合约定情形的，需求方可凭问题照片发起免费返修（每合同最多 2 次、同一时间仅 1 张在途），服务方应在 48 小时内响应；服务方认为超出原合同范围的，可传图申辩并经平台复核认定。\n` : ""}
## 争议处理
发生争议时，平台依据本协议、履约证据与双方约定进行裁决；双方确认本协议即视为同意平台仲裁条款。

（本协议由平台结构化模板即时合成，编号条款与正式合同同等效力。）`;
}

export interface ContractNumbersExpectation {
  amountYuan: number;
  warrantyDays?: number | null;
}

function amountTokenVariants(amount: number): string[] {
  const cents = Math.round(amount * 100);
  const yuan = Math.floor(cents / 100);
  const frac = cents % 100;
  const variants = new Set<string>();
  for (const intPart of [String(yuan), yuan.toLocaleString("en-US")]) {
    variants.add(intPart);
    variants.add(`${intPart}.${String(frac).padStart(2, "0")}`);
    if (frac % 10 === 0) variants.add(`${intPart}.${frac / 10}`);
  }
  return [...variants];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsAmountToken(markdown: string, amount: number): boolean {
  return amountTokenVariants(amount).some((v) =>
    new RegExp(`(?<![\\d.])${escapeRegExp(v)}(?![\\d])`).test(markdown),
  );
}

/**
 * 全站重整第 4A 批硬数字围栏：LLM 正文必须出现订单金额的精确数字 token；
 * 标注为合同/订单/协议金额的数字必须与入库金额完全一致（分级比对）；
 * 质保天数标注必须与快照一致（快照 0 时禁止任何正数质保天数承诺，快照 >0 时必须出现）。
 * 任一不符/缺失返回 false，调用方立即回落确定性模板，消灭金额/天数幻觉。
 */
export function validateContractMarkdownNumbers(
  markdown: string,
  exp: ContractNumbersExpectation,
): boolean {
  const md = String(markdown ?? "");
  if (!md.trim()) return false;
  const expectedAmount = Number(exp.amountYuan);
  if (!Number.isFinite(expectedAmount) || expectedAmount < 0) return false;
  // 金额为 0 = 无权威金额的存量兼容路径（generateFormalContractDoc 无 budget 时），
  // 不做金额围栏；真实订单金额恒 >0，围栏全额生效。质保校验不受此豁免影响。
  if (expectedAmount > 0) {
    if (!containsAmountToken(md, expectedAmount)) return false;
    const amountLabelRe =
      /(?:合同金额|订单金额|协议金额|合同总价|服务总价|总金额|金额总计)[^\d¥￥]{0,12}[¥￥]?\s*([\d][\d,]*(?:\.\d{1,2})?)/g;
    for (const m of md.matchAll(amountLabelRe)) {
      const v = Number.parseFloat(m[1].replace(/,/g, ""));
      if (!Number.isFinite(v) || Math.abs(v - expectedAmount) > 0.005) return false;
    }
  }

  const expectedDays = Math.max(0, Math.floor(Number(exp.warrantyDays ?? 0) || 0));
  const dayRe = /(?:质保期|保修期|质保|保修)[^\d]{0,12}(\d{1,4})\s*天/g;
  let sawDayClaim = false;
  for (const m of md.matchAll(dayRe)) {
    sawDayClaim = true;
    if (Number.parseInt(m[1], 10) !== expectedDays) return false;
  }
  if (expectedDays > 0 && !sawDayClaim) return false;
  return true;
}

async function tryLlmMarkdown(
  input: SmartAgreementInput,
  terms: SmartTerms,
): Promise<{ markdown: string; deliveryStandards: string[] } | null> {
  const systemPrompt = `你是 OTO 本地服务平台的智能协议起草师。根据给定的结构化条款数据生成人话版协议 Markdown 正文。
铁律：金额、阶段、退款数字必须与给定数据逐字一致，严禁改动任何数字或新增收费项；只输出 JSON {"markdown":"...","deliveryStandards":["交付标准一句话",...]}，不要 markdown 围栏包裹整个 JSON。`;
  const rawUserPrompt = [
    `订单标题：${input.demandTitle}`,
    input.description ? `需求描述：${input.description}` : "",
    input.customerName ? "需求方：甲方（真实姓名不入模）" : "",
    input.providerName ? "服务方：乙方（真实姓名不入模）" : "",
    `协议金额（元）：${terms.amountYuan}`,
    `质保天数：${Math.max(0, Math.floor(Number(terms.warrantyDays ?? 0) || 0))}天（0 表示本合同无质保期，正文禁止写入任何质保天数承诺；大于 0 必须逐字写明该天数）`,
    terms.startsAt ? `约定开始：${terms.startsAt}` : "",
    `阶段计划：${terms.stages.map((s) => `${s.title}=¥${s.amountYuan}(${s.acceptance})`).join("；")}`,
    `退款规则：${renderRefundLines(terms.refundRules, terms.amountYuan)}`,
    `证据要求：${terms.evidence.map((e) => e.label).join("、") || "完工照片"}`,
    `平台抽佣：${Math.round(terms.commission.platform * 100)}%`,
    input.bizParams ? `动态约定参数：${JSON.stringify(input.bizParams).slice(0, 600)}` : "",
    "请据此写完整协议正文（含交付验收、托管结算、违约退款、证据、争议五部分），正文控制在 900 字以内。",
  ]
    .filter(Boolean)
    .join("\n");
  const userPrompt = scrubPiiForModel(rawUserPrompt, [
    ...(input.customerName ? [{ value: input.customerName, placeholder: "甲方" }] : []),
    ...(input.providerName ? [{ value: input.providerName, placeholder: "乙方" }] : []),
  ]);

  const outcome = await completeText({
    task: "judge",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.3,
    maxTokens: 2048,
    timeoutMs: 20_000,
    jsonMode: true,
  });
  if (!outcome.ok) return null;
  try {
    const parsed = extractJsonObject<{ markdown?: unknown; deliveryStandards?: unknown }>(outcome.content);
    if (!parsed) return null;
    if (typeof parsed.markdown !== "string" || parsed.markdown.trim().length < 120) return null;
    // 硬数字围栏：核心金额/质保天数任一缺失或篡改 → 回落确定性模板（fail-safe）。
    if (!validateContractMarkdownNumbers(parsed.markdown, {
      amountYuan: terms.amountYuan,
      warrantyDays: terms.warrantyDays ?? 0,
    })) return null;
    const standards = Array.isArray(parsed.deliveryStandards)
      ? parsed.deliveryStandards.filter((s): s is string => typeof s === "string").slice(0, 10)
      : [];
    return { markdown: parsed.markdown, deliveryStandards: standards };
  } catch {
    return null;
  }
}

/** 双保险主入口：永不抛错。LLM 失败 → 结构化合成兜底。 */
export async function generateSmartAgreement(
  input: SmartAgreementInput,
): Promise<SmartAgreementResult> {
  const startedAt = Date.now();
  const { defId, def } = await resolveProtocolDef(input);
  const baseStandards = (validateStagePlan(input.stages).length === 0 ? input.stages : defaultSingleStage()).map(
    (s) => s.acceptance,
  );

  let terms = buildTerms(input, defId, def, "structured-fallback", baseStandards);
  try {
    const llm = await tryLlmMarkdown(input, terms);
    if (llm) {
      if (llm.deliveryStandards.length > 0) {
        terms = { ...terms, generatedBy: "llm", deliveryStandards: llm.deliveryStandards };
      } else {
        terms = { ...terms, generatedBy: "llm" };
      }
      // 批21+第2A刀：LLM 正文不改数，纯线上保护与线下服务边界条款由模板确定性尾部追加
      const markdown = `${llm.markdown}${terms.isRemote === true ? remoteProtectionClause(Number(terms.maxFreeRevisions ?? 3)) : ""}${safetyClauseForTerms(terms)}`;
      return { markdown, terms, source: "llm", latencyMs: Date.now() - startedAt };
    }
  } catch {
    /* 保险 2 无缝切换 */
  }
  return {
    markdown: buildFallbackMarkdown(input, terms),
    terms,
    source: "structured-fallback",
    latencyMs: Date.now() - startedAt,
  };
}

/* ---------------- 存量兼容面：正式合同文档 + 哈希存证 ---------------- */

interface ContractDoc {
  markdown: string;
  html: string;
  hash: string;
}

async function sha256Hex(data: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function generateFormalContractDoc(
  protocol: Partial<ProtocolJSON> & { id?: string; demander_id?: string },
): Promise<ContractDoc | null> {
  if (!protocol.id) return null;

  const catFields = (protocol.category_fields ?? {}) as Record<string, unknown>;
  const stages = Array.isArray(catFields.stages)
    ? (catFields.stages as StagePlanItem[])
    : defaultSingleStage();
  const amount = Number(catFields.budget ?? (protocol as unknown as Record<string, unknown>).final_price ?? 0) || 0;

  const { markdown, terms } = await generateSmartAgreement({
    demandTitle: String(catFields.title ?? protocol.category ?? "服务订单"),
    description: String((protocol.core_fields as Record<string, unknown> | undefined)?.description ?? ""),
    category: protocol.category ?? null,
    bizParams: (catFields.bizParams as Record<string, unknown>) ?? null,
    startsAt: typeof catFields.startsAt === "string" ? catFields.startsAt : null,
    amountYuan: amount,
    stages,
    ammoId: typeof catFields.ammoId === "string" ? catFields.ammoId : null,
  });

  const html = markdown
    .replace(/^### (.+)$/gm, "<h3>$1</h3>")
    .replace(/^## (.+)$/gm, "<h2>$1</h2>")
    .replace(/^# (.+)$/gm, "<h1>$1</h1>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\n{2,}/g, "\n")
    .replace(/\n/g, "<br>\n");

  const hash = await sha256Hex(markdown);

  try {
    await appendEvidence({
      protocolId: protocol.id,
      eventType: "CONTRACT_DOC_HASH",
      payload: { contract_doc_hash: hash, category: protocol.category ?? null },
      capturedBy: protocol.demander_id,
    });
  } catch {
    /* 存证失败不阻断文档产出（调用方仍得到 markdown/hash） */
  }

  void terms;
  return { markdown, html, hash };
}
