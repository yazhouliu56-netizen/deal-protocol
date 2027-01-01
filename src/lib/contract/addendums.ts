import type { SupabaseClient } from "@supabase/supabase-js";
import { buildContractMarkdownFromTerms } from "@/lib/contract-builder";
import { writeSystemEvent } from "@/lib/chat/system-event";
import { extractJsonObject } from "@/base/ai/json-extract";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import { resolveProxyPayEligibility } from "@/lib/household/proxy-pay";
import { selectPayerAdminIds } from "@/lib/household/core";

type Svc = SupabaseClient;

/**
 * 批19B 合同增项单服务（Change Order 2.0）：
 * - 发起：仅 HELD 履约中合同的服务方；金额明细 + 至少 1 张故障实况照（小票照可选，AI 初核合理性提示）；
 * - 同意两步：accept 只翻 accepted_unpaid；真实支付到账后经 confirmAddendumPaid
 *   原子增额（合同额/末期额/全文同步，RPC 单事务，缺 RPC fail-closed）；
 * - 不修仅结检测费：放款检测费入钱包 + 余款经统一 refundEscrow 原路退回 + 结案；
 * - 拒绝：仅标记，带全套照片/小票可入争议。
 * 状态推进一律 CAS（pending → 终态），防重复处置双花。
 */
export class AddendumError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type MaterialMode = "labor_only" | "all_inclusive" | "inspect_first";

export function normalizeMaterialMode(v: unknown): MaterialMode | null {
  return v === "labor_only" || v === "all_inclusive" || v === "inspect_first" ? v : null;
}

export function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

/** 结构化金额校验：工时/材料均须 ≥0 且合计 >0（分）。 */
export function validateAddendumAmounts(extraLaborYuan: number, extraMaterialYuan: number): { labor: number; material: number; total: number } {
  const labor = round2(extraLaborYuan);
  const material = round2(extraMaterialYuan);
  if (!Number.isFinite(labor) || !Number.isFinite(material) || labor < 0 || material < 0) {
    throw new AddendumError("INVALID_AMOUNT", 400, "增项金额须为不小于 0 的数字");
  }
  const total = round2(labor + material);
  if (!(total > 0)) throw new AddendumError("INVALID_AMOUNT", 400, "增项金额合计须大于 0");
  return { labor, material, total };
}

