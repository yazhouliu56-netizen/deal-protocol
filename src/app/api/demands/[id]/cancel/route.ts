import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { voidUnmatchedDemand } from "@/lib/demand/unmatched";
import { resolveFamilyPayerAccess } from "@/lib/household/family-access";

/**
 * P5b 未匹配取消 ＋ P6 已接单取消补偿（用户裁决 2026-09-18）。
 * - OPEN/MATCHED 无人接：CANCELLED＋定制作废（发布费不退／未收作废）；
 * - ASSIGNED/DEPARTED/ARRIVED：3 分钟冷静免费，否则补偿＝预估×基准（未到×1/已到×2），
 *   记应收 comp_due（实收在 escrow 支付时并入，平台零垫付）；
 * - STARTED+：不可取消（走纠纷）。
 */
export const POST = withAuth(async (req, user, ...args) => {
  const { id } = await (args[0] as { params: Promise<{ id: string }> }).params;
  // 批20 D：豁免卡勾选意向（缺省愿意使用兼容直调；显式 false 不消耗卡）
  const cancelBody = (await req.json().catch(() => ({}))) as { useWaiverCard?: unknown };
  const waiverWanted = cancelBody.useWaiverCard !== false;
  const svc = getServiceClient();

  const { data: demand } = await svc
    .from("demands")
    .select("id, status, demander_id, client_id, customer_id, matched_provider_id, fee_status, city_tier, estimated_arrival_min, assigned_at, timeslot_start, account_group_id, price, budget")
    .eq("id", id)
    .single();
  const d = demand as {
    id: string; status: string; demander_id: string; client_id: string;
    customer_id: string; matched_provider_id: string | null; fee_status?: string;
    city_tier?: number; estimated_arrival_min?: number | null; assigned_at?: string | null;
    timeslot_start?: string | null; account_group_id?: string | null;
    price?: number | null; budget?: number | null;
  } | null;
  if (!d) return NextResponse.json({ error: "需求不存在" }, { status: 404 });
  const isOwner = d.demander_id === user.id || d.client_id === user.id || d.customer_id === user.id;
  // 第2-1A刀：叠加同家庭户主/payer_admin 代取消（服务端核实买家同组关系；其余仍 403）。
  let authorized = isOwner;
  if (!authorized && d.account_group_id) {
    const access = await resolveFamilyPayerAccess(svc, {
      actorId: user.id,
      buyerId: d.customer_id || d.demander_id,
      groupId: d.account_group_id,
    });
    authorized = access.allowed;
  }
  if (!authorized) return NextResponse.json({ error: "仅发单方可取消" }, { status: 403 });

  // 未匹配：P5b 作废路径（3B：BOOKED 预约未接单同走此路，修复预约单取消 409）
  if (!d.matched_provider_id && (d.status === "OPEN" || d.status === "MATCHED" || d.status === "BOOKED")) {
    const { error } = await svc
      .from("demands")
      .update({ status: "CANCELLED" })
      .eq("id", id)
      .in("status", ["OPEN", "MATCHED", "BOOKED"]);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const r = await voidUnmatchedDemand(svc, { id, fee_status: d.fee_status });
    return NextResponse.json({ success: true, customRefunded: r.customRefunded, compensation: 0 });
  }

  // 已接单：P6 补偿路径（STARTED+ 不可取消）。
  if (d.status !== "ASSIGNED" && d.status !== "DEPARTED" && d.status !== "ARRIVED") {
    return NextResponse.json(
      { error: "ORDER_CANCEL_NOT_ALLOWED", message: "当前状态不可取消（开工后走纠纷）" },
      { status: 409 },
    );
  }

  const { computeCompensation } = await import("@/base/cancel/compensation");
  const { getConfig } = await import("@/lib/platform/config");
  const cfg = await getConfig();
  const tier = d.city_tier === 1 ? "tier1" : d.city_tier === 3 ? "tier3" : "tier2";
  const bench = cfg.fees.cancelBenchmark?.[tier] ?? { twoWheel: 30, fourWheel: 70, etaMin: 25 };
  // 交通工具按师傅档案（缺席回落两轮）。
  const { data: prof } = await svc
    .from("profiles")
    .select("vehicle")
    .eq("id", d.matched_provider_id)
    .single();
  const vehicle = (prof as { vehicle?: string } | null)?.vehicle === "fourWheel" ? "fourWheel" : "twoWheel";
  const comp = computeCompensation({
    assignedAtMs: d.assigned_at ? Date.parse(d.assigned_at) : Date.now(),
    cancelAtMs: Date.now(),
    etaMin: d.estimated_arrival_min ?? bench.etaMin,
    hourlyRate: vehicle === "fourWheel" ? bench.fourWheel : bench.twoWheel,
    arrived: d.status === "ARRIVED",
    // 第4A刀：补偿封顶入参（预算 50% 上限由纯核执行）
    budgetYuan: d.price ?? d.budget ?? null,
  });

  // 3B H9：有合同时补偿额改走统一规则核（与合同取消/争议终止同核）；
  // 3 分钟冷静期免费口径保留（comp.free 时为 0）。无合同/解析失败回落 ETA 基准。
  let finalCompensation = comp.amount;
  let refundSource: "contract-rules" | "eta-benchmark" = "eta-benchmark";
  if (!comp.free) {
    try {
      const { data: contractRow } = await svc
        .from("contracts")
        .select("id, protocol_id, ammo_id, amount, fund_status")
        .eq("demand_id", id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const crow = contractRow as {
        id?: string; protocol_id?: string | null; ammo_id?: string | null;
        amount?: number | null; fund_status?: string | null;
      } | null;
      if (crow?.protocol_id || crow?.ammo_id) {
        const { getProtocol } = await import("@/base/order/protocol-definitions");
        const def =
          (crow.protocol_id ? getProtocol(crow.protocol_id) : undefined) ??
          (crow.ammo_id ? getProtocol(crow.ammo_id) : undefined);
        if (def) {
          const { calculateUnifiedRefund, demandStatusToServiceStage } =
            await import("@/base/money/refund-unified");
          const u = calculateUnifiedRefund({
            protocolDef: def,
            serviceStage: demandStatusToServiceStage(d.status),
            amountYuan: Number(crow.amount ?? 0) || 0,
            startsAtMs: d.timeslot_start ? Date.parse(d.timeslot_start) : null,
          });
          finalCompensation = u.provider;
          refundSource = "contract-rules";
        }
      }
    } catch (unifiedErr) {
      console.error("[demands/cancel] unified refund calc failed, eta-benchmark fallback:", unifiedErr);
    }
  }

  // 先 CAS 取消 demand 并校验影响行数：0 行即已被并发取消/推进，立即停手（券不消耗、钱不退）。
  const { data: cancelledRows, error: cancelError } = await svc
    .from("demands")
    .update({
      status: "CANCELLED",
      comp_due: finalCompensation,
    })
    .eq("id", id)
    .in("status", ["ASSIGNED", "DEPARTED", "ARRIVED"])
    .select("id");
  if (cancelError) return NextResponse.json({ error: cancelError.message }, { status: 500 });
  if (!cancelledRows || (cancelledRows as unknown[]).length === 0) {
    return NextResponse.json({ error: "ORDER_ALREADY_CANCELLED", message: "该订单已处理（已取消或已推进），请勿重复操作" }, { status: 409 });
  }

  // 批20 豁免卡路径二（主取消违约金）：CAS 成功后才消耗豁免卡 → 违约金全免（comp_due=0、全额退托管款）。
  let waiverCardUsed = false;
  if (waiverWanted && finalCompensation > 0 && !comp.free) {
    try {
      const { consumeRescheduleWaiverCard } = await import("@/lib/membership/service");
      const { resolveHouseholdMemberIds } = await import("@/lib/settlement/batch20");
      const groupMembers = await resolveHouseholdMemberIds(svc, d.account_group_id);
      const { data: linkedContract } = await svc
        .from("contracts")
        .select("id")
        .eq("demand_id", id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const voucherContractId = (linkedContract as { id?: string } | null)?.id ?? id;
      const consumed = await consumeRescheduleWaiverCard(svc, [user.id, ...groupMembers], voucherContractId);
      if (consumed) {
        finalCompensation = 0;
        waiverCardUsed = true;
        await svc.from("demands").update({ comp_due: 0 }).eq("id", id);
      }
    } catch { /* 券服务缺席按原违约金 */ }
  }

  // 3B：未付款合同同步作废（仅 PENDING_HELD——已托管 HELD 的走合同取消/争议路径不动）
  try {
    await svc
      .from("contracts")
      .update({ fund_status: "CANCELLED", negotiation_status: "VOIDED" })
      .eq("demand_id", id)
      .eq("fund_status", "PENDING_HELD");
  } catch (voidErr) {
    console.error("[demands/cancel] linked contract void failed:", voidErr);
  }

  // 定制行同步作废（溢价未发生；平台 1 元/项按"已匹配取消不退"保留应收）。
  await voidUnmatchedDemand(svc, { id, fee_status: d.fee_status }, { keepFees: true });

  // 模块4：已托管合同取消时真退款（合同款 - 应付服务方补偿）+ ¥1 诚意金没收（主动取消不退）
  try {
    const { markPublishDepositForfeited } = await import("@/lib/demand/publish-deposit");
    await markPublishDepositForfeited(svc, id);
    const { data: heldRow } = await svc
      .from("contracts")
      .select("id, amount, fund_status")
      .eq("demand_id", id)
      .eq("fund_status", "HELD")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const held = heldRow as { id: string; amount: number | null } | null;
    if (held) {
      // 单事务：合同 HELD→CANCELLED 作废 + comp 补偿真入服务方账（整数分，幂等键防重放）；
      // 余款经原路退款（累计上限+幂等占位）。三腿和 ≡ 托管额。
      const { cancelHeldContractAtomic } = await import("@/lib/wallet/wallet-atomic");
      const compCents = Math.round(finalCompensation * 100);
      const transitioned = await cancelHeldContractAtomic(svc, {
        contractId: held.id,
        providerId: d.matched_provider_id as string,
        compCents,
        marker: `cancel_comp:${id}`,
        description: `取消违约补偿: 需求 ${id} 补偿 ¥${finalCompensation}`,
      });
      if (transitioned) {
        const refundYuan = Math.max(0, (Number(held.amount ?? 0) || 0) - finalCompensation);
        if (refundYuan > 0) {
          const { refundEscrow } = await import("@/lib/payment/refund-service");
          const refundRes = await refundEscrow({ contractId: held.id, amountYuan: refundYuan, reason: "demand_cancel", sourceKey: `demand_cancel:${id}` });
          if (!refundRes.ok && !refundRes.skipped) {
            console.warn("[demands/cancel] escrow refund not ok:", refundRes.error ?? refundRes.refundRef);
          }
        }
      }
    }
  } catch (refundErr) {
    console.error("[demands/cancel] escrow refund skipped:", refundErr);
  }

  return NextResponse.json({
    success: true,
    compensation: finalCompensation,
    free: comp.free,
    arrived: d.status === "ARRIVED",
    refundSource,
    waiverCardUsed,
  });
});
