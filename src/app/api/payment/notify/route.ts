import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import { getPaymentRegistry } from "@/adapters/payment/registry";
import { addContractEvent } from "@/lib/contract/events";
import { emitEvent } from "@/lib/event-bus";
import { findProxyPayerForContract, proxyPayDoneContent, PROXY_PAY_DONE_TITLE } from "@/lib/household/proxy-pay";
import { confirmAddendumPaid, findAddendumPaymentCandidate, AddendumError } from "@/lib/contract/addendums";

export async function POST(request: Request) {
  const rawBody = await request.text();
  const channel = request.headers.get("x-payment-channel") || "alipay";

  const svc = getServiceClient();

  // P1-5 改道：生产双通道经 PaymentRegistry（handleNotify→verifyWebhook 一对一
  // 等价映射，验签算法本体 payment-core 零触碰）。
  const provider = getPaymentRegistry().get(channel);

  if (!provider.isConfigured()) {
    return NextResponse.json({ error: "Payment channel not configured" }, { status: 400 });
  }

  let result;
  try {
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    result = await provider.verifyWebhook({ payload: rawBody, headers });
  } catch (e) {
    console.warn("Payment notify handling failed:", e);
    return NextResponse.json({ error: "Notify processing failed" }, { status: 400 });
  }

  if (!result.success) {
    return NextResponse.json({ error: "Payment verification failed" }, { status: 400 });
  }

  // WebhookVerifyResult 可选字段 → NotifyResult 必填语义的守恒投影
  // （生产通道 handleNotify 恒返回两字段，空串兜底仅为类型收窄）。
  const notifyOrderId = result.orderId ?? "";
  const notifyTradeNo = result.tradeNo ?? "";

  const { data: contract, error: contractError } = await svc
    .from("contracts")
    .select("id, fund_status, amount, demand_id, customer_id")
    .eq("id", notifyOrderId)
    .single();

  if (contractError || !contract) {
    console.warn(`Payment notify: contract ${result.orderId} not found`);
    return NextResponse.json({ error: "Contract not found" }, { status: 404 });
  }

  // 全站重整第2B批：增项补款回调（合同已 HELD，必须在下方 HELD 早退之前分流）；
  // 金额核对后与 mock 路径共用 confirmAddendumPaid 原子确认，不收通道费。
  const notifyCbAmount = (result as unknown as { amount?: number }).amount;
  const addendumCandidate = await findAddendumPaymentCandidate(svc, {
    contractId: notifyOrderId, providerPaymentId: notifyTradeNo || null,
    paidAmountYuan: typeof notifyCbAmount === "number" ? notifyCbAmount : null,
  }).catch(() => null);
  if (addendumCandidate?.addendum_id) {
    if (typeof notifyCbAmount === "number" && Math.abs(notifyCbAmount - Number(addendumCandidate.amount ?? 0)) > 0.01) {
      console.warn(`[payment/notify] addendum amount mismatch order=${notifyOrderId} cb=${notifyCbAmount} ledger=${addendumCandidate.amount}`);
      return NextResponse.json({ error: "Amount mismatch" }, { status: 400 });
    }
    try {
      const proxyAudit = await findProxyPayerForContract(svc, notifyOrderId, addendumCandidate.addendum_id).catch(() => null);
      await confirmAddendumPaid(svc, {
        addendumId: addendumCandidate.addendum_id,
        paymentId: addendumCandidate.id,
        channel,
        providerPaymentId: notifyTradeNo || addendumCandidate.provider_payment_id,
        paidAmountYuan: typeof notifyCbAmount === "number" ? notifyCbAmount : addendumCandidate.amount,
        paidBy: proxyAudit?.paidBy ?? null,
        proxyPaid: !!proxyAudit,
      });
    } catch (e) {
      console.warn("[payment/notify] addendum confirm failed:", e instanceof Error ? e.message : e);
      if (e instanceof AddendumError) {
        return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
      }
      return NextResponse.json({ error: "Addendum confirm failed" }, { status: 500 });
    }
    if (channel === "alipay") return new NextResponse("success", { status: 200 });
    return NextResponse.json({ code: "SUCCESS", message: "成功" });
  }

  if (contract.fund_status === "HELD") {
    return NextResponse.json({ success: true, message: "Already settled" });
  }

  // 模块4 金融级防线：金额必须严格等于合同应付；推进必须 CAS（已作废合同绝不复活）
  const contractAmount = Number((contract as { amount?: number | null }).amount ?? 0) || 0;
  const { data: pendingRows } = await svc
    .from("payments")
    .select("id, amount")
    .eq("contract_id", notifyOrderId)
    .eq("status", "PENDING")
    .order("created_at", { ascending: false })
    .limit(1);
  const pendingRow = ((pendingRows ?? []) as Array<{ id: string; amount: number | null }>)[0] ?? null;
  const callbackAmount = (result as unknown as { amount?: number }).amount;
  const expected = pendingRow ? Number(pendingRow.amount ?? 0) : contractAmount;
  if (typeof callbackAmount === "number" && Math.abs(callbackAmount - contractAmount) > 0.01) {
    console.warn(`[payment/notify] amount mismatch order=${notifyOrderId} cb=${callbackAmount} contract=${contractAmount}`);
    return NextResponse.json({ error: "Amount mismatch" }, { status: 400 });
  }
  if (pendingRow && Math.abs(Number(pendingRow.amount ?? 0) - contractAmount) > 0.01) {
    console.warn(`[payment/notify] pending ledger amount mismatch order=${notifyOrderId}`);
    return NextResponse.json({ error: "Amount mismatch" }, { status: 400 });
  }
  void expected;

  const { data: advanced, error: updateError } = await svc
    .from("contracts")
    .update({ fund_status: "HELD" })
    .eq("id", notifyOrderId)
    .in("fund_status", ["PENDING", "PENDING_HELD"])
    .select("id");

  if (updateError) {
    console.warn("Failed to update contract fund_status:", updateError);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
  if (!advanced || (advanced as unknown[]).length === 0) {
    // 已作废/已结算：确认收悉但绝不复活（防超时释放后被迟到回调拉回 HELD）
    console.warn(`[payment/notify] CAS lost for ${notifyOrderId} (fund=${contract.fund_status}), ack without resurrect`);
    if (channel === "alipay") return new NextResponse("success", { status: 200 });
    return NextResponse.json({ code: "SUCCESS", message: "Already settled or voided" });
  }

  // 原子更新最初 PENDING 台账为成功（无预建行则补插一条成功行）
  if (pendingRow) {
    await svc
      .from("payments")
      .update({ status: "SUCCEEDED", provider_payment_id: notifyTradeNo || undefined })
      .eq("id", pendingRow.id)
      .eq("status", "PENDING")
      .then(() => {}, () => {});
  } else {
    await svc
      .from("payments")
      .insert({
        contract_id: notifyOrderId,
        channel,
        amount: contractAmount,
        status: "SUCCEEDED",
        provider: channel,
        provider_payment_id: notifyTradeNo || null,
      })
      .then(() => {}, () => {});
  }

  const { data: contractData } = await svc
    .from("contracts")
    .select("customer_id, provider_id, demand_id, amount")
    .eq("id", notifyOrderId)
    .single();

  // P7 阶段物化：demand 计划（用户确认版）→ milestone_schedules 行（PENDING 台账）。
  // 检查点释放暂走 Type1 整单路（release_checkpoint_rpc 已退役：零生产调用方，
  // 代码封装层出清，DB 函数体按 F2 只增不改保留）。
  // 无计划/单阶段默认 → 不建行（整单走既有 Type1 路，不扰动）。
  try {
    const demandId = (contractData as { demand_id?: string | null } | null)?.demand_id
    const total = Number((contractData as { amount?: number } | null)?.amount) || 0
    if (demandId && total > 0) {
      const { data: dem } = await svc.from("demands").select("protocol_id").eq("id", demandId).single()
      const protocolId = (dem as { protocol_id?: string } | null)?.protocol_id
      if (protocolId) {
        const { data: proto } = await svc.from("protocols").select("category_fields").eq("id", protocolId).single()
        const stages = ((proto as { category_fields?: Record<string, unknown> } | null)?.category_fields?.stages ?? []) as {
          title: string; weightPct: number; acceptance: string
        }[]
        const multi = stages.filter((s) => s && Number.isInteger(s.weightPct) && s.weightPct > 0 && s.weightPct < 100)
        if (multi.length > 0) {
          // 3B：接单时已预建分期行（assign 同步生成）——已存在则跳过物化防重复双行
          const { data: existingRows } = await svc
            .from("milestone_schedules")
            .select("id")
            .eq("contract_id", notifyOrderId)
            .limit(1)
          if (!existingRows || existingRows.length === 0) {
            const { stageAmounts } = await import("@/base/stages/plan")
            const amounts = stageAmounts(total, multi)
            const { error: msError } = await svc.from("milestone_schedules").insert(
              multi.map((s, i) => ({
                contract_id: notifyOrderId,
                title: s.title,
                amount: amounts[i],
                step_number: i + 1,
                status: "PENDING",
              })),
            )
            if (msError) throw msError
          }
        }
      }
    }
  } catch (e) {
    console.warn("[payment/notify] milestone materialize skipped:", e instanceof Error ? e.message : e)
  }


  // 模块4：合同价即实付价，应收三费不再进收款/回调（平台收入只在结算分配）
  if (contractData?.demand_id) {
    try {
      const { refundPublishDepositOnHeld } = await import("@/lib/demand/publish-deposit");
      await refundPublishDepositOnHeld(svc, String(contractData.demand_id), (contractData as { customer_id?: string | null }).customer_id ?? null);
    } catch {
      /* 诚意金退还失败不阻断托管主流程 */
    }
  }
  if (contractData) {
    // 第 2 刀：反查代付授权审计，真实付款人优先于合同 customer 落审计与长辈通知口径。
    const proxyAudit = await findProxyPayerForContract(svc, notifyOrderId).catch(() => null);
    await addContractEvent({
      contractId: notifyOrderId,
      actorId: proxyAudit?.paidBy ?? contractData.customer_id,
      fromStatus: contract.fund_status,
      toStatus: "HELD",
      action: "pay",
      reason: `Payment completed via ${channel}, trade no: ${result.tradeNo}`,
      metadata: JSON.stringify({
        paymentChannel: channel,
        tradeNo: notifyTradeNo,
        ...(proxyAudit ? { paidBy: proxyAudit.paidBy, proxyPaid: true, customerId: proxyAudit.customerId || contractData.customer_id, groupId: proxyAudit.groupId } : {}),
      }),
    });

    await svc.from("notifications").insert([
      proxyAudit
        ? {
            user_id: contractData.customer_id,
            title: PROXY_PAY_DONE_TITLE,
            content: proxyPayDoneContent(Number((contractData as { amount?: number }).amount) || null),
            type: "pay",
          }
        : {
            user_id: contractData.customer_id,
            title: "支付成功",
            content: `订单 ${notifyOrderId.slice(0, 8)}... 支付已完成，款项已到平台暂存`,
            type: "pay",
          },
      {
        user_id: contractData.provider_id,
        title: "支付成功",
        content: proxyAudit
          ? `订单 ${notifyOrderId.slice(0, 8)}... 家人已帮您付好，款项已到平台暂存，请开始服务`
          : `订单 ${notifyOrderId.slice(0, 8)}... 客户已付款，请开始服务`,
        type: "pay",
      },
    ]);
  }

  await emitEvent({ type: 'order', id: notifyOrderId, action: 'pay', userId: 'system', metadata: { fundStatus: 'HELD', paymentChannel: channel, tradeNo: notifyTradeNo } });

  if (channel === "alipay") {
    return new NextResponse("success", { status: 200 });
  }

  return NextResponse.json({ code: "SUCCESS", message: "成功" });
}