export function cleanPhotoList(input: unknown, maxItems: number): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const v of input) {
    if (typeof v !== "string") continue;
    const s = v.trim();
    if (!s || s.length > 2_000_000) continue;
    if (!s.startsWith("data:image/") && !s.startsWith("https://")) continue;
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

interface ContractRow {
  id: string;
  customer_id: string | null;
  provider_id: string | null;
  amount: number | null;
  fund_status: string | null;
  terms?: unknown;
  /** 第4A刀：家庭归属（代付响应/通知经 proxy-pay 判定）。 */
  account_group_id?: string | null;
}

function parseTerms(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

export interface ReceiptPriceCheckResult {
  verdict: "reasonable" | "review" | "unavailable";
  note: string;
  /** 4B：是否真走了视觉核图（无图/无视觉 Key 时为 false，note 同步如实标注未走视觉核图）。 */
  visionChecked?: boolean;
  /** 视觉识别的实付金额（元）；未识别为 null。 */
  recognizedAmountYuan?: number | null;
}

/**
 * 有真实小票图时真看图初核（4B）：视觉模型识别清晰度/实付金额/品类，本地确定性比对申报材料费；
 * 视觉不可用或无图回落既有文本/启发路径并如实标注未走视觉核图。保密：伴随文本过脱敏（助手内再脱敏）。
 */
async function priceCheckByVision(input: {
  extraLaborYuan: number;
  extraMaterialYuan: number;
  category?: string | null;
  receiptPhotos: string[];
}): Promise<ReceiptPriceCheckResult | null> {
  try {
    const { callVisionModel } = await import("@/lib/ai/vision-router");
    const r = await callVisionModel({
      systemText: "你是维修材料小票初核员。直接查看小票图片：判断是否清晰可读、识别实付金额（元）与品类。只回 JSON：{\"clear\":true/false,\"recognizedAmountYuan\":实付金额数字或null,\"categoryMatch\":true/false,\"note\":\"一句话提示\"}。",
      text: `申报类目：${input.category ?? "维修"}\n申报新增工时费：¥${input.extraLaborYuan}\n申报材料费：¥${input.extraMaterialYuan}`,
      images: input.receiptPhotos.slice(0, 2),
      temperature: 0,
      maxTokens: 240,
      timeoutMs: 4000,
    });
    if (!r) return null;
    const p = extractJsonObject<{
      clear?: unknown; recognizedAmountYuan?: unknown; categoryMatch?: unknown; note?: unknown;
    }>(r.content);
    if (!p) return null;
    const recognizedRaw = Number(p.recognizedAmountYuan);
    const recognized = Number.isFinite(recognizedRaw) && p.recognizedAmountYuan != null && String(p.recognizedAmountYuan).trim() !== ""
      ? Math.round(recognizedRaw * 100) / 100
      : null;
    const note = scrubPiiForModel(typeof p.note === "string" ? p.note.slice(0, 120) : "");
    const tolerance = Math.max(1, input.extraMaterialYuan * 0.05);
    const amountMismatch = recognized !== null && Math.abs(recognized - input.extraMaterialYuan) > tolerance;
    if (p.clear !== true) {
      return { verdict: "review", note: note || "小票图片不清晰，建议补拍清晰小票后复核", visionChecked: true, recognizedAmountYuan: recognized };
    }
    if (amountMismatch) {
      return { verdict: "review", note: note || "小票实付金额与申报材料费不一致，建议对照小票复核", visionChecked: true, recognizedAmountYuan: recognized };
    }
    if (p.categoryMatch !== true) {
      return { verdict: "review", note: note || "小票品类与申报类目不一致，建议复核", visionChecked: true, recognizedAmountYuan: recognized };
    }
    return { verdict: "reasonable", note: note || "小票清晰且金额、品类与申报一致", visionChecked: true, recognizedAmountYuan: recognized };
  } catch {
    return null;
  }
}

/** 小票合理性 AI 初核（轻量网关，短超时）；失败回落结构化启发（材料费相对工时畸高 → 提示复核）。 */
export async function priceCheckReceipts(input: {
  extraLaborYuan: number;
  extraMaterialYuan: number;
  receiptCount: number;
  category?: string | null;
  /** 4B：真实小票图（dataURL/https）；缺省时仅 receiptCount 可用走文本路径。 */
  receiptPhotos?: string[];
}): Promise<ReceiptPriceCheckResult> {
  const photos = (input.receiptPhotos ?? []).filter((u) => typeof u === "string" && u.length > 0);
  const hasPhotos = photos.length > 0;
  if (input.receiptCount === 0 && !hasPhotos) {
    return { verdict: "unavailable", note: "未上传小票照片，材料价以现场行情提示，买家可要求补票", visionChecked: false, recognizedAmountYuan: null };
  }
  if (hasPhotos) {
    const byVision = await priceCheckByVision({ ...input, receiptPhotos: photos });
    if (byVision) return byVision;
    // 有图但视觉不可用：回落文本/启发路径，note 须如实标注未走视觉核图（下方统一加前缀）
  }
  try {
    const { completeText } = await import("@/adapters/ai/gateway/engine");
    const raw = await completeText({
      task: "decompose",
      messages: [
        {
          role: "system",
          content:
            "你是维修材料价格初核员。基于常见市场价判断材料费是否畸高。只回 JSON：{\"verdict\":\"reasonable|review\",\"note\":\"一句话提示\"}。",
        },
        {
          role: "user",
          content: `类目：${input.category ?? "维修"}\n新增工时费：¥${input.extraLaborYuan}\n材料费：¥${input.extraMaterialYuan}\n小票张数：${input.receiptCount}`,
        },
      ],
      temperature: 0.2,
      maxTokens: 160,
      timeoutMs: 4000,
      jsonMode: true,
    });
    const text = typeof raw === "string" ? raw : ((raw as { content?: string } | null)?.content ?? "");
    const p = extractJsonObject<{ verdict?: unknown; note?: unknown }>(text);
    if (p) {
      const baseNote = scrubPiiForModel(typeof p.note === "string" ? p.note.slice(0, 120) : "小票初核完成");
      return {
        verdict: p.verdict === "review" ? "review" : "reasonable",
        note: hasPhotos ? `未走视觉核图（视觉通道不可用）：${baseNote}` : baseNote,
        visionChecked: false,
        recognizedAmountYuan: null,
      };
    }
    throw new Error("unparseable");
  } catch {
    const ratio = input.extraLaborYuan > 0 ? input.extraMaterialYuan / input.extraLaborYuan : input.extraMaterialYuan > 300 ? 99 : 0;
    const prefix = hasPhotos ? "未走视觉核图（无可用视觉通道）：" : "";
    return ratio > 4
      ? { verdict: "review", note: `${prefix}材料费相对工时费偏高，建议买家对照小票与市场价复核`, visionChecked: false, recognizedAmountYuan: null }
      : { verdict: "unavailable", note: `${prefix}AI 初核暂不可用，金额已对照小票留痕请买家确认`, visionChecked: false, recognizedAmountYuan: null };
  }
}

async function creditWallet(svc: Svc, providerId: string, amountYuan: number, type: string, orderId: string, description: string): Promise<void> {
  const { data: wallet } = await svc.from("provider_wallets").select("balance").eq("provider_id", providerId).maybeSingle();
  const newBalance = Math.round((Number((wallet as { balance?: number } | null)?.balance ?? 0) + amountYuan) * 100) / 100;
  if (wallet) {
    await svc.from("provider_wallets").update({ balance: newBalance }).eq("provider_id", providerId);
  } else {
    await svc.from("provider_wallets").insert({ provider_id: providerId, balance: amountYuan });
  }
  await svc.from("wallet_logs").insert({ provider_id: providerId, amount: amountYuan, type, order_id: orderId, description });
}

async function notifyParties(
  svc: Svc,
  contract: ContractRow,
  title: string,
  contentByUser: (isCustomer: boolean) => string,
): Promise<void> {
  const rows = [
    contract.customer_id ? { user_id: contract.customer_id, title, content: contentByUser(true), type: "contract_update", link_url: `/workspace/contracts/${contract.id}`, metadata: { contractId: contract.id, category: "order" } } : null,
    contract.provider_id ? { user_id: contract.provider_id, title, content: contentByUser(false), type: "contract_update", link_url: `/workspace/contracts/${contract.id}`, metadata: { contractId: contract.id, category: "order" } } : null,
  ].filter((r): r is NonNullable<typeof r> => r != null);
  if (rows.length > 0) await svc.from("notifications").insert(rows).then(() => {}, () => {});
}

export interface CreateAddendumInput {
  extraLaborYuan: number;
  extraMaterialYuan: number;
  reason: string;
  damagePhotos: unknown;
  receiptPhotos?: unknown;
}

export async function createAddendum(
  svc: Svc,
  contractId: string,
  providerId: string,
  input: CreateAddendumInput,
): Promise<{ addendumId: string; totalExtraYuan: number; aiPriceCheck: { verdict: string; note: string }; highRatio: boolean; addendumRatio: number }> {
  const { labor, material, total } = validateAddendumAmounts(input.extraLaborYuan, input.extraMaterialYuan);
  const damagePhotos = cleanPhotoList(input.damagePhotos, 4);
  if (damagePhotos.length === 0) {
    throw new AddendumError("DAMAGE_PHOTO_REQUIRED", 400, "发起增项须至少上传 1 张故障/现场实况照片");
  }
  const receiptPhotos = cleanPhotoList(input.receiptPhotos ?? [], 4);
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new AddendumError("REASON_REQUIRED", 400, "请填写增项说明（含外出采购规则说明）");

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, amount, fund_status, terms, account_group_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as ContractRow | null;
  if (!c) throw new AddendumError("CONTRACT_NOT_FOUND", 404, "合同不存在");
  if (c.provider_id !== providerId) throw new AddendumError("FORBIDDEN", 403, "仅合同服务方可发起增项");
  if (c.fund_status !== "HELD") throw new AddendumError("NOT_HELD", 409, "仅托管履约中（HELD）合同可发起增项");

  // 第4A刀比例风控（对齐 runner 50% 熔断思想；存量合法场景达 200%）：
  // 累计有效增项÷原合同额 >50% 标 highRatio 预警落库并回执；>200% 极端场景硬拦截，绝不静默绕过。
  const contractAmount = round2(Number(c.amount ?? 0));
  let existingEffective = 0;
  try {
    const { data: existingRows } = await svc
      .from("contract_addendums")
      .select("total_extra_yuan, status")
      .eq("contract_id", contractId);
    existingEffective = ((existingRows ?? []) as Array<{ total_extra_yuan?: unknown; status?: unknown }>)
      .filter((r) => !["rejected", "cancelled", "declined_inspection_settled"].includes(String(r.status ?? "")))
      .reduce((sum, r) => sum + round2(Number(r.total_extra_yuan ?? 0) || 0), 0);
  } catch {
    existingEffective = 0;
  }
  const addendumRatio = contractAmount > 0 ? Math.round(((existingEffective + total) / contractAmount) * 10000) / 10000 : 0;
  const highRatio = contractAmount > 0 && addendumRatio > 0.5;
  if (contractAmount > 0 && addendumRatio > 2) {
    throw new AddendumError(
      "ADDENDUM_RATIO_EXCEEDED",
      400,
      `增项累计已达原合同金额的 ${Math.round(addendumRatio * 100)}%，超过平台上限（200%），请拆分增项或联系平台说明后再发起`,
    );
  }

  const terms = parseTerms(c.terms);
  const inspectionFeeYuan = round2(Number(terms.inspectionFeeYuan ?? 0) || 0);
  const aiPriceCheck = await priceCheckReceipts({
    extraLaborYuan: labor,
    extraMaterialYuan: material,
    receiptCount: receiptPhotos.length,
    category: typeof terms.category === "string" ? terms.category : null,
    receiptPhotos,
  });

  const { data: inserted, error } = await svc
    .from("contract_addendums")
    .insert({
      contract_id: contractId,
      requested_by: providerId,
      extra_labor_yuan: labor,
      extra_material_yuan: material,
      total_extra_yuan: total,
      inspection_fee_yuan: inspectionFeeYuan,
      reason,
      damage_photos: damagePhotos,
      receipt_photos: receiptPhotos,
      ai_price_check: { ...aiPriceCheck, ...(highRatio ? { highRatio: true, addendumRatio } : {}) },
      status: "pending",
    })
    .select("id")
    .single();
  if (error || !inserted) throw new AddendumError("INSERT_FAILED", 500, error?.message ?? "增项单创建失败");
  const addendumId = (inserted as { id: string }).id;

  await notifyParties(svc, c, "服务方申请了一笔补充费用", (isCustomer) =>
    isCustomer
      ? `服务方申请补充费用 ¥${total}（人工费 ¥${labor} + 材料费 ¥${material}）：${reason}。请在合同页查看现场照片后确认。`
      : `您申请的补充费用 ¥${total} 已提交，等下单人确认。`,
  );
  // 第4A刀：家庭代付人同步待确认通知（best-effort，不阻断增项创建）
  if (c.account_group_id) {
    try {
      const { data: members } = await svc
        .from("group_members")
        .select("user_id, member_role")
        .eq("group_id", c.account_group_id);
      const payerIds = selectPayerAdminIds(
        ((members ?? []) as Array<{ user_id: string; member_role: string }>),
        providerId,
      );
      if (payerIds.length > 0) {
        await svc
          .from("notifications")
          .insert(
            payerIds.map((uid) => ({
              user_id: uid,
              title: "家人订单有一笔待确认的补充费用",
              content: `服务方申请补充费用 ¥${total}：${reason}。请在合同页查看现场照片后代为确认或拒绝。`,
              type: "contract_update",
              link_url: `/workspace/contracts/${contractId}`,
              metadata: { contractId, category: "order" },
            })),
          )
          .then(() => {}, () => {});
      }
    } catch {
      /* 代付通知失败不阻断创建 */
    }
  }
  try {
    await writeSystemEvent(contractId, `🔧 服务方申请补充费用：+¥${total}（人工费 ¥${labor} + 材料费 ¥${material}）——${reason}`, svc);
  } catch {
    /* 系统气泡 best-effort */
  }
  return { addendumId, totalExtraYuan: total, aiPriceCheck, highRatio, addendumRatio };
}

export type AddendumResponseAction = "accept" | "decline_inspection" | "reject";

export async function respondAddendum(
  svc: Svc,
  contractId: string,
  addendumId: string,
  customerId: string,
  action: AddendumResponseAction,
  opts?: { refundFn?: (amountYuan: number) => Promise<{ ok: boolean; refundRef: string | null }> },
): Promise<{ status: string; totalExtraYuan: number; newContractAmountYuan?: number; inspectionFeeYuan?: number; refundYuan?: number }> {
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, amount, fund_status, terms, account_group_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as ContractRow | null;
  if (!c) throw new AddendumError("CONTRACT_NOT_FOUND", 404, "合同不存在");
  // 第4A刀：除合同买家外，本家庭合法 payer_admin（或户主）可代为 accept/reject；
  // reject 与买家口径一致不卡 HELD（payable 传当前资金状态），accept/检测费路仍要求 HELD。
  if (c.customer_id !== customerId) {
    const elig = await resolveProxyPayEligibility(svc, {
      actorId: customerId,
      customerId: c.customer_id ?? null,
      accountGroupId: c.account_group_id ?? null,
      fundStatus: c.fund_status,
      payableFundStatuses: action === "reject" ? [String(c.fund_status ?? "")] : ["HELD"],
    });
    if (!elig.eligible) throw new AddendumError("FORBIDDEN", 403, "仅合同买家或其家庭代付人可响应增项");
  }
  if (c.fund_status !== "HELD" && action !== "reject") {
    throw new AddendumError("NOT_HELD", 409, "合同不在托管履约中，无法处置增项");
  }

  const { data: add } = await svc.from("contract_addendums").select("*").eq("id", addendumId).eq("contract_id", contractId).maybeSingle();
  const a = add as {
    id: string; status: string; total_extra_yuan: number; extra_labor_yuan: number; extra_material_yuan: number; inspection_fee_yuan: number;
  } | null;
  if (!a) throw new AddendumError("ADDENDUM_NOT_FOUND", 404, "增项单不存在");
  if (a.status !== "pending") throw new AddendumError("ALREADY_RESOLVED", 409, "该增项已处置，请刷新查看");

  const terms = parseTerms(c.terms);
  const contractAmount = round2(Number(c.amount ?? 0));

  if (action === "reject") {
    const { data: flipped } = await svc
      .from("contract_addendums")
      .update({ status: "rejected", resolved_at: new Date().toISOString() })
      .eq("id", addendumId)
      .eq("status", "pending")
      .select("id");
    if (!flipped || (flipped as unknown[]).length === 0) throw new AddendumError("ALREADY_RESOLVED", 409, "该增项已处置");
    await notifyParties(svc, c, "下单人拒绝了这笔补充费用", (isCustomer) => (isCustomer ? "您已拒绝这笔补充费用，可继续按原约定沟通。" : "下单人已拒绝这笔补充费用，按原约定继续服务；如有异议可凭照片与小票发起争议。"));
    try {
      await writeSystemEvent(contractId, "下单人拒绝了这笔补充费用，按原约定继续服务。", svc);
    } catch {
      /* best-effort */
    }
    return { status: "rejected", totalExtraYuan: round2(Number(a.total_extra_yuan)) };
  }

  if (action === "decline_inspection") {
    const mode = normalizeMaterialMode(terms.materialMode);
    const fee = round2(Number(terms.inspectionFeeYuan ?? a.inspection_fee_yuan ?? 0));
    if (mode !== "inspect_first" || !(fee > 0)) {
      throw new AddendumError("NO_INSPECTION_FEE", 400, "本合同未约定检测费，无法走仅结检测费路；请同意增项或拒绝后继续沟通");
    }
    if (fee > contractAmount) throw new AddendumError("FEE_EXCEEDS_AMOUNT", 400, "检测费超过合同已托管金额");
    const { data: flipped } = await svc
      .from("contract_addendums")
      .update({ status: "declined_inspection_settled", resolved_at: new Date().toISOString() })
      .eq("id", addendumId)
      .eq("status", "pending")
      .select("id");
    if (!flipped || (flipped as unknown[]).length === 0) throw new AddendumError("ALREADY_RESOLVED", 409, "该增项已处置");

    const providerId = c.provider_id as string;
    await creditWallet(svc, providerId, fee, "inspection_fee", contractId, `上门检测定损费结清（增项单 ${addendumId.slice(0, 8)}）`);
    const refundYuan = round2(contractAmount - fee);
    let refundRef: string | null = null;
    if (refundYuan > 0) {
      const doRefund = opts?.refundFn ?? (async (amountYuan: number) => {
        const { refundEscrow } = await import("@/lib/payment/refund-service");
        const r = await refundEscrow({ contractId, amountYuan, reason: "inspection_settled" });
        return { ok: r.ok, refundRef: r.refundRef };
      });
      const rr = await doRefund(refundYuan);
      refundRef = rr.refundRef;
    }
    const settledIso = new Date().toISOString();
    let unlockPatch: { review_unlock_at: string } = { review_unlock_at: settledIso };
    try {
      const { reviewUnlockPatch } = await import("@/lib/review/cooldown");
      unlockPatch = await reviewUnlockPatch(svc, contractId, Date.now(), { terms: c.terms });
    } catch {
      /* 冷静期计算失败按结算时刻解锁 */
    }
    await svc
      .from("contracts")
      .update({ fund_status: "SETTLED", settled_at: settledIso, completed_at: settledIso, ...unlockPatch })
      .eq("id", contractId)
      .eq("fund_status", "HELD");
    // 分账凭证：检测费归服务方一条 SUCCESS 分账（退款流水已由 refundEscrow 落 payments）
    try {
      const feeCents = Math.round(fee * 100);
      if (feeCents > 0) {
        await svc.from("split_records").insert({
          split_no: `sp-${addendumId.replace(/-/g, "").slice(0, 24)}-insp`.slice(0, 32),
          order_no: contractId,
          out_order_no: `${addendumId.replace(/-/g, "").slice(0, 24)}-insp`.slice(0, 40),
          receiver_mchid: "PROVIDER",
          receiver_type: "PROVIDER",
          split_amount: feeCents,
          status: "SUCCESS",
          retry_count: 0,
        });
      }
    } catch {
      /* 分账凭证 best-effort（钱包与退款流水为权威账） */
    }
    await notifyParties(svc, c, "已仅结清上门检测费，余款原路退回", (isCustomer) =>
      isCustomer
        ? `已放款检测费 ¥${fee}，剩余 ¥${refundYuan} ${refundRef ? `已原路退回（${refundRef}）` : "按原支付渠道退回"}，本合同体面结案。`
        : `检测费 ¥${fee} 已到您的钱包，剩余款项已退回下单人，这单已结束。`,
    );
    try {
      await writeSystemEvent(contractId, `下单人选择不修了：仅结清上门检测费 ¥${fee}，余款 ¥${refundYuan} 已退回，这单已结束。`, svc);
    } catch {
      /* best-effort */
    }
    return { status: "declined_inspection_settled", totalExtraYuan: round2(Number(a.total_extra_yuan)), inspectionFeeYuan: fee, refundYuan };
  }

  // accept（两步第一步）：只翻 accepted_unpaid 待补款；合同额/全文此时不变，真实到账经 confirmAddendumPaid 原子增额。
  const total = round2(Number(a.total_extra_yuan));
  const { data: flipped } = await svc
    .from("contract_addendums")
    .update({ status: "accepted_unpaid" })
    .eq("id", addendumId)
    .eq("status", "pending")
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) throw new AddendumError("ALREADY_RESOLVED", 409, "该增项已处置");

  await notifyParties(svc, c, "下单人已确认补充费用", (isCustomer) =>
    isCustomer
      ? `您已确认补充费用 ¥${total}，请补足差额到平台暂存后服务方继续服务。`
      : `下单人已确认补充费用 ¥${total}，待补足平台暂存差额后继续服务。`,
  );
  try {
    await writeSystemEvent(contractId, `✓ 下单人已确认补充费用 ¥${total}，待补足平台暂存差额后继续服务。`, svc);
  } catch {
    /* best-effort */
  }
  return { status: "accepted_unpaid", totalExtraYuan: total };
}

export interface ConfirmAddendumPaidInput {
  addendumId: string;
  /** PENDING 台账行 id（发起支付时落行；回调反查得到时传入）。 */
  paymentId?: string | null;
  channel?: string | null;
  providerPaymentId?: string | null;
  /** 回调/通道实收金额（元）；与库内增项额不一致 RPC 直接拒绝。 */
  paidAmountYuan?: number | null;
  paidBy?: string | null;
  proxyPaid?: boolean;
}

export interface ConfirmAddendumPaidResult {
  confirmed: true;
  alreadyConfirmed: boolean;
  contractId: string;
  addendumId: string;
  totalExtraYuan: number;
  newContractAmountYuan: number;
}

/**
 * 增项付款统一确认（两步第二步）：mock 同步路径与四回调共用。
 * 金额权威在库内增项单；RPC 单事务翻台账+增合同额/末期额+翻增项状态，幂等重放不重加。
 * RPC 缺席严格 fail-closed 抛错（绝不回落读-算-覆写）。
 */
export async function confirmAddendumPaid(
  svc: Svc,
  input: ConfirmAddendumPaidInput,
): Promise<ConfirmAddendumPaidResult> {
  if (typeof svc.rpc !== "function") {
    throw new AddendumError("ADDENDUM_RPC_MISSING", 500, "增项确认服务不可用（原子确认 RPC 缺席），请先执行迁移后重试");
  }
  const paidCents = input.paidAmountYuan == null ? null : Math.round(Number(input.paidAmountYuan) * 100);
  const { data, error } = await svc.rpc("confirm_addendum_paid_once", {
    p_addendum_id: input.addendumId,
    p_payment_id: input.paymentId ?? null,
    p_channel: input.channel ?? null,
    p_provider_payment_id: input.providerPaymentId ?? null,
    p_paid_cents: paidCents,
  });
  if (error) {
    const e = error as { code?: string; message?: string };
    const msg = String(e.message ?? "");
    if (e.code === "PGRST202" || e.code === "42883" || (msg.includes("confirm_addendum_paid_once") && /not find|does not exist|schema cache|Could not find/i.test(msg))) {
      throw new AddendumError("ADDENDUM_RPC_MISSING", 500, "增项确认服务不可用（原子确认 RPC 缺席），请先执行迁移后重试");
    }
    throw new AddendumError("ADDENDUM_CONFIRM_FAILED", 500, `增项付款确认失败：${msg || "unknown"}`);
  }
  const r = (data ?? {}) as {
    confirmed?: boolean; already_confirmed?: boolean; reason?: string;
    contract_id?: string; total_cents?: number; new_contract_amount_cents?: number;
  };
  if (r.confirmed !== true) {
    const reason = String(r.reason ?? "unknown");
    if (reason.includes("mismatch")) {
      throw new AddendumError("AMOUNT_MISMATCH", 400, "增项付款金额与增项单金额不一致");
    }
    throw new AddendumError("ADDENDUM_NOT_CONFIRMABLE", 409, `增项当前不可确认付款（${reason}）`);
  }
  const contractId = String(r.contract_id ?? "");
  const totalExtraYuan = round2(Number(r.total_cents ?? 0) / 100);
  const newContractAmountYuan = round2(Number(r.new_contract_amount_cents ?? 0) / 100);
  const base: ConfirmAddendumPaidResult = {
    confirmed: true,
    alreadyConfirmed: r.already_confirmed === true,
    contractId,
    addendumId: input.addendumId,
    totalExtraYuan,
    newContractAmountYuan,
  };
  if (base.alreadyConfirmed) return base;

  // terms.amountYuan + 全文同步：以库内合同额为条件回写（并发第二单已增额时重读重试，金额列始终权威）。
  let contractRow: ContractRow | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: crow } = await svc
      .from("contracts")
      .select("id, customer_id, provider_id, amount, fund_status, terms")
      .eq("id", contractId)
      .maybeSingle();
    contractRow = crow as ContractRow | null;
    if (!contractRow) break;
    const currentAmount = round2(Number(contractRow.amount ?? 0));
    const termsObj = parseTerms(contractRow.terms);
    if (round2(Number(termsObj.amountYuan ?? Number.NaN)) === currentAmount) break;
    const newTerms = { ...termsObj, amountYuan: currentAmount };
    let markdown = "";
    try {
      markdown = buildContractMarkdownFromTerms(newTerms as never, typeof termsObj.description === "string" ? termsObj.description : null);
    } catch {
      markdown = "";
    }
    const patch = markdown
      ? { terms: JSON.stringify(newTerms), contract_doc_markdown: markdown }
      : { terms: JSON.stringify(newTerms) };
    const { data: updated } = await svc
      .from("contracts")
      .update(patch)
      .eq("id", contractId)
      .eq("amount", currentAmount)
      .select("id");
    if (updated && (updated as unknown[]).length > 0) break;
  }

  if (contractRow) {
    await notifyParties(svc, contractRow, "下单人已确认补充费用", (isCustomer) =>
      isCustomer
        ? input.proxyPaid
          ? `家人已帮您补足补充费用 ¥${totalExtraYuan} 到平台暂存，合同金额更新为 ¥${newContractAmountYuan}，服务方继续服务。`
          : `补充费用 ¥${totalExtraYuan} 已确认并付到平台暂存，合同金额更新为 ¥${newContractAmountYuan}，服务方继续服务。`
        : `下单人已确认补充费用 ¥${totalExtraYuan} 并付到平台暂存，请继续服务。`,
    );
    try {
      await writeSystemEvent(contractId, `✓ 下单人已确认补充费用 ¥${totalExtraYuan} 并付到平台暂存，合同金额更新为 ¥${newContractAmountYuan}。`, svc);
    } catch {
      /* best-effort */
    }
  }
  return base;
}

