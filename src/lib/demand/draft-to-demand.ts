/**
 * 对话草案 → 真实发单桥（5A）：把 interpret 多轮收集的 TalkDraft 映射到 POST /api/demands 请求体。
 * 脱离 TalkPublishSheet 的假波次（createPendingWave）路径，直通真实 DB + 匹配通知链。
 * 纯映射（draftToDemandBody）与模板衔接（ensureTemplateAmmoId）分离，后者依赖可注入便于测试。
 */
import type {
  DomainProfile,
  GuidedField,
  LiveProtocolPreview,
  SuggestedStage,
  TalkDraft,
} from "@/base/order/publish-draft";
import { maskPublicArea } from "@/lib/demand/public-area";

export type QuoteMode = "A1" | "A2" | "B";

export interface DraftDemandExtras {
  domainProfile?: DomainProfile | null;
  guidedFields?: GuidedField[];
  suggestedStages?: SuggestedStage[];
  /** 6 批：拍照识物事实（interpret 返回 photoFacts），落 bizParams.domainFocus 供履约初检对照。 */
  photoFacts?: string[];
  /** 11 批：草案卡可编辑预览（交付要求/违约条款）落 bizParams.protocolPreview 持久化并纳入落库合规扫描。 */
  liveProtocolPreview?: LiveProtocolPreview | null;
  /** 模块2 隐私分层：完整履约地址（只进履约链路，绝不下发大厅）。 */
  exactAddress?: string;
  /** 模块2 脱敏商圈（已算好则直用，否则由 draft.area 经 maskPublicArea 派生）。 */
  publicArea?: string;
  /** 模块2 纯线上远程交付（免地址与距离）。 */
  onlineOnly?: boolean;
  /** 批19A 恶劣天气出勤（暴雨/暴雪/台风/极寒高温）勾选：估价 +20% 补贴全额归服务方。 */
  severeWeather?: boolean;
  /** 批19B 材料模式（维修/安装类）：labor_only / all_inclusive / inspect_first。 */
  materialMode?: "labor_only" | "all_inclusive" | "inspect_first";
  /** 批19B 上门检测定损费预设（元，inspect_first 时进托管约定）。 */
  inspectionFeeYuan?: number;
  /** 模块2 接单模式：A1 快接直签 / A2 单接可带报价 / B 多人报价比选。 */
  quoteMode?: QuoteMode;
  /** 模块2 现场缩略图（非隐私类目、已压缩 dataURL；隐私类目调用方不得传入）。 */
  photoThumbs?: string[];
  /** 批12 A1 极速预授权直签（暂不扣款，接单瞬间自动托管生效）。 */
  preAuthorized?: boolean;
  /** 批12 周期重复服务（按次托管，随时可暂停/终止）。 */
  recurring?: { frequency: "weekly" | "biweekly" | "monthly"; totalCycles: number };
  /** 批12 定向邀约目标服务方 + 复约来源合同。 */
  targetProviderId?: string;
  rebookFromContractId?: string;
}

export interface DraftToDemandOptions {
  title?: string;
  description?: string;
  /** ISO 时间串（由 UI 时间选择器给出；对话自由文本时间不强行解析，避免误填）。 */
  startsAt?: string | null;
  ammoId?: string | null;
  /** 9 批防重幂等键（同用户同键重复提交服务端返回既有单，不重复写库）。 */
  clientRequestId?: string;
  /** 10 批：允许服务方报价协商（低预算时开启，大厅展示「支持师傅报价」）。 */
  allowProviderQuote?: boolean;
  extras?: DraftDemandExtras;
  latitude?: number;
  longitude?: number;
}

function validStages(stages: SuggestedStage[] | undefined): SuggestedStage[] | null {
  if (!stages || stages.length === 0) return null;
  const sum = stages.reduce((s, x) => s + x.weightPct, 0);
  if (sum !== 100) return null;
  return stages.map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance }));
}

