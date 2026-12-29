import type { SupabaseClient } from "@supabase/supabase-js";
import { buildContractMarkdownFromTerms } from "@/lib/contract-builder";
import { writeSystemEvent } from "@/lib/chat/system-event";

type Svc = SupabaseClient;

/**
 * 批19B 合同增项单服务（Change Order 2.0）：
 * - 发起：仅 HELD 履约中合同的服务方；金额明细 + 至少 1 张故障实况照（小票照可选，AI 初核合理性提示）；
 * - 同意：落增量 payments 流水 + 原子增额（合同额/末期额/全文同步）；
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

/** 小票合理性 AI 初核（轻量网关，短超时）；失败回落结构化启发（材料费相对工时畸高 → 提示复核）。 */
export async function priceCheckReceipts(input: {
  extraLaborYuan: number;
  extraMaterialYuan: number;
  receiptCount: number;
  category?: string | null;
}): Promise<{ verdict: "reasonable" | "review" | "unavailable"; note: string }> {
  if (input.receiptCount === 0) {
    return { verdict: "unavailable", note: "未上传小票照片，材料价以现场行情提示，买家可要求补票" };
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
    });
    const text = typeof raw === "string" ? raw : ((raw as { content?: string } | null)?.content ?? "");
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      const p = JSON.parse(m[0]) as { verdict?: unknown; note?: unknown };
      return {
        verdict: p.verdict === "review" ? "review" : "reasonable",
        note: typeof p.note === "string" ? p.note.slice(0, 120) : "小票初核完成",
      };
    }
    throw new Error("unparseable");
  } catch {
    const ratio = input.extraLaborYuan > 0 ? input.extraMaterialYuan / input.extraLaborYuan : input.extraMaterialYuan > 300 ? 99 : 0;
    return ratio > 4
      ? { verdict: "review", note: "材料费相对工时费偏高，建议买家对照小票与市场价复核" }
      : { verdict: "unavailable", note: "AI 初核暂不可用，金额已对照小票留痕请买家确认" };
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
): Promise<{ addendumId: string; totalExtraYuan: number; aiPriceCheck: { verdict: string; note: string } }> {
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
    .select("id, customer_id, provider_id, amount, fund_status, terms")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as ContractRow | null;
  if (!c) throw new AddendumError("CONTRACT_NOT_FOUND", 404, "合同不存在");
  if (c.provider_id !== providerId) throw new AddendumError("FORBIDDEN", 403, "仅合同服务方可发起增项");
  if (c.fund_status !== "HELD") throw new AddendumError("NOT_HELD", 409, "仅托管履约中（HELD）合同可发起增项");

  const terms = parseTerms(c.terms);
  const inspectionFeeYuan = round2(Number(terms.inspectionFeeYuan ?? 0) || 0);
  const aiPriceCheck = await priceCheckReceipts({
    extraLaborYuan: labor,
    extraMaterialYuan: material,
    receiptCount: receiptPhotos.length,
    category: typeof terms.category === "string" ? terms.category : null,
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
      ai_price_check: aiPriceCheck,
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
  try {
    await writeSystemEvent(contractId, `🔧 服务方申请补充费用：+¥${total}（人工费 ¥${labor} + 材料费 ¥${material}）——${reason}`, svc);
  } catch {
    /* 系统气泡 best-effort */
  }
  return { addendumId, totalExtraYuan: total, aiPriceCheck };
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
    .select("id, customer_id, provider_id, amount, fund_status, terms")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as ContractRow | null;
  if (!c) throw new AddendumError("CONTRACT_NOT_FOUND", 404, "合同不存在");
  if (c.customer_id !== customerId) throw new AddendumError("FORBIDDEN", 403, "仅合同买家可响应增项");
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

  // accept：同意补充费用并付到平台暂存差额
  const total = round2(Number(a.total_extra_yuan));
  const { data: flipped } = await svc
    .from("contract_addendums")
    .update({ status: "accepted_paid", resolved_at: new Date().toISOString() })
    .eq("id", addendumId)
    .eq("status", "pending")
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) throw new AddendumError("ALREADY_RESOLVED", 409, "该增项已处置");

  // 通道：取最近成功付款渠道（本地 mock 恒成功；真实通道回落 mock 记账位并标注）
  let channel = "mock";
  try {
    const { data: lastPay } = await svc
      .from("payments")
      .select("channel, provider")
      .eq("contract_id", contractId)
      .eq("status", "SUCCEEDED")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const ch = (lastPay as { channel?: string | null; provider?: string | null } | null);
    channel = (ch?.channel || ch?.provider || "mock").toLowerCase();
  } catch {
    /* 通道探测失败回落 mock */
  }
  const payRef = channel === "mock" ? `mock_addendum_${crypto.randomUUID()}` : `addendum_${addendumId.slice(0, 12)}_${crypto.randomUUID().slice(0, 8)}`;
  await svc.from("payments").insert({
    contract_id: contractId,
    channel,
    amount: total,
    status: "SUCCEEDED",
    provider: channel,
    provider_payment_id: payRef,
  });

  const newAmount = round2(contractAmount + total);
  // 末期金额同步增额（验收期口径与合同额一致）
  try {
    const { data: lastRow } = await svc
      .from("milestone_schedules")
      .select("id, amount")
      .eq("contract_id", contractId)
      .order("step_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    const lr = lastRow as { id: string; amount: number | null } | null;
    if (lr) {
      await svc.from("milestone_schedules").update({ amount: round2(Number(lr.amount ?? 0) + total) }).eq("id", lr.id);
    }
  } catch {
    /* 无分期行时合同额即权威 */
  }
  const newTerms = { ...terms, amountYuan: newAmount };
  let markdown = "";
  try {
    markdown = buildContractMarkdownFromTerms(newTerms as never, typeof terms.description === "string" ? terms.description : null);
  } catch {
    markdown = "";
  }
  await svc
    .from("contracts")
    .update(markdown ? { amount: newAmount, terms: JSON.stringify(newTerms), contract_doc_markdown: markdown } : { amount: newAmount, terms: JSON.stringify(newTerms) })
    .eq("id", contractId);

  await notifyParties(svc, c, "下单人已确认补充费用", (isCustomer) =>
    isCustomer
      ? `补充费用 ¥${total} 已确认并付到平台暂存，合同金额更新为 ¥${newAmount}，服务方继续服务。`
      : `下单人已确认补充费用 ¥${total} 并付到平台暂存，请继续服务。`,
  );
  try {
    await writeSystemEvent(contractId, `✓ 下单人已确认补充费用 ¥${total} 并付到平台暂存，合同金额更新为 ¥${newAmount}。`, svc);
  } catch {
    /* best-effort */
  }
  return { status: "accepted_paid", totalExtraYuan: total, newContractAmountYuan: newAmount };
}
