import { NextResponse, NextRequest } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import { addContractEvent } from "@/lib/contract/events";
import { handleSatisfactionBatch, releaseSatisfactionBase, settleSatisfactionBatch } from "@/lib/contract/satisfaction";
// D-5 Phase E：协议定义资产归位 Base + 超时放款校验收编 Base 纯函数核
import { validateContractAction } from "@/base/order/contract-engine";
import { getProtocol } from "@/base/order/protocol-definitions";
// D-5 Phase D：SLA 违约扫描自进程内轮询迁入 cron 权威触发（业务不丢）
import { checkAndEnforceSLA } from "@/lib/sla-enforcer";
import { cronAuthGuard } from "@/lib/cron-auth";

export async function GET(request: NextRequest) {
  const denied = cronAuthGuard(request);
  if (denied) return denied;

  // R10：cron 系 CRON_SECRET 自证的系统节拍，无用户会话——必须走 service；
  // 匿名读 contracts/orders 全被 parties 策略过滤，写全被拒（RLS 全断血训）。
  const supabase = getServiceClient();
  const results: string[] = [];

  // 批13 节拍拆分：?scope=hourly 只跑小时级任务（里程碑自动放款/未匹配作废/周期下期），
  // ?scope=daily 只跑每日任务（自动完成/满足度/盲评揭晓/SLA）；缺省 all 全跑（手动与测试兼容）。
  const scopeParam = request.nextUrl.searchParams.get("scope") ?? "all";
  const scope =
    scopeParam === "hourly" || scopeParam === "daily" || scopeParam === "weekly" ? scopeParam : "all";
  const runHourly = scope === "all" || scope === "hourly";
  const runDaily = scope === "all" || scope === "daily";
  // 批21 周结节拍：每周一固定统一结算（供给绩效上周池 + 需求助力满 72h 者）
  const runWeekly = scope === "all" || scope === "weekly";
  results.push(`scope: ${scope}`);

  try {
    const now = new Date();
    if (runDaily) {
    // 1. Auto-complete: contracts where autoCompleteAt has passed (engine validates per protocol)

    const { data: autoCompletable, error: fetchError } = await supabase
      .from('contracts')
      .select('*')
      .eq('fund_status', 'HELD')
      // 全站重整第3批：安灯暂停中的合同不自动完成（恢复时顺延 auto_complete_at 后再到期）。
      .is('paused_at', null)
      .lte('auto_complete_at', now.toISOString());

    if (fetchError) {
      results.push(`auto_complete FETCH ERROR: ${fetchError.message}`);
    } else {
      for (const contract of (autoCompletable ?? [])) {
        try {
          if ((contract as { paused_at?: unknown }).paused_at) {
            results.push(`auto_complete SKIP_PAUSED ${contract.id}`);
            continue;
          }
          const protocolDef = getProtocol(contract.protocol_id);
          if (!protocolDef) {
            results.push(`auto_complete SKIP ${contract.id}: unknown protocol ${contract.protocol_id}`);
            continue;
          }

          const guard = validateContractAction(
            protocolDef,
            "auto_complete",
            {
              fundStatus: contract.fund_status ?? "",
              serviceStage: contract.service_stage ?? 0,
              role: "SYSTEM",
            },
            {
              contract: {
                id: contract.id,
                fundStatus: contract.fund_status ?? "",
                disputeStatus: contract.dispute_status,
                serviceStage: contract.service_stage ?? 0,
                providerId: contract.provider_id,
                customerId: contract.customer_id,
                amount: contract.amount,
                completedAt: contract.completed_at,
                autoCompleteAt: contract.auto_complete_at,
              },
              actor: { id: "system", role: "SYSTEM" },
            },
          );

          if (guard) {
            results.push(`auto_complete BLOCKED ${contract.id}: ${guard}`);
            continue;
          }

          await supabase
            .from('contracts')
            .update({
              fund_status: "COMPLETED",
              completed_at: now.toISOString(),
              auto_complete_at: null,
            })
            .eq('id', contract.id);

          await addContractEvent({
            contractId: contract.id,
            actorId: contract.provider_id,
            fromStatus: "HELD",
            toStatus: "COMPLETED",
            action: "auto_complete",
            reason: "超时未响应，自动确认完成",
          });

          await handleSatisfactionBatch(contract.id);
          results.push(`auto_complete: ${contract.id}`);
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          results.push(`auto_complete FAILED ${contract.id}: ${msg}`);
        }
      }
    }

    // 2. P4 双钟表（用户裁决 2026-09-18）：R5 整单释放已退役。
    // (a) base 扫：HELD 但未记 base 账的行补记（HELD 入口崩溃 recovery）；
    // (b) 批量：窗过 hold 按师傅 N=10/T=7 天结算＋评价同步解密。
    try {
      const held = await supabase
        .from('contracts')
        .select('id')
        .eq('fund_status', 'SATISFACTION_HELD')
        .limit(200);
      if (held.error) throw held.error;
      let based = 0;
      for (const c of ((held.data ?? []) as { id: string }[])) {
        try {
          const r = await releaseSatisfactionBase(c.id);
          if (r.released) {
            based += 1;
            results.push(`satisfaction_base: ${c.id} (base ¥${(r.providerNetCents ?? 0) / 100})`);
          }
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          results.push(`satisfaction_base FAILED ${c.id}: ${msg}`);
        }
      }
      if (based === 0) results.push("satisfaction_base: 0 条需补记");
      const batches = await settleSatisfactionBatch(now.getTime());
      if (batches.length === 0) {
        results.push("satisfaction_batch: 0 组触发");
      }
      for (const b of batches) {
        results.push(
          `satisfaction_batch: 师傅 ${b.providerId.slice(0, 8)} ${b.contracts} 单 ¥${b.amountCents / 100}（${b.hooksPassed}/${b.hooksTotal} 勾）`,
        );
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`satisfaction_batch SKIP: ${msg}`);
    }

    // 3. 双盲到期批量揭晓（模块10 收官补齐）：扫 reveal_at 已到期的单方盲评，
    // 复用统一揭晓助手（翻转 + 幂等信用应用，credit_applied 防重复加分）。
    // 双方齐评的立即揭晓由提交/读时路径负责；本段只兜底"到期无人打开合同页"的尾巴。
    try {
      const { data: expiredRows } = await supabase
        .from("order_reviews")
        .select("id, contract_id")
        .eq("blind_state", "blind")
        .lte("reveal_at", now.toISOString())
        .limit(200);
      const expired = (expiredRows ?? []) as Array<{ id: string; contract_id: string }>;
      if (expired.length === 0) {
        results.push("blind_reveal: 0 条到期");
      } else {
        const { revealContractReviews } = await import("@/lib/review/reveal");
        const byContract = new Map<string, Set<string>>();
        for (const r of expired) {
          if (!byContract.has(r.contract_id)) byContract.set(r.contract_id, new Set());
          byContract.get(r.contract_id)!.add(r.id);
        }
        let revealedCount = 0;
        for (const cid of byContract.keys()) {
          const rows = await revealContractReviews(supabase, cid, now);
          revealedCount += rows.filter((r) => byContract.get(cid)!.has(r.id) && r.blind_state === "revealed").length;
        }
        results.push(`blind_reveal: 到期批量揭晓 ${revealedCount} 条（合同 ${byContract.size} 份）`);
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`blind_reveal SKIP: ${msg}`);
    }

    // 3.6 批15 评价展示批次生成（每日段）：待上墙满 5 条或超 14 天 → 生成批次快照（visible_at 随机抖动 3–7 天）
    try {
      const { generateDueReviewDisplayBatches } = await import("@/lib/review/display-batch");
      const gen = await generateDueReviewDisplayBatches(supabase, now);
      results.push(`review_display_batch: 生成 ${gen.generated} 批（涉及 ${gen.users} 位用户）`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`review_display_batch SKIP: ${msg}`);
    }

    // 3.7 批18 服务档案到期唤醒（每日段）：满保养周期且未提醒未关闭 → 每合同至多 1 次站内提醒（台账唯一键幂等）
    try {
      const { sweepMaintenanceReminders } = await import("@/lib/profile/service-archive");
      const sent = await sweepMaintenanceReminders(supabase, now);
      results.push(`maintenance_sweep: 新发唤醒 ${sent} 条`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`maintenance_sweep SKIP: ${msg}`);
    }

    // 3.7b 管家第3切片 长期委托到期巡检（每日段）：48h 窗口内幂等生成提案卡+条件推进+提醒，绝不自动发单。
    try {
      const { sweepDueConciergeGoals } = await import("@/lib/concierge/proactive-service");
      const sweptGoals = await sweepDueConciergeGoals({ svc: supabase, now });
      results.push(`concierge_goals_sweep: 扫描 ${sweptGoals.scanned} 提案 ${sweptGoals.proposed} 跳过 ${sweptGoals.skipped}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`concierge_goals_sweep SKIP: ${msg}`);
    }

    // 3.8 第2-3B刀 每日合规复核（每日段）：资质到期失效/14天提醒 + 透明违约阈值停单（双表+台账+通知，幂等）
    try {
      const { sweepQualificationExpiry, sweepViolationSuspensions } = await import("@/lib/safety/provider-compliance-sweep");
      const expiry = await sweepQualificationExpiry(supabase, now);
      const violations = await sweepViolationSuspensions(supabase, now);
      results.push(`compliance_sweep: 过期失效 ${expiry.expired} 到期提醒 ${expiry.warned} 停单 ${violations.suspended}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`compliance_sweep SKIP: ${msg}`);
    }

    // 双边匹配第1切片 软画像每日兜底（每日段）：过期画像与近期活跃服务者批量刷新（失败不影响其余巡检）
    try {
      const { batchRefreshProviderSoftProfiles } = await import("@/lib/matching/soft-profile-service");
      const soft = await batchRefreshProviderSoftProfiles({ limit: 30, staleHours: 24 });
      results.push(`soft_profile_sweep: 扫描 ${soft.scanned} 刷新 ${soft.refreshed} 失败 ${soft.failed}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`soft_profile_sweep SKIP: ${msg}`);
    }

    }
    if (runHourly) {
    // 3.5 批12 周期契约到期扫描：next_run_at 已到且当期已结算 → 生成下一期（结算钩子兜底）
    try {
      const { sweepDueRecurringPlans } = await import("@/lib/recurring/plans");
      const swept = await sweepDueRecurringPlans(supabase, now.toISOString());
      results.push(`recurring_sweep: 扫描 ${swept.scanned} 生成 ${swept.generated}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`recurring_sweep SKIP: ${msg}`);
    }

    }
    if (runDaily) {
    // 4. SLA 违约扫描（D-5 Phase D：自 sla-enforcer 进程内 setInterval 轮询迁入，60s→cron 权威节拍）
    try {
      const enforced = await checkAndEnforceSLA();
      results.push(`sla_enforced: ${enforced.length} 条`);
      for (const line of enforced) results.push(`  ${line}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`sla_enforce FAILED: ${msg}`);
    }

    }
    if (runHourly) {
    // 5. P5b 匹配失败作废（用户裁决 2026-09-18）：OPEN 超 24h 无人接 →
    // CANCELLED＋定制作废（发布费不退／未收作废；已收场景不可达，见 unmatched.ts）。
    try {
      const { voidUnmatchedDemand } = await import("@/lib/demand/unmatched");
      const cutoff = new Date(now.getTime() - 24 * 3600_000).toISOString();
      const stale = await supabase
        .from("demands")
        .select("id, fee_status")
        .eq("status", "OPEN")
        .is("matched_provider_id", null)
        .lte("created_at", cutoff)
        .limit(100);
      if (stale.error) throw stale.error;
      let voided = 0;
      for (const d of ((stale.data ?? []) as { id: string; fee_status?: string }[])) {
        try {
          const up = await supabase
            .from("demands")
            .update({ status: "CANCELLED" })
            .eq("id", d.id)
            .eq("status", "OPEN")
            .is("matched_provider_id", null);
          if (up.error) throw up.error;
          const r = await voidUnmatchedDemand(supabase, d);
          voided += 1;
          results.push(`unmatched_void: ${d.id}（定制退 ${r.customRefunded} 项）`);
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          results.push(`unmatched_void FAILED ${d.id}: ${msg}`);
        }
      }
      if (voided === 0) results.push("unmatched_void: 0 条到期");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`unmatched_void SKIP: ${msg}`);
    }

    // 6. 里程碑兜底（C 全功能 M4）：SUBMITTED 超 auto_confirm_at 系统自动放＋
    // 终局合同（SETTLED/CANCELLED）未终态行收敛 REFUNDED。
    try {
      const { sweepMilestoneTimeouts } = await import("@/lib/milestone/rows");
      const sweep = await sweepMilestoneTimeouts(supabase, now.toISOString());
      for (const id of sweep.autoReleased) results.push(`milestone_auto_release: ${id}`);
      for (const line of sweep.autoFailed) results.push(`milestone_auto FAILED: ${line}`);
      for (const id of sweep.closedTerminal) results.push(`milestone_terminal_close: ${id}`);
      if (
        sweep.autoReleased.length === 0 &&
        sweep.autoFailed.length === 0 &&
        sweep.closedTerminal.length === 0
      ) {
        results.push("milestone_sweep: 0 条到期");
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`milestone_sweep SKIP: ${msg}`);
    }

    // 7. 批15 RideCheck 行程安全探询（小时段）：超时未完工未报平安 → 探询双边；+2h 未回应升级亲友与管理员
    try {
      const { sweepRideChecks } = await import("@/lib/safety/ridecheck");
      const ride = await sweepRideChecks(supabase, now);
      results.push(`ridecheck_sweep: 探询 ${ride.probed} 升级 ${ride.escalated}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`ridecheck_sweep SKIP: ${msg}`);
    }

    // 7b. 第2-2B刀 异常超时未离场预警（小时段）：STARTED 超时 >60min 未暂停线下单幂等预警一次
    try {
      const { sweepOvertimeStayAlerts } = await import("@/lib/safety/overtime-stay-alert");
      const overtime = await sweepOvertimeStayAlerts(supabase, now);
      results.push(`overtime_stay_sweep: 预警 ${overtime.alerted} 跳过暂停 ${overtime.skippedPaused}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`overtime_stay_sweep SKIP: ${msg}`);
    }

    // 8. 批17B 质保返修超时巡检（小时段）：pending 过 48h 响应截止 → 转超时违约 + 扣分（页面惰性检查为双路兜底）
    try {
      const { sweepExpiredWarrantyClaims } = await import("@/lib/warranty/service");
      const flipped = await sweepExpiredWarrantyClaims(supabase, now);
      results.push(`warranty_sweep: 超时处置 ${flipped} 条`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`warranty_sweep SKIP: ${msg}`);
    }

    // 8b. 第 5 批波次到期兜底（小时段）：服务重启丢失进程内定时器时，wave2_due_at 已到仍
    // wave1_sent 的行经同一 CAS 补推第二波（防重与定时器/拒单联动同源）。
    try {
      const { sweepDueWaves } = await import("@/lib/dispatch/wave-dispatch");
      const swept = await sweepDueWaves(supabase, now.toISOString());
      results.push(`dispatch_wave_sweep: 扫描 ${swept.scanned} 补推 ${swept.sent}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push(`dispatch_wave_sweep SKIP: ${msg}`);
    }

    }

    // 9. 批21 双边活水周结（weekly 段）：供给侧上周全优绩效池分配入钱包 + 需求侧满 72h 助力统一发放
    if (runWeekly) {
      try {
        const { settleSupplyPerfWeek, settleDemandFeedbackWeek } = await import("@/lib/feedback/service");
        const { weekOfMs } = await import("@/lib/feedback/core");
        const prevWeekOf = weekOfMs(now.getTime() - 7 * 86400_000);
        const perf = await settleSupplyPerfWeek(supabase, prevWeekOf);
        const demand = await settleDemandFeedbackWeek(supabase, now.getTime());
        results.push(
          `feedback_weekly: perfWeek=${prevWeekOf} pool=${perf.poolYuan} payouts=${perf.payouts.length} already=${perf.alreadySettled} demandSessions=${demand.settledSessions} demandPaid=${demand.totalPaidYuan}`,
        );
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        results.push(`feedback_weekly SKIP: ${msg}`);
      }
    }
    return NextResponse.json({ checked: now.toISOString(), scope, results });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    results.push(`FATAL: ${msg}`);
    return NextResponse.json({ checked: new Date().toISOString(), results, error: msg }, { status: 500 });
  }
}