/** 纯映射：TalkDraft + 可选增项 → /api/demands 请求体（字段与 DemanderView 现行提交保持同构）。 */
export function draftToDemandBody(
  draft: TalkDraft,
  opts: DraftToDemandOptions = {},
): Record<string, unknown> {
  const notes: string[] = [];
  if (draft.note.trim()) notes.push(draft.note.trim());

  const guidedValues: Record<string, string> = {};
  for (const g of opts.extras?.guidedFields ?? []) {
    if (g.key && g.value) guidedValues[g.key] = g.value;
  }

  const domainFocus: Record<string, unknown> = {};
  if (opts.extras?.domainProfile) {
    domainFocus.scene = opts.extras.domainProfile.scene;
    domainFocus.focusTags = [...opts.extras.domainProfile.focusTags];
  }
  if (Object.keys(guidedValues).length > 0) domainFocus.guided = guidedValues;
  const photoFacts = (opts.extras?.photoFacts ?? [])
    .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
    .map((f) => f.trim().slice(0, 60))
    .slice(0, 3);
  if (photoFacts.length > 0) domainFocus.photoFacts = photoFacts;

  const bizParams: Record<string, unknown> = {};
  // 模块2 隐私分层：area 永远存脱敏商圈；完整门牌只进 exactAddress（履约链路读，大厅永不下发）。
  const exactAddress = opts.extras?.exactAddress?.trim() || draft.area.trim();
  const publicArea =
    opts.extras?.publicArea?.trim() ||
    (opts.extras?.onlineOnly ? "纯线上远程交付" : maskPublicArea(exactAddress));
  if (publicArea) bizParams.area = publicArea;
  if (opts.extras?.publicArea?.trim()) bizParams.publicArea = opts.extras.publicArea.trim();
  if (exactAddress && !opts.extras?.onlineOnly) bizParams.exactAddress = exactAddress;
  if (opts.extras?.onlineOnly) bizParams.onlineOnly = true;
  if (opts.extras?.severeWeather) bizParams.severeWeather = true;
  if (opts.extras?.materialMode) bizParams.materialMode = opts.extras.materialMode;
  if (opts.extras?.materialMode && typeof opts.extras.inspectionFeeYuan === "number" && opts.extras.inspectionFeeYuan > 0) {
    bizParams.inspectionFeeYuan = opts.extras.inspectionFeeYuan;
  }
  if (opts.extras?.quoteMode) bizParams.quoteMode = opts.extras.quoteMode;
  if (opts.extras?.preAuthorized) bizParams.preAuthorized = true;
  if (opts.extras?.recurring) bizParams.recurring = opts.extras.recurring;
  if (opts.extras?.targetProviderId) bizParams.targetProviderId = opts.extras.targetProviderId;
  if (opts.extras?.rebookFromContractId) bizParams.rebookFromContractId = opts.extras.rebookFromContractId;
  const photoThumbs = (opts.extras?.photoThumbs ?? []).filter(
    (u) => typeof u === "string" && (u.startsWith("data:image/") || u.startsWith("http")),
  );
  if (photoThumbs.length > 0) bizParams.photoThumbs = photoThumbs.slice(0, 2);
  if (notes.length > 0) bizParams.notes = notes;
  if (Object.keys(domainFocus).length > 0) bizParams.domainFocus = domainFocus;
  if (opts.allowProviderQuote) bizParams.allowProviderQuote = true;
  const preview = opts.extras?.liveProtocolPreview;
  if (preview && (preview.responsibilities.length > 0 || preview.breachNotes.length > 0)) {
    bizParams.protocolPreview = {
      title: preview.title,
      responsibilities: preview.responsibilities.filter(Boolean).slice(0, 6),
      acceptanceRules: preview.acceptanceRules.filter(Boolean).slice(0, 6),
      breachNotes: preview.breachNotes.filter(Boolean).slice(0, 6),
    };
  }

  const stages = validStages(opts.extras?.suggestedStages);

  return {
    title: opts.title?.trim() || draft.category.trim() || "本地服务需求",
    description: opts.description?.trim() || draft.note.trim() || draft.category.trim() || "本地服务需求",
    category: draft.category.trim() || "综合服务",
    ...(draft.budgetYuan > 0 ? { budget: draft.budgetYuan } : {}),
    ...(opts.ammoId ? { ammoId: opts.ammoId } : {}),
    ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
    ...(opts.startsAt ? { startsAt: opts.startsAt } : {}),
    ...(Object.keys(bizParams).length > 0 ? { bizParams } : {}),
    ...(stages ? { stages } : {}),
    ...(opts.latitude != null ? { latitude: opts.latitude } : {}),
    ...(opts.longitude != null ? { longitude: opts.longitude } : {}),
    ...(opts.extras?.preAuthorized ? { preAuthorized: true } : {}),
    ...(opts.extras?.recurring ? { recurring: opts.extras.recurring } : {}),
    ...(opts.extras?.targetProviderId ? { targetProviderId: opts.extras.targetProviderId } : {}),
    ...(opts.extras?.rebookFromContractId ? { rebookFromContractId: opts.extras.rebookFromContractId } : {}),
  };
}

export interface TemplateResolverDeps {
  /** 按类目查库内既有模板（命中则免生成）。 */
  findByCategory?: (category: string) => Promise<string | null>;
  /** 一句话生成并落库新模板（默认走现行 /api/growth/ammo）。 */
  generate?: (sentence: string) => Promise<string | null>;
}

async function defaultGenerateTemplate(sentence: string): Promise<string | null> {
  const res = await fetch("/api/growth/ammo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sentence }),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; ammoId?: string };
  return res.ok && j.ok && j.ammoId ? j.ammoId : null;
}

/**
 * 模板衔接：库内有 → 直接用；无 → 一句话生成落库（sentence-to-ammo，绝不回硬编码死类目）。
 * 失败返回 null（发单本身不阻断，走通用类目）。
 */
export async function ensureTemplateAmmoId(
  category: string,
  sentence: string,
  deps: TemplateResolverDeps = {},
): Promise<string | null> {
  if (deps.findByCategory) {
    const found = await deps.findByCategory(category).catch(() => null);
    if (found) return found;
  }
  const generate = deps.generate ?? defaultGenerateTemplate;
  return generate(sentence).catch(() => null);
}

function demandSentence(draft: TalkDraft): string {
  return [
    draft.category.trim(),
    draft.budgetYuan > 0 ? `预算${draft.budgetYuan}元` : "",
    draft.time.trim(),
    draft.area.trim(),
    draft.note.trim(),
  ]
    .filter(Boolean)
    .join("，");
}

/** 全桥：草案 →（必要时生成模板）→ 可直接提交的 /api/demands 请求体。 */
export async function buildDemandBodyFromDraft(
  draft: TalkDraft,
  opts: DraftToDemandOptions = {},
  deps: TemplateResolverDeps = {},
): Promise<Record<string, unknown>> {
  let ammoId = opts.ammoId ?? null;
  if (!ammoId && draft.category.trim()) {
    ammoId = await ensureTemplateAmmoId(draft.category, demandSentence(draft), deps);
  }
  return draftToDemandBody(draft, { ...opts, ammoId });
}
