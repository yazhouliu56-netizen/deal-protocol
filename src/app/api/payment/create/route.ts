import crypto from "crypto";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { getPaymentRegistry } from "@/adapters/payment/registry";
import { checkRateLimit, rateLimitResponse, RULE_DEFAULT } from "@/lib/rate-limit";
import { expireContractIfOverdue } from "@/lib/contract/expire";
import { addContractEvent } from "@/lib/contract/events";
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain";
import { resolveProxyPayEligibility, proxyPayDoneContent, PROXY_PAY_DONE_TITLE, type ProxyPayEvaluation } from "@/lib/household/proxy-pay";
import { confirmAddendumPaid, AddendumError } from "@/lib/contract/addendums";
import Stripe from "stripe";

function getStripeClient(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  return new Stripe(key, { apiVersion: "2026-06-24.dahlia" });
}

interface ContractRow {
  id: string;
  customer_id?: string | null;
  provider_id?: string | null;
  account_group_id?: string | null;
  demand_id?: string | null;
  fund_status?: string | null;
  negotiation_status?: string | null;
  amount?: number | null;
  terms?: string | null;
  payment_deadline?: string | null;
}

/**
 * POST /api/payment/create（3B Task4 · 不可绕开的全款托管）：
 * - 仅合同 customer_id 本人；合同须已生成智能协议（接单时创建）；
 * - DRAFT 直接同意并锁定后付款；PENDING_COUNTERPARTY_CONFIRM 必须先由对方确认；
 * - 金额强制取 contracts.amount（DB 全款）+ P5b 应收并入，body.amount 一律忽略；
 * - mock 通道：写 payments 台账（SUCCEEDED）→ contracts HELD → 证据链 + 通知服务方；
 * - alipay/wechat 沙盒只建 PENDING 台账，HELD 仅由支付回调推进。
 */
