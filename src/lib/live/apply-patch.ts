/**
 * Live patch_contract_draft → 对话舱草案状态合并（纯函数，7B）。
 * 把增量字段精准合并进 TalkDraft / 行业画像 / 分期，并重建实时预览（对比照要求同步进验收规则）；
 * 不改入参，返回全新状态供 React setState。
 */
import {
  buildLiveProtocolPreview,
  missingOf,
  nextQuestion,
  resolveIndustryGuide,
  type DomainProfile,
  type GuidedField,
  type InterpretResult,
  type LiveProtocolPreview,
  type SuggestedStage,
  type TalkDraft,
} from "@/base/order/publish-draft";
import type { PatchContractDraftDelta } from "@/base/live/tools";

export interface CabinLiveState {
  draft: TalkDraft;
  domainProfile: DomainProfile | null;
  guidedFields: GuidedField[];
  stages: SuggestedStage[];
  photoFacts: string[];
  liveProtocolPreview: LiveProtocolPreview | null;
}

function appendNote(prevNote: string, additions: Array<string | undefined>): string {
  const parts = [prevNote, ...additions.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean)];
  const deduped = parts.filter((p, i) => p && parts.indexOf(p) === i);
  return deduped.join("；").slice(0, 300);
}

export function applyLivePatchToCabinState(
  state: CabinLiveState,
  patch: PatchContractDraftDelta,
): CabinLiveState {
  const category = patch.category ?? patch.scene ?? state.draft.category;
  const draft: TalkDraft = {
    ...state.draft,
    category,
    time: patch.time ?? state.draft.time,
    area: patch.area ?? state.draft.area,
    budgetYuan: patch.budgetYuan ?? state.draft.budgetYuan,
    note: appendNote(state.draft.note, [patch.deliveryNotes, patch.specialNotes]),
  };
  const domainProfile: DomainProfile | null =
    patch.scene || patch.category || patch.focusTags
      ? {
          scene: patch.scene ?? patch.category ?? state.domainProfile?.scene ?? "通用服务",
          focusTags:
            patch.focusTags && patch.focusTags.length > 0
              ? patch.focusTags
              : (state.domainProfile?.focusTags ?? []),
        }
      : state.domainProfile;
  const stages = patch.suggestedStages ?? state.stages;

  const needsPhoto =
    patch.needsComparisonPhoto ?? stages.some((s) => s.acceptance.includes("对比照片"));
  const guide = resolveIndustryGuide(`${draft.category} ${draft.note} ${draft.area}`);
  let preview: LiveProtocolPreview = buildLiveProtocolPreview(draft, guide, stages);
  const extraResp = [patch.deliveryNotes, patch.specialNotes].filter((s): s is string => !!s);
  if (extraResp.length > 0) {
    preview = { ...preview, responsibilities: [...extraResp, ...preview.responsibilities].slice(0, 6) };
  }
  if (needsPhoto && !preview.acceptanceRules.some((r) => r.includes("对比照片"))) {
    preview = {
      ...preview,
      acceptanceRules: ["验收凭证：完工须提供现场对比照片（与发单时现场图对照）", ...preview.acceptanceRules].slice(0, 6),
    };
  }

  return { draft, domainProfile, guidedFields: state.guidedFields, stages, photoFacts: state.photoFacts, liveProtocolPreview: preview };
}

/** 由 Live 状态组装 InterpretResult 形态（与 interpret 返回同构，供预览卡既有渲染路径）。 */
export function toInterpretResult(s: CabinLiveState): InterpretResult {
  const missing = missingOf(s.draft);
  return {
    draft: s.draft,
    missing,
    question: nextQuestion(missing),
    photoFacts: s.photoFacts,
    source: "llm",
    domainProfile: s.domainProfile,
    guidedFields: s.guidedFields,
    suggestedStages: s.stages,
    liveProtocolPreview: s.liveProtocolPreview,
  };
}