export interface AddendumPaymentCandidate {
  id: string;
  contract_id: string;
  amount: number | null;
  status: string;
  addendum_id: string | null;
  provider_payment_id: string | null;
}

/**
 * 回调侧增项台账反查：先按通道交易号精确查，查不到再取该合同最新 PENDING 增项行。
 * 查不到返回 null（按主合同付款继续既有路径）；查询形态异常同样回 null 不阻断主流程判定。
 */
export async function findAddendumPaymentCandidate(
  svc: Svc,
  input: { contractId: string; providerPaymentId?: string | null; paidAmountYuan?: number | null },
): Promise<AddendumPaymentCandidate | null> {
  const cols = "id, contract_id, amount, status, addendum_id, provider_payment_id";
  if (input.providerPaymentId) {
    try {
      const { data } = await svc
        .from("payments")
        .select(cols)
        .eq("provider_payment_id", input.providerPaymentId)
        .eq("contract_id", input.contractId)
        .maybeSingle();
      const row = data as AddendumPaymentCandidate | null;
      if (row?.addendum_id) return row;
    } catch { /* 回落 PENDING 反查 */ }
  }
  try {
    const { data } = await svc
      .from("payments")
      .select(cols)
      .eq("contract_id", input.contractId)
      .eq("status", "PENDING")
      .order("created_at", { ascending: false })
      .limit(5);
    const rows = (data ?? []) as AddendumPaymentCandidate[];
    // 回落反查须金额吻合才认领，防主合同付款回调被误路由到无关增项单。
    return rows.find((r) => !!r.addendum_id && (
      input.paidAmountYuan == null || Math.abs(Number(r.amount ?? 0) - Number(input.paidAmountYuan)) <= 0.01
    )) ?? null;
  } catch {
    return null;
  }
}
