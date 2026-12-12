/**
 * Live patch_contract_draft → 对话舱草案状态合并（纯函数，7B）。
 * 把增量字段精准合并进 TalkDraft / 行业画像 / 分期，并重建实时预览（对比照要求同步进验收规则）；
 * 不改入参，返回全新状态供 React setState。
 */
import {
  buildLiveProtocolPreview,
  dedupeGuidedFields,
  missingOf,
  nextQuestion,
  parseDurationMinutes,
  resolveIndustryGuide,
  scrubStaleDurationFromNote,
  semanticSlotOf,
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

/**
 * 8A 手改优先合并：服务端新结果到达时，用户手改过的字段不被覆盖。
 * dirty 集合键：draft 主字段名（category/time/area/budgetYuan/note）、`guided:<key>`、`stages`。
 */
export function mergeManualProtectedResult(input: {
  localDraft: TalkDraft;
  localGuided: GuidedField[];
  localStages: SuggestedStage[];
  server: InterpretResult;
  dirty: ReadonlySet<string>;
}): InterpretResult {
  const { localDraft, localGuided, localStages, server, dirty } = input;
  const draft: TalkDraft = { ...server.draft };
  if (dirty.has("category")) draft.category = localDraft.category;
  if (dirty.has("time")) draft.time = localDraft.time;
  if (dirty.has("area")) draft.area = localDraft.area;
  if (dirty.has("budgetYuan")) draft.budgetYuan = localDraft.budgetYuan;
  if (dirty.has("note")) draft.note = localDraft.note;
  const localByKey = new Map(localGuided.map((g) => [g.key, g] as const));
  const mapped = (server.guidedFields ?? []).map((g) => {
    const local = localByKey.get(g.key);
    if (local?.value && (dirty.has(`guided:${g.key}`) || !g.value)) return { ...g, value: local.value };
    return g;
  });
  // 9 批前端兜底保留：服务端新列表缺席但本地已存在（已答或必填未答）的项按 key+文案追加回来（不蒸发），与服务端保留逻辑同口径。
  const retainedLocal = localGuided.filter(
    (g) => (g.value || g.required) && !mapped.some((x) => x.key === g.key || x.question === g.question),
  );
  // 11 批语义槽位归一：同槽位永远一条（新值更新旧值），duration 值规范单位并清理备注旧时长。
  const guidedFields = dedupeGuidedFields([...mapped, ...retainedLocal]);
  {
    const durField = guidedFields.find((g) => semanticSlotOf(g) === "duration" && g.value);
    const mins = durField ? parseDurationMinutes(durField.value) : null;
    if (mins !== null) draft.note = scrubStaleDurationFromNote(draft.note, mins);
  }
  const stages = dirty.has("stages") ? localStages : (server.suggestedStages ?? localStages);
  return { ...server, draft, guidedFields, suggestedStages: stages };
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