export const POST = withAuth(async (req, user) => {
  const userResult = checkRateLimit(`payment:create:user:${user.id}`, RULE_DEFAULT);
  if (!userResult.allowed) return rateLimitResponse(userResult.resetAt);
  const body = await req.json().catch(() => ({}));
  const { contractId: rawContractId, orderId, channel: rawChannel, demandId: rawDemandId, voucherId: rawVoucherId, feeWaiverOptOut: rawFeeWaiverOptOut, addendumId: rawAddendumId } = body as {
    contractId?: string;
    orderId?: string;
    channel?: string;
    demandId?: string;
    /** 全站重整第2B批：增项补款（accepted_unpaid）专用；金额恒取增项单库内额，抵扣券禁用。 */
    addendumId?: string;
    /** 批19C 抵扣券（可选）：本人可用券在托管时核销，实付 = 合同额 − 券额，平台贴补记账。 */
    voucherId?: string;
    /** 批20 D：收银台勾选「不使用比例免服务费券」→ 落 terms.feeWaiverOptOut，结算跳过券消费。 */
    feeWaiverOptOut?: boolean;
    // amount 字段自 3B 起一律忽略（前端传多少都以合同库内金额为准）
  };
  const feeWaiverOptOut = rawFeeWaiverOptOut === true;

  const contractId = rawContractId ?? orderId;
  if (!contractId) {
    return NextResponse.json({ error: "缺少 contractId" }, { status: 400 });
  }
  const channel = rawChannel || process.env.PAYMENT_CHANNEL || "mock";
  const svc = getServiceClient();

  const { data: contractData } = await svc
    .from("contracts")
    .select("*")
    .eq("id", contractId)
    .maybeSingle();
  const contract = contractData as ContractRow | null;
  if (!contract) {
    return NextResponse.json({ error: "合同不存在（请先接单生成智能协议）" }, { status: 404 });
  }

  // ── 全站重整第2B批：增项补款分支（必须在主合同 HELD 幂等早退之前）──
  // 金额强制取增项单 total_extra_yuan（body 金额/抵扣券一律忽略，合同价===实付价、不加通道费）；
  // 本人或同家庭户主/payer_admin 可代付；真实通道只落 PENDING（带 addendum_id），到账由四回调统一确认；
  // mock 同步路径直接走同一 confirmAddendumPaid 原子确认。
  const addendumId = typeof rawAddendumId === "string" && rawAddendumId ? rawAddendumId : null;
  if (addendumId) {
    if (contract.fund_status !== "HELD") {
      return NextResponse.json({ error: "仅已托管履约中合同可补足增项费用", code: "ADDENDUM_NOT_HELD" }, { status: 409 });
    }
    const { data: addRow } = await svc
      .from("contract_addendums")
      .select("id, contract_id, status, total_extra_yuan")
      .eq("id", addendumId)
      .eq("contract_id", contractId)
      .maybeSingle();
    const add = addRow as { id: string; status: string; total_extra_yuan: number | null } | null;
    if (!add) {
      return NextResponse.json({ error: "增项单不存在", code: "ADDENDUM_NOT_FOUND" }, { status: 404 });
    }
    if (add.status === "accepted_paid") {
      return NextResponse.json({ success: true, channel, contractId, addendumId, addendumStatus: "accepted_paid", idempotent: true });
    }
    if (add.status !== "accepted_unpaid") {
      return NextResponse.json({ error: "增项尚未确认或已处置，暂不可付款", code: "ADDENDUM_NOT_PAYABLE" }, { status: 409 });
    }
    const addendumAmount = Math.round(Number(add.total_extra_yuan ?? 0) * 100) / 100;
    if (!(addendumAmount > 0)) {
      return NextResponse.json({ error: "增项金额非法（≤0），不可付款", code: "ADDENDUM_INVALID_AMOUNT" }, { status: 400 });
    }
    const addIsSelf = contract.customer_id === user.id;
    let addProxyEval: ProxyPayEvaluation | null = null;
    if (!addIsSelf) {
      addProxyEval = await resolveProxyPayEligibility(svc, {
        actorId: user.id,
        customerId: contract.customer_id ?? null,
        accountGroupId: contract.account_group_id ?? null,
        fundStatus: contract.fund_status ?? null,
        negotiationStatus: contract.negotiation_status ?? null,
        payableFundStatuses: ["HELD"],
      });
      if (!addProxyEval.eligible) {
        if (addProxyEval.reason === "NOT_PAYABLE") return NextResponse.json({ error: "增项当前不可代付", code: "HOUSEHOLD_PROXY_PAY_NOT_PAYABLE" }, { status: 409 });
        if (addProxyEval.reason === "NEGOTIATION_PENDING") return NextResponse.json({ error: "NEGOTIATION_PENDING", code: "NEGOTIATION_PENDING", message: "协议微调待对方确认，确认锁定后才可付款" }, { status: 409 });
        return NextResponse.json({ error: "无权代付", code: "HOUSEHOLD_PROXY_PAY_DENIED", reason: addProxyEval.reason }, { status: 403 });
      }
    }
    const addIsProxy = !!addProxyEval?.eligible;
    const addDemandId = rawDemandId ?? contract.demand_id ?? undefined;
    const recordAddendumPending = async (ch: string, providerPaymentId: string | null): Promise<string | null> => {
      const { data: ins, error } = await svc
        .from("payments")
        .insert({
          contract_id: contractId,
          channel: ch,
          amount: addendumAmount,
          status: "PENDING",
          provider: ch,
          provider_payment_id: providerPaymentId,
          addendum_id: addendumId,
        })
        .select("id")
        .maybeSingle();
      if (error) {
        console.error("[payment/create] addendum pending ledger insert failed:", error.message);
        return null;
      }
      return (ins as { id?: string } | null)?.id ?? null;
    };
    const recordAddProxyAuthorized = async (ch: string): Promise<void> => {
      if (!addIsProxy) return;
      try {
        await addContractEvent({
          contractId: contract.id,
          actorId: user.id,
          fromStatus: contract.fund_status ?? "HELD",
          toStatus: contract.fund_status ?? "HELD",
          action: "PAYMENT_PROXY_AUTHORIZED",
          metadata: JSON.stringify({ paidBy: user.id, customerId: contract.customer_id ?? null, groupId: addProxyEval?.groupId ?? null, channel: ch, amount: addendumAmount, addendumId }),
        });
      } catch (e) {
        console.error("[payment/create] addendum proxy audit event failed:", e);
      }
    };
    const addChannelNotConfigured = () =>
      NextResponse.json({ error: "该支付通道暂未配置，请稍后再试或联系平台", code: "CHANNEL_NOT_CONFIGURED" }, { status: 400 });
    const addSandboxVariant = process.env.PAYMENT_SANDBOX === "true" ? "sandbox" : undefined;

    if (channel === "stripe") {
      if (!process.env.STRIPE_SECRET_KEY) return addChannelNotConfigured();
      let stripeClient: Stripe;
      try {
        stripeClient = getStripeClient();
      } catch {
        return addChannelNotConfigured();
      }
      const paymentIntent = await stripeClient.paymentIntents.create({
        amount: Math.round(addendumAmount * 100),
        currency: "cny",
        metadata: {
          contract_id: contractId,
          addendum_id: addendumId,
          customer_id: contract.customer_id ?? user.id,
          payer_user_id: user.id,
          proxy_pay: addIsProxy ? "1" : "0",
          demand_id: addDemandId || "",
        },
      });
      await recordAddendumPending("stripe", paymentIntent.id ?? null);
      await recordAddProxyAuthorized("stripe");
      return NextResponse.json({ success: true, channel: "stripe", clientSecret: paymentIntent.client_secret, contractId, addendumId, proxyPaid: addIsProxy });
    }

    if (channel === "alipay") {
      let provider: ReturnType<ReturnType<typeof getPaymentRegistry>["get"]>;
      try {
        provider = getPaymentRegistry().get("alipay", addSandboxVariant);
      } catch {
        return addChannelNotConfigured();
      }
      if (!provider.isConfigured()) return addChannelNotConfigured();
      const result = await provider.createPayment({
        orderId: contract.id,
        amount: addendumAmount,
        description: `补充项目付款: ${contract.id.slice(0, 8)}...`,
      });
      if (!result.success) {
        return NextResponse.json({ error: result.error || "支付通道暂不可用", code: "CHANNEL_UNAVAILABLE" }, { status: 400 });
      }
      await recordAddendumPending("alipay", result.providerPaymentId ?? null);
      await recordAddProxyAuthorized("alipay");
      return NextResponse.json({ success: true, channel: "alipay", payUrl: result.payUrl, contractId: contract.id, addendumId, proxyPaid: addIsProxy });
    }

    if (channel === "wechat") {
      let provider: ReturnType<ReturnType<typeof getPaymentRegistry>["get"]>;
      try {
        provider = getPaymentRegistry().get("wechat", addSandboxVariant);
      } catch {
        return addChannelNotConfigured();
      }
      if (!provider.isConfigured()) return addChannelNotConfigured();
      const prepayId = `mock_${crypto.randomUUID()}`;
      const created = await provider.createPayment({
        orderId: contract.id,
        amount: addendumAmount,
        description: `补充项目付款: ${contract.id.slice(0, 8)}...`,
        metadata: { prepayId },
      });
      if (!created.success) {
        return NextResponse.json({ error: created.error || "支付通道暂不可用", code: "CHANNEL_UNAVAILABLE" }, { status: 400 });
      }
      await recordAddendumPending("wechat", created.providerPaymentId ?? prepayId);
      await recordAddProxyAuthorized("wechat");
      return NextResponse.json({ success: true, channel: "wechat", jsapiParams: created.extra?.jsapiParams, contractId: contract.id, addendumId, proxyPaid: addIsProxy });
    }

    if (channel === "mock") {
      const providerPaymentId = `mock_addendum_${crypto.randomUUID()}`;
      const pendingId = await recordAddendumPending("mock", providerPaymentId);
      if (!pendingId) {
        return NextResponse.json({ error: "支付台账写入失败" }, { status: 500 });
      }
      await recordAddProxyAuthorized("mock");
      try {
        const confirmed = await confirmAddendumPaid(svc, {
          addendumId,
          paymentId: pendingId,
          channel: "mock",
          providerPaymentId,
          paidAmountYuan: addendumAmount,
          paidBy: user.id,
          proxyPaid: addIsProxy,
        });
        return NextResponse.json({
          success: true,
          channel: "mock",
          contractId,
          addendumId,
          addendumStatus: "accepted_paid",
          newContractAmountYuan: confirmed.newContractAmountYuan,
          proxyPaid: addIsProxy,
        });
      } catch (e) {
        await svc.from("payments").update({ status: "FAILED" }).eq("id", pendingId).then(() => {}, () => {});
        if (e instanceof AddendumError) {
          return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
        }
        return NextResponse.json({ error: e instanceof Error ? e.message : "增项付款确认失败" }, { status: 500 });
      }
    }

    return NextResponse.json({ error: "不支持的支付方式" }, { status: 400 });
  }

  // 第 2 刀家庭代付：本人付款不变；非本人须同家庭 payer_admin/户主资格（resolveProxyPayEligibility 严格判定）。
  const isSelfPay = contract.customer_id === user.id;
  let proxyEval: ProxyPayEvaluation | null = null;
  if (!isSelfPay) {
    proxyEval = await resolveProxyPayEligibility(svc, {
      actorId: user.id,
      customerId: contract.customer_id ?? null,
      accountGroupId: contract.account_group_id ?? null,
      fundStatus: contract.fund_status ?? null,
      negotiationStatus: contract.negotiation_status ?? null,
    });
    if (!proxyEval.eligible) {
      if (proxyEval.reason === "NOT_PAYABLE") return NextResponse.json({ error: "合同已托管或当前状态不可代付", code: "HOUSEHOLD_PROXY_PAY_NOT_PAYABLE" }, { status: 409 });
      if (proxyEval.reason === "NEGOTIATION_PENDING") return NextResponse.json({ error: "NEGOTIATION_PENDING", code: "NEGOTIATION_PENDING", message: "协议微调待对方确认，确认锁定后才可付款" }, { status: 409 });
      return NextResponse.json({ error: "无权代付", code: "HOUSEHOLD_PROXY_PAY_DENIED", reason: proxyEval.reason }, { status: 403 });
    }
  }
  const isProxyPay = !!proxyEval?.eligible;
  // 非 mock 通道（PENDING 台账）先落代付审计事件，供支付回调反查真实付款人并通知长辈。
  const recordProxyAuthorized = async (ch: string): Promise<void> => {
    if (!isProxyPay) return;
    try {
      await addContractEvent({
        contractId: contract.id,
        actorId: user.id,
        fromStatus: contract.fund_status ?? "PENDING_HELD",
        toStatus: contract.fund_status ?? "PENDING_HELD",
        action: "PAYMENT_PROXY_AUTHORIZED",
        metadata: JSON.stringify({ paidBy: user.id, customerId: contract.customer_id ?? null, groupId: proxyEval?.groupId ?? null, channel: ch, amount: Number(contract.amount ?? 0) }),
      });
    } catch (e) {
      console.error("[payment/create] proxy audit event failed:", e);
    }
  };

  if (await expireContractIfOverdue(svc, contract)) {
    return NextResponse.json({ error: "CONTRACT_EXPIRED", message: "合同已超时作废" }, { status: 409 });
  }

  // 锁定态前置：DRAFT 直接同意并锁定；微调待确认必须先走 confirm 接口
  const negStatus = contract.negotiation_status ?? "NONE";
  if (negStatus === "PENDING_COUNTERPARTY_CONFIRM") {
    return NextResponse.json(
      { error: "NEGOTIATION_PENDING", message: "协议微调待对方确认，确认锁定后才可付款" },
      { status: 409 },
    );
  }
  if (negStatus === "VOIDED") {
    return NextResponse.json({ error: "合同已作废" }, { status: 409 });
  }
  if (negStatus === "DRAFT") {
    let termsObj: Record<string, unknown> = {};
    try {
      termsObj = contract.terms ? (JSON.parse(contract.terms) as Record<string, unknown>) : {};
    } catch { /* 坏 JSON 按空条款锁定 */ }
    termsObj.arbitrationAgreement = true;
    if (feeWaiverOptOut) termsObj.feeWaiverOptOut = true;
    const { data: locked } = await svc
      .from("contracts")
      .update({
        terms: JSON.stringify(termsObj),
        negotiation_status: "LOCKED",
        agreed_by_customer_at: new Date().toISOString(),
      })
      .eq("id", contractId)
      .eq("negotiation_status", "DRAFT")
      .select("id");
    if (!locked || (locked as unknown[]).length === 0) {
      return NextResponse.json({ error: "合同状态已变更，请刷新后重试" }, { status: 409 });
    }
    contract.negotiation_status = "LOCKED";
  } else if (feeWaiverOptOut && negStatus === "LOCKED") {
    // 批20 D：已锁定合同补落免券意向（结算侧读 terms 跳过券消费）
    try {
      const termsObj: Record<string, unknown> = contract.terms ? (JSON.parse(contract.terms) as Record<string, unknown>) : {};
      if (termsObj.feeWaiverOptOut !== true) {
        termsObj.feeWaiverOptOut = true;
        await svc.from("contracts").update({ terms: JSON.stringify(termsObj) }).eq("id", contractId);
      }
    } catch { /* terms 损坏按原样，结算按有券处理 */ }
  }

  if (contract.fund_status === "HELD") {
    return NextResponse.json({ success: true, channel, contractId, idempotent: true });
  }
  if (contract.fund_status !== "PENDING" && contract.fund_status !== "PENDING_HELD") {
    return NextResponse.json({ error: "当前订单状态不可支付" }, { status: 400 });
  }

  const contractAmount = Number(contract.amount ?? 0);
  if (!(contractAmount > 0)) {
    return NextResponse.json({ error: "合同金额非法（≤0），不可付款" }, { status: 400 });
  }
  const demandId = rawDemandId ?? contract.demand_id ?? undefined;

  // 模块4 铁律：合同金额 === 实付金额（所见即所得）。publish_fee_due 等应收列不再进收银台，
  // 平台收入只在结算分配处理；这里绝不在合同价之外临时加价。

  // 批19C 抵扣券预核（在建单台账前）：本人可用券才可核销，金额钳至合同额内；
  // 结算基数仍按完整 contractAmount（绝不扣师傅工钱），贴补金额单独记账至 contracts.platform_subsidy_yuan。
  let voucherSubsidyYuan = 0;
  let voucherRowId: string | null = null;
  if (isSelfPay && typeof rawVoucherId === "string" && rawVoucherId) {
    try {
      const { data: vRow } = await svc
        .from("user_vouchers")
        .select("id, amount_yuan, status, expires_at")
        .eq("id", rawVoucherId)
        .eq("user_id", user.id)
        .maybeSingle();
      const v = vRow as { id: string; amount_yuan: number; status: string; expires_at: string } | null;
      if (v && v.status === "available" && Date.parse(v.expires_at) > Date.now()) {
        voucherRowId = v.id;
        voucherSubsidyYuan = Math.min(Math.round(Number(v.amount_yuan) * 100) / 100, contractAmount);
      }
    } catch {
      voucherSubsidyYuan = 0;
      voucherRowId = null;
    }
  }
  const payableAmount = Math.round((contractAmount - voucherSubsidyYuan) * 100) / 100;

  const recordPayment = async (
    ch: string,
    provider: string,
    status: string,
    providerPaymentId: string | null,
  ): Promise<boolean> => {
    const { error } = await svc.from("payments").insert({
      contract_id: contractId,
      channel: ch,
      amount: payableAmount,
      status,
      provider,
      provider_payment_id: providerPaymentId,
    });
    if (error) {
      console.error("[payment/create] payments ledger insert failed:", error.message);
      return false;
    }
    return true;
  };

  // 模块4 通道前置硬化：未配置直接拒绝（不写台账、不假成功）；sandbox 变体由环境开关决定
  const sandboxVariant = process.env.PAYMENT_SANDBOX === "true" ? "sandbox" : undefined;
  const channelNotConfigured = () =>
    NextResponse.json({ error: "该支付通道暂未配置，请稍后再试或联系平台", code: "CHANNEL_NOT_CONFIGURED" }, { status: 400 });

  if (channel === "stripe") {
    if (!process.env.STRIPE_SECRET_KEY) return channelNotConfigured();
    let stripeClient: Stripe;
    try {
      stripeClient = getStripeClient();
    } catch {
      return channelNotConfigured();
    }
    const paymentIntent = await stripeClient.paymentIntents.create({
      amount: Math.round(contractAmount * 100),
      currency: "cny",
      metadata: {
        contract_id: contractId,
        customer_id: contract.customer_id ?? user.id,
        payer_user_id: user.id,
        proxy_pay: isProxyPay ? "1" : "0",
        demand_id: demandId || "",
      },
    });
    await recordPayment("stripe", "stripe", "PENDING", paymentIntent.id ?? null);
    await recordProxyAuthorized("stripe");
    return NextResponse.json({
      success: true,
      channel: "stripe",
      clientSecret: paymentIntent.client_secret,
      contractId,
      proxyPaid: isProxyPay,
    });
  }

  if (channel === "alipay") {
    let provider: ReturnType<ReturnType<typeof getPaymentRegistry>["get"]>;
    try {
      provider = getPaymentRegistry().get("alipay", sandboxVariant);
    } catch {
      return channelNotConfigured();
    }
    if (!provider.isConfigured()) return channelNotConfigured();
    const result = await provider.createPayment({
      orderId: contract.id,
      amount: contractAmount,
      description: `订单支付: ${contract.id.slice(0, 8)}...`,
    });
    if (!result.success) {
      return NextResponse.json({ error: result.error || "支付通道暂不可用", code: "CHANNEL_UNAVAILABLE" }, { status: 400 });
    }
    await recordPayment("alipay", "alipay", "PENDING", result.providerPaymentId ?? null);
    await recordProxyAuthorized("alipay");
    return NextResponse.json({
      success: true,
      channel: "alipay",
      payUrl: result.payUrl,
      contractId: contract.id,
      proxyPaid: isProxyPay,
    });
  }

  if (channel === "wechat") {
    let provider: ReturnType<ReturnType<typeof getPaymentRegistry>["get"]>;
    try {
      provider = getPaymentRegistry().get("wechat", sandboxVariant);
    } catch {
      return channelNotConfigured();
    }
    if (!provider.isConfigured()) return channelNotConfigured();
    const prepayId = `mock_${crypto.randomUUID()}`;
    const created = await provider.createPayment({
      orderId: contract.id,
      amount: contractAmount,
      description: `订单支付: ${contract.id.slice(0, 8)}...`,
      metadata: { prepayId },
    });
    if (!created.success) {
      return NextResponse.json({ error: created.error || "支付通道暂不可用", code: "CHANNEL_UNAVAILABLE" }, { status: 400 });
    }
    await recordPayment("wechat", "wechat", "PENDING", created.providerPaymentId ?? prepayId);
    await recordProxyAuthorized("wechat");
    return NextResponse.json({
      success: true,
      channel: "wechat",
      jsapiParams: created.extra?.jsapiParams,
      contractId: contract.id,
      proxyPaid: isProxyPay,
    });
  }

  if (channel === "mock") {
    // 模块4 金融级防双写：先 CAS 抢占 HELD（只有抢占成功者可写成功台账），失败并发请求不留假成功流水
    const { data: advanced } = await svc
      .from("contracts")
      .update({ fund_status: "HELD" })
      .eq("id", contract.id)
      .in("fund_status", ["PENDING", "PENDING_HELD"])
      .select("id");
    if (!advanced || (advanced as unknown[]).length === 0) {
      return NextResponse.json({ error: "合同状态已变更，请刷新后重试" }, { status: 409 });
    }
    const ledgerOk = await recordPayment("mock", "mock", "SUCCEEDED", `mock_${crypto.randomUUID()}`);
    // 批19C 券核销落账：券置 used + 平台贴补记 contracts.platform_subsidy_yuan（师傅结算基数完整合同额不变）
    if (ledgerOk && voucherRowId && voucherSubsidyYuan > 0) {
      await svc
        .from("user_vouchers")
        .update({ status: "used", used_contract_id: contractId })
        .eq("id", voucherRowId)
        .eq("status", "available");
      await svc
        .from("contracts")
        .update({ platform_subsidy_yuan: voucherSubsidyYuan })
        .eq("id", contractId);
      // 平台贴补台账行：transactions.user_id 可空（平台层），避开 wallet_logs 对 profiles 的外键。
      await svc
        .from("transactions")
        .insert({
          user_id: null,
          contract_id: contractId,
          type: "VOUCHER_SUBSIDY",
          amount: -voucherSubsidyYuan,
          balance_before: 0,
          balance_after: 0,
          description: `抵扣券平台贴补（券 ${voucherRowId.slice(0, 8)}，买家实付 ¥${payableAmount}，师傅按全额 ¥${contractAmount} 结算）`,
        })
        .then(() => {}, () => {});
    }
    if (!ledgerOk) {
      // 台账失败回滚抢占，绝不假托管
      await svc
        .from("contracts")
        .update({ fund_status: "PENDING_HELD" })
        .eq("id", contract.id)
        .eq("fund_status", "HELD")
        .then(() => {}, () => {});
      return NextResponse.json({ error: "支付台账写入失败" }, { status: 500 });
    }

    try {
      await addContractEvent({
        contractId: contract.id,
        actorId: user.id,
        fromStatus: "PENDING_HELD",
        toStatus: "HELD",
        action: "PAYMENT_ESCROW_HELD",
        metadata: JSON.stringify({ channel: "mock", amount: contractAmount, paidBy: user.id, ...(isProxyPay ? { proxyPaid: true, customerId: contract.customer_id ?? null, groupId: proxyEval?.groupId ?? null } : {}) }),
      });
    } catch (e) {
      console.error("[payment/create] contract event log failed:", e);
    }
    try {
      const { writeSystemEvent } = await import("@/lib/chat/system-event");
      await writeSystemEvent(contract.id, "全款已到平台暂存，服务方干完活、您确认后才扣款放款，可以开始服务了。", svc);
    } catch {
      /* 系统事件失败不阻塞托管结论 */
    }
    try {
      await appendEvidence({
        orderId: contract.id,
        eventType: "PAYMENT_ESCROW_HELD",
        payload: { channel: "mock", amount: contractAmount, paidBy: user.id, ...(isProxyPay ? { proxyPaid: true, customerId: contract.customer_id ?? null, groupId: proxyEval?.groupId ?? null } : {}) },
        capturedBy: user.id,
      });
    } catch (e) {
      console.error("[payment/create] evidence append failed:", e);
    }
    if (contract.provider_id) {
      await svc
        .from("notifications")
        .insert({
          user_id: contract.provider_id,
          title: "付款已到平台暂存",
          content: isProxyPay ? "家人已帮您付好全款到平台暂存，请按约定开始服务。" : "下单人已付全款到平台暂存，请按约定开始服务。",
          type: "payment",
        })
        .then(() => {}, () => {});
    }
    if (isProxyPay && contract.customer_id) {
      await svc
        .from("notifications")
        .insert({
          user_id: contract.customer_id,
          title: PROXY_PAY_DONE_TITLE,
          content: proxyPayDoneContent(contractAmount),
          type: "pay",
          link_url: `/workspace/contracts/${contract.id}`,
          metadata: { paidBy: user.id, proxyPaid: true, groupId: proxyEval?.groupId ?? null },
        })
        .then(() => {}, () => {});
    }

    // 模块4：托管成交即退还 ¥1 诚意金（缴过才退，失败不阻断托管结论）
    if (demandId) {
      try {
        const { refundPublishDepositOnHeld } = await import("@/lib/demand/publish-deposit");
        await refundPublishDepositOnHeld(svc, demandId, contract.customer_id ?? user.id);
      } catch {
        /* 诚意金退还失败不影响托管成立，台账可事后补处理 */
      }
    }

    return NextResponse.json({
      success: true,
      channel: "mock",
      contractId: contract.id,
      proxyPaid: isProxyPay,
    });
  }

  return NextResponse.json({ error: "不支持的支付方式" }, { status: 400 });
});
