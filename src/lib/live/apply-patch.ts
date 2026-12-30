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
  /** 模块8 新字段（舱内独立状态，经 onPatch 回写 setter；缺省保持现值）。 */
  onlineOnly?: boolean;
  smartPromises?: string[];
  quoteMode?: string;
  exactAddress?: string;
  /** 被手改锁挡下而未覆盖的 AI 修改建议（UI 展示「已保留您的手改（点此采纳）」）。 */
  patchSuggestions?: Array<{ field: string; label: string; valueText: string }>;
}

function appendNote(prevNote: string, additions: Array<string | undefined>): string {
  const parts = [prevNote, ...additions.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean)];
  const deduped = parts.filter((p, i) => p && parts.indexOf(p) === i);
  return deduped.join("；").slice(0, 300);
}

const PATCH_FIELD_LABELS: Record<string, string> = {
  category: "服务类目",
  time: "期望时间",
  area: "公开商圈",
  publicArea: "公开商圈",
  budgetYuan: "预算",
  note: "交付备注",
  stages: "分期方案",
  onlineOnly: "交付方式",
  quoteMode: "接单模式",
  exactAddress: "精确地址",
  durationMinutes: "服务时长",
};

export function applyLivePatchToCabinState(
  state: CabinLiveState,
  patch: PatchContractDraftDelta,
  opts?: { dirty?: ReadonlySet<string> },
): CabinLiveState {
  const dirty = opts?.dirty ?? new Set<string>();
  const suggestions: Array<{ field: string; label: string; valueText: string }> = [];
  const suggest = (field: string, valueText: string) => {
    if (valueText) suggestions.push({ field, label: PATCH_FIELD_LABELS[field] ?? field, valueText });
  };
  const categoryLocked = dirty.has("category");
  const category = categoryLocked ? state.draft.category : (patch.category ?? patch.scene ?? state.draft.category);
  if (categoryLocked && (patch.category || patch.scene)) suggest("category", patch.category ?? patch.scene ?? "");
  const timeLocked = dirty.has("time");
  if (timeLocked && patch.time) suggest("time", patch.time);
  const areaLocked = dirty.has("area") || dirty.has("publicArea");
  const areaValue = patch.publicArea ?? patch.area;
  if (areaLocked && areaValue) suggest("publicArea", areaValue);
  const budgetLocked = dirty.has("budgetYuan");
  if (budgetLocked && patch.budgetYuan != null) suggest("budgetYuan", `¥${patch.budgetYuan}`);
  const noteLocked = dirty.has("note");
  if (noteLocked && (patch.deliveryNotes || patch.specialNotes)) {
    suggest("note", [patch.deliveryNotes, patch.specialNotes].filter(Boolean).join("；"));
  }
  const draft: TalkDraft = {
    ...state.draft,
    category,
    time: timeLocked ? state.draft.time : (patch.time ?? state.draft.time),
    area: areaLocked ? state.draft.area : (areaValue ?? state.draft.area),
    budgetYuan: budgetLocked ? state.draft.budgetYuan : (patch.budgetYuan ?? state.draft.budgetYuan),
    note: noteLocked ? state.draft.note : appendNote(state.draft.note, [patch.deliveryNotes, patch.specialNotes]),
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
  const stagesLocked = dirty.has("stages");
  if (stagesLocked && patch.suggestedStages) suggest("stages", patch.suggestedStages.map((s) => s.title).join(" → "));
  const stages = stagesLocked ? state.stages : (patch.suggestedStages ?? state.stages);

  // 模块8 结构化槽位：guidedPatch 与 durationMinutes 并入 guidedFields 并做语义槽位归一（同槽永远一条）
  let guidedFields = state.guidedFields;
  const upsertGuided = (key: string, value: string) => {
    const idx = guidedFields.findIndex((g) => g.key === key);
    if (idx >= 0) {
      guidedFields = guidedFields.map((g, i) => (i === idx ? { ...g, value } : g));
    } else {
      guidedFields = [...guidedFields, { key, question: key, options: [], required: false, value, widget: "text" }];
    }
  };
  if (patch.guidedPatch) {
    for (const gp of patch.guidedPatch) {
      if (dirty.has(`guided:${gp.key}`)) {
        suggest(`guided:${gp.key}`, gp.value);
        continue;
      }
      upsertGuided(gp.key, gp.value);
    }
  }
  if (patch.durationMinutes != null) {
    const durField = guidedFields.find((g) => semanticSlotOf(g) === "duration");
    const durKey = durField?.key ?? "duration";
    if (dirty.has(`guided:${durKey}`)) {
      suggest("durationMinutes", `${patch.durationMinutes} 分钟`);
    } else {
      // 同槽位只留目标行（防 dedupe 时后序旧时长反盖新值）
      guidedFields = guidedFields.filter((g) => semanticSlotOf(g) !== "duration" || g.key === durKey);
      upsertGuided(durKey, `${patch.durationMinutes}分钟`);
    }
  }
  guidedFields = dedupeGuidedFields(guidedFields);
  // 时长规范化后清理备注里的旧时长表述（与文字链同口径）
  {
    const durField = guidedFields.find((g) => semanticSlotOf(g) === "duration" && g.value);
    const mins = durField ? parseDurationMinutes(durField.value) : null;
    if (mins !== null) draft.note = scrubStaleDurationFromNote(draft.note, mins);
  }

  // 模块8 新字段落位（手改锁同样生效；onlineOnly/quoteMode/exactAddress 由舱状态承接）
  const onlineOnlyLocked = dirty.has("onlineOnly");
  if (onlineOnlyLocked && patch.onlineOnly != null) suggest("onlineOnly", patch.onlineOnly ? "纯线上远程交付" : "线下上门");
  const quoteModeLocked = dirty.has("quoteMode");
  if (quoteModeLocked && patch.quoteMode) suggest("quoteMode", patch.quoteMode);
  const exactLocked = dirty.has("exactAddress");
  if (exactLocked && patch.exactAddress) suggest("exactAddress", patch.exactAddress);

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

  return {
    draft,
    domainProfile,
    guidedFields,
    stages,
    photoFacts: state.photoFacts,
    liveProtocolPreview: preview,
    onlineOnly: onlineOnlyLocked ? state.onlineOnly : (patch.onlineOnly ?? state.onlineOnly),
    smartPromises: state.smartPromises,
    quoteMode: quoteModeLocked ? state.quoteMode : (patch.quoteMode ?? state.quoteMode),
    exactAddress: exactLocked ? state.exactAddress : (patch.exactAddress ?? state.exactAddress),
    patchSuggestions: suggestions.length > 0 ? suggestions : undefined,
  };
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
  const missing = missingOf(s.draft, { onlineOnly: s.onlineOnly, deliveryMode: s.onlineOnly ? "online" : undefined });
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
    smartPromises: s.smartPromises,
  };
}
