/** 全站重整第 6 批自 ContractWorkspace 抽出的派生计算（纯函数：合同就绪后调用，无 hooks/副作用）。 */
import { isChatLocked, isRideOverdue } from "@/lib/safety/policy";
import type { ContractRow, MilestoneRow, ReviewInfo, TermsShape } from "./contract-workspace-shared";
import type { Dispatch, SetStateAction } from "react";

export interface ContractDerivedInput {
  contract: ContractRow;
  terms: TermsShape;
  userId: string | undefined;
  isCustomer: boolean;
  isProvider: boolean;
  demandStatus: string | null;
  milestones: MilestoneRow[];
  myReviewState: "none" | "blind" | "done";
  reviewInfo: ReviewInfo;
  reviewCooldown: boolean;
  reviewUnlockAt: string | null;
  blockedIds: string[];
  tabOverride: "fulfill" | "protocol" | "chat" | "safety" | null;
  setTabOverride: Dispatch<SetStateAction<"fulfill" | "protocol" | "chat" | "safety" | null>>;
}

export function deriveContractDerived(input: ContractDerivedInput) {
  const { contract, terms, userId, isCustomer, isProvider, demandStatus, milestones, myReviewState, reviewInfo, reviewCooldown, reviewUnlockAt, blockedIds, tabOverride, setTabOverride } = input;
  const fund = contract.fund_status ?? "";
  // 批15 锁聊计算：结案满 48h（无未决争议）或与对方互拉黑 → 只读存档
  const otherPartyId = isCustomer ? contract.provider_id : contract.customer_id;
  const blockedEither = !!otherPartyId && blockedIds.includes(String(otherPartyId));
  const chatLocked = isChatLocked({
    fundStatus: fund,
    settledAt: contract.settled_at ?? contract.updated_at ?? null,
    disputeStatus: contract.dispute_status ?? null,
    blockedEither,
  });
  // 批15 RideCheck 前端探询：已开工超时未完工且守护条无新报平安时弹复位横幅（与 cron 同一判定式）
  const rideDurationMinutes = (() => {
    const t = terms as unknown as Record<string, unknown>;
    const biz = (t.bizParams ?? {}) as Record<string, unknown>;
    const d1 = Number(t.durationMinutes);
    const d2 = Number(biz.durationMinutes);
    return Number.isFinite(d1) && d1 > 0 ? d1 : Number.isFinite(d2) && d2 > 0 ? d2 : null;
  })();
  const rideOverdue =
    fund === "HELD" &&
    (contract.service_stage ?? 0) >= 2 &&
    isRideOverdue({ stageEnteredAt: contract.stage_entered_at ?? null, durationMinutes: rideDurationMinutes });
  // 批17B 质保窗：只读合同快照（terms.warrantyDays + 结算落戳 warranty_expires_at），禁读当前模板
  const warrantyDays = (() => {
    const n = Number((terms as unknown as Record<string, unknown>)?.warrantyDays);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  })();
  const warrantyExpiresAt: string | null = (() => {
    if (contract.warranty_expires_at) return contract.warranty_expires_at;
    const settledIso = contract.settled_at ?? null;
    if (!settledIso || warrantyDays <= 0) return null;
    const ms = Date.parse(settledIso);
    return Number.isFinite(ms) ? new Date(ms + warrantyDays * 86_400_000).toISOString() : null;
  })();
  // （批18 ETA 拉取 effect 在顶部 etaInfo 状态旁，就地派生 fund/isCustomer 后拉取）
  const neg = contract.negotiation_status ?? "NONE";
  const diffs = contract.terms_diff ?? [];
  // 批15：本人是否已评只由回执状态判定（对方评价内容永不下发本页）
  const myReview = myReviewState !== "none" ? { rating: reviewInfo.myRating ?? 0 } : undefined;
  // 批19A 冷静期派生（挡箭牌卡文案 HH:mm；激活态见 loadAll 写入的 reviewCooldown 状态）
  const reviewCooldownActive = reviewCooldown;
  const reviewUnlockClock = reviewUnlockAt
    ? new Date(reviewUnlockAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
    : "";
  // 4B 全生命周期步骤条：接单定稿 → 全款平台暂存 → 服务交付 → 验收结算 → 互评（当前步 + 下一步指引）。
  const STEP_LABELS = ["接单定稿", "全款平台暂存", "服务交付", "验收结算", "互评"];
  // 8A 步骤由实际进度驱动（fund + 协商态 + 里程碑/需求状态），不再 HELD 一律第 3 步。
  const anyReleased = milestones.some((m) => m.status === "RELEASED");
  const allReleased = milestones.length > 0 && milestones.every((m) => m.status === "RELEASED");
  const stepCurrent =
    fund === "CANCELLED"
      ? -1
      : fund === "SETTLED"
        ? myReview
          ? 5
          : 4
        : fund === "COMPLETED" || fund === "SATISFACTION_HELD"
          ? 3
          : fund === "HELD"
            ? allReleased || anyReleased
              ? 3
              : 2
            : neg === "LOCKED"
              ? 1
              : 0;
  // 模块3 版本与来源标签 + 双方确认戳（DocuSign 式仪式感）
  const sourceMode = (terms as unknown as Record<string, unknown>)?.sourceMode as string | undefined;
  const versionLabel =
    fund === "CANCELLED"
      ? "已作废"
      : neg === "LOCKED"
        ? "已签署锁定"
        : neg === "PENDING_COUNTERPARTY_CONFIRM"
          ? sourceMode === "A2_QUOTE"
            ? "报价待确认版"
            : `v${(contract.negotiation_round ?? 1) + 1} 协商修订版`
          : "v1 初稿";
  const sourceLabel =
    sourceMode === "A2_QUOTE" ? "报价接单" : sourceMode === "B_SELECTED_QUOTE" ? "多人选标选定" : "快接直签";
  const fmtStamp = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : null;
  const nextHint =
    fund === "CANCELLED"
      ? "本协议已作废，需求已退回大厅。"
      : fund === "SETTLED"
        ? myReview
          ? "双方评价已完成，感谢使用。"
          : "下一步：给对方评个分，评价将展示在对方主页。"
        : fund === "COMPLETED" || fund === "SATISFACTION_HELD"
          ? "服务已完成，款项正在结算分账中。"
          : fund === "HELD"
            ? isProvider
              ? "下一步：按下方时间线推进（出发→到场→开工），每期备齐凭证后点「提交交付验收」。"
              : "下一步：服务方每交验一期，您就在该期卡片点「确认验收并放款」。"
            : neg === "PENDING_COUNTERPARTY_CONFIRM"
              ? contract.modified_by === userId
                ? "下一步：等待对方确认修改约定（对方会收到通知）。"
                : "下一步：查看上方红绿对比，接受修改、保持原约或拒绝退回大厅，三选一。"
              : neg === "LOCKED"
                ? isCustomer
                  ? "下一步：点击下方「全款付款到平台安全暂存」完成付款到平台暂存。"
                  : "下一步：等待下单人完成付款到平台暂存，付款后即可开始服务。"
                : isCustomer
                  ? "下一步：直接去付款到平台暂存，或先发起一次修改约定。"
                  : "接单要点已生成：请先核对下方约定；如需调整可发起一次修改约定，随后等待下单人确认并付款到平台暂存。";

  // 8A C2：无分期行的存量整单合同合成一行展示（交验→整单放款闭环，不再死路）。
  const displayMilestones: MilestoneRow[] =
    milestones.length > 0
      ? milestones
      : [
          {
            id: "__single__",
            title: terms.stages?.[0]?.title ?? "整单一次交付",
            amount: Number(terms.amountYuan ?? contract?.amount ?? 0),
            step_number: 1,
            status: demandStatus === "COMPLETED" ? "SUBMITTED" : "PENDING",
          },
        ];
  const fulfillRank =
    demandStatus === "COMPLETED" ? 4 : demandStatus === "STARTED" ? 3 : demandStatus === "ARRIVED" ? 2 : demandStatus === "DEPARTED" ? 1 : 0;

  // 22B 当前情境主卡：按 fund x 角色 x stepCurrent 呈现唯一最焦点下一步（纯展示计算，不改状态机）
  const primarySituation: { tab: "fulfill" | "protocol" | "chat" | "safety"; title: string; desc: string; cta: string } = (() => {
    if (fund === "PENDING_HELD" && neg === "PENDING_COUNTERPARTY_CONFIRM") {
      return contract.modified_by === userId
        ? { tab: "protocol" as const, title: "等待对方决定修改约定", desc: "修改已提交，对方处理前协议保持冻结。", cta: "查看修改进度" }
        : { tab: "protocol" as const, title: "有一项修改约定待您决定", desc: "先看红绿对比，再三选一处理；决定前请勿付款。", cta: "去处理决定" };
    }
    if (fund === "PENDING_HELD" && neg === "LOCKED" && isCustomer) {
      return { tab: "protocol" as const, title: "协议已锁定，去完成全款平台暂存", desc: "全款进入平台保障暂存后，服务方即可服务。", cta: "去完成付款到平台暂存" };
    }
    if (fund === "PENDING_HELD") {
      return isCustomer
        ? { tab: "protocol" as const, title: "先确认协议，再付款到平台暂存", desc: "核对契约四块与金额，确认无误后完成全款平台暂存。", cta: "去确认协议" }
        : { tab: "protocol" as const, title: "核对接单要点后确认", desc: "确认要点或发起一次修改约定，等下单人付款后服务。", cta: "去确认接单要点" };
    }
    if (fund === "HELD") {
      if (isProvider) return { tab: "fulfill" as const, title: demandStatus === "COMPLETED" ? "等待买家逐期验收放款" : "继续服务并完成交验", desc: nextHint, cta: "去服务与交验" };
      const hasSubmitted = displayMilestones.some((m) => m.status === "SUBMITTED");
      return { tab: "fulfill" as const, title: hasSubmitted ? "本期交付已提交，请验收放款" : "等待服务方服务，可查看进度", desc: nextHint, cta: hasSubmitted ? "去验收放款" : "查看服务进度" };
    }
    if (fund === "COMPLETED" || fund === "SATISFACTION_HELD") {
      return { tab: "safety" as const, title: "结算处理中", desc: "款项正在分账，明细生成后在此展示。", cta: "查看结算进度" };
    }
    if (fund === "SETTLED") {
      return { tab: "safety" as const, title: myReviewState === "none" ? "订单已结案，去写匿名评价" : "订单已结案，可查看质保与售后", desc: "评价匿名入池；质保窗内仍可申请返修。", cta: "去评价与售后" };
    }
    return { tab: "protocol" as const, title: "查看协议详情", desc: nextHint, cta: "查看协议" };
  })();

  // 22B 有效页签：用户 override 优先，否则按 fund 默认（派生无 effect，避开 Hooks 顺序与级联渲染）
  const activeTab: "fulfill" | "protocol" | "chat" | "safety" =
    tabOverride ??
    (fund === "HELD"
      ? "fulfill"
      : fund === "SETTLED" || fund === "COMPLETED" || fund === "SATISFACTION_HELD"
        ? "safety"
        : "protocol");
  const setActiveTab = (tab: "fulfill" | "protocol" | "chat" | "safety") => setTabOverride(tab);
  return { fund, otherPartyId, blockedEither, chatLocked, rideDurationMinutes, rideOverdue, warrantyDays, warrantyExpiresAt, neg, diffs, myReview, reviewCooldownActive, reviewUnlockClock, STEP_LABELS, anyReleased, allReleased, stepCurrent, sourceMode, versionLabel, sourceLabel, fmtStamp, nextHint, displayMilestones, fulfillRank, primarySituation, activeTab, setActiveTab };
}
