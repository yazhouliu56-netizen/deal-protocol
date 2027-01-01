"use client";

/**
 * 主线消息气泡下的结构化卡片分发（第 3 切片自 ChatStream 拆出以瘦身至 <=580 行）：
 * 记忆建议 / 候选审批 / 待托管合同 / 长期委托双卡 / 委托审批 / 已发布直达 / 旁支入口。
 * 仅渲染与回调转发，业务逻辑仍由 ConciergeChatStream 持有。
 */
import Link from "next/link";
import { MessageSquare } from "lucide-react";
import type { GuidedField, TalkDraft } from "@/base/order/publish-draft";
import type {
  CandidateQuoteLite,
  ConciergeMessage,
  GoalDueProposalPayload,
} from "@/lib/concierge/types";
import DemandApprovalCard from "./DemandApprovalCard";
import CandidateApprovalCard from "./CandidateApprovalCard";
import ContractReadyCard from "./ContractReadyCard";
import MemorySuggestionCard from "./MemorySuggestionCard";
import GoalProposalCard from "./GoalProposalCard";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

export interface MessageActionCardsProps {
  msg: ConciergeMessage;
  memorySaved: boolean;
  memoryFeedback?: string;
  onSaveMemory: () => void;
  candidateLockedContractId: string | null;
  candidateBusy: boolean;
  onLockCandidate: (quote: CandidateQuoteLite) => void;
  candidateFeedback?: string;
  goalLoggedIn: boolean;
  onRequireGoalLogin: () => void;
  onPublishGoalProposal: (payload: GoalDueProposalPayload) => void;
  demandBusy: boolean;
  demandDepositPending: boolean;
  demandFeedback?: string;
  householdPreferenceLines: string[];
  onGuidedChoice: (field: GuidedField, option: string) => void;
  onPreset: (text: string, draftPatch: Partial<TalkDraft>) => void;
  onAdjustDemand: () => void;
  onApproveDemand: () => void;
  onConfirmDeposit: () => void;
  onCancelDeposit: () => void;
  isPublished: boolean;
  publishedDemandId?: string | null;
  onOpenFeed: () => void;
  onSideChat: () => void;
}

export default function MessageActionCards(props: MessageActionCardsProps) {
  const { msg } = props;
  const demand = msg.action?.demand ?? null;
  const candidateApproval = msg.action?.candidateApproval ?? null;
  const contractReady = msg.action?.contractReady ?? null;
  const memory = msg.action?.memorySuggestion ?? null;
  const goalSaveSuggestion = msg.action?.goalSaveSuggestion ?? null;
  const goalDueProposal = msg.action?.goalDueProposal ?? null;

  return (
    <>
      {memory && (
        <MemorySuggestionCard suggestion={memory} saved={props.memorySaved} feedback={props.memoryFeedback} onSave={props.onSaveMemory} />
      )}

      {candidateApproval && (
        <div className="w-full max-w-[560px] space-y-1.5 sm:ml-11">
          <CandidateApprovalCard
            key={`${candidateApproval.demandId}:${candidateApproval.topQuoteId}:${candidateApproval.quoteCount}`}
            payload={candidateApproval}
            lockedContractId={props.candidateLockedContractId}
            busy={props.candidateBusy}
            onLock={props.onLockCandidate}
            onOpenSideChat={props.onSideChat}
          />
          {props.candidateFeedback && <p className="text-sm text-[var(--color-duo-wolf)]">{props.candidateFeedback}</p>}
        </div>
      )}

      {contractReady && <ContractReadyCard payload={contractReady} />}

      {goalSaveSuggestion && (
        <GoalProposalCard goalSaveSuggestion={goalSaveSuggestion} loggedIn={props.goalLoggedIn} onRequireLogin={props.onRequireGoalLogin} />
      )}

      {goalDueProposal && (
        <GoalProposalCard goalDueProposal={goalDueProposal} loggedIn={props.goalLoggedIn} onPublishNow={props.onPublishGoalProposal} />
      )}

      {demand && (
        <DemandApprovalCard
          demand={demand}
          householdPreferenceLines={props.householdPreferenceLines}
          busy={props.demandBusy}
          depositPending={props.demandDepositPending}
          feedback={props.demandFeedback}
          onGuidedChoice={props.onGuidedChoice}
          onPreset={props.onPreset}
          onAdjust={props.onAdjustDemand}
          onApprove={props.onApproveDemand}
          onConfirmDeposit={props.onConfirmDeposit}
          onCancelDeposit={props.onCancelDeposit}
        />
      )}

      {props.isPublished && (
        <div className="ml-0 flex flex-wrap gap-2 sm:ml-11" data-testid="concierge-published-links">
          <Link
            href={props.publishedDemandId ? `/workspace/orders?highlight=${encodeURIComponent(props.publishedDemandId)}` : "/workspace/orders"}
            data-testid="concierge-published-orders-link"
            className="inline-flex min-h-[44px] items-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
          >
            查看委托进度
          </Link>
          <button
            type="button"
            data-testid="concierge-published-feed-btn"
            onClick={props.onOpenFeed}
            className="inline-flex min-h-[44px] items-center rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]"
            style={{ transition: TRANSITION }}
          >
            看动态简报
          </button>
        </div>
      )}

      <button
        type="button"
        data-testid="concierge-side-chat-btn"
        onClick={props.onSideChat}
        className="ml-0 inline-flex min-h-[36px] items-center gap-1 rounded-full px-2 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)] sm:ml-11"
        style={{ transition: TRANSITION }}
      >
        <MessageSquare className="size-3.5" aria-hidden="true" />
        拆出旁支小窗深聊
      </button>
    </>
  );
}
