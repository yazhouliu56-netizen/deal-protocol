/**
 * Live 实时会话工具纯层（7A Layer-1）。
 * - NON_BLOCKING 异步工具的声明与参数围栏（patch_contract_draft / set_guided_widgets / suggest_camera_inspection）；
 * - 令牌签发上下文拼装（仅白名单概要进系统提示，客户端输入绝不整段透传）；
 * - Live 模型候选链与解析（GEMINI_LIVE_MODEL 可覆盖，缺省为本机实测可用链）。
 * Pure + unit-testable; no runtime imports.
 */
import {
  normalizeGuidedWidget,
  normalizeSuggestedStages,
  type GuidedWidgetKind,
  type SuggestedStage,
} from "../order/publish-draft.ts";
import { checkContentCompliance } from "../safe/content-compliance";
import { maskAddressToDistrict, scrubPiiForModel } from "../risk/pii-scrub";

/* ============ 模型候选链（2026-12 本机 FlClash 实测排序） ============ */

/** 实测可用序：gemini-4-live（工具往返最快）> gemini-3.8-live > 2.5 native-audio preview-12-2025。 */
export const LIVE_MODEL_CANDIDATES = [
  "gemini-4-live",
  "gemini-3.8-live",
  "gemini-2.5-flash-native-audio-preview-12-2025",
] as const;

export const DEFAULT_LIVE_MODEL: string = LIVE_MODEL_CANDIDATES[0];

/** 环境变量优先（安全收口：非空、无空白、≤80 字），否则默认链首位。 */
export function resolveLiveModelName(envValue?: string | null): string {
  const v = typeof envValue === "string" ? envValue.trim() : "";
  if (v && v.length <= 80 && !/\s/.test(v)) return v.replace(/^models\//, "");
  return DEFAULT_LIVE_MODEL;
}

/* ============ 系统提示（令牌约束锁定，客户端改不了） ============ */

export const LIVE_SYSTEM_INSTRUCTION = [
  "你是通用 OTO 平台的专业智能交易经纪人，用精炼亲切的自然中文口语与用户对话。",
  "职责：听懂用户想找人办的事（跑腿、看护、装修、按摩等万物需求），主动引导该行业最核心的防扯皮细节（时间地点、贵重禁忌、验收凭证等），并把收集到的类目、需求要点、预算、分期建议随时通过 patch_contract_draft 工具在后台更新前端协议草案。",
  "一旦看到画面或听到关键变动（时间/地点/预算/禁忌变化），立刻调用 patch_contract_draft 增量更新，不要等对话结束。",
  "需要用户快速二选一或点选时，用 set_guided_widgets 推送 1~3 个简短微件；需要看清现场细节时，用 suggest_camera_inspection 温和建议用户打开摄像头扫几秒（绝不要声称你能自行控制摄像头）。",
  "工具是后台异步的：调用工具后不要停顿等待，自然地继续说话或等待用户回答。",
  "不承诺价格、不编造政策；金额、退款与放款一律以平台规则与用户确认为准。",
].join("\n");

/* ============ NON_BLOCKING 工具声明 ============ */

export const LIVE_TOOL_NAMES = {
  patch: "patch_contract_draft",
  widgets: "set_guided_widgets",
  camera: "suggest_camera_inspection",
  negotiate: "patch_negotiation_draft",
} as const;

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const strList = (description: string) => ({ type: "array", items: { type: "string" }, description });

/** 与 @google/genai Tool 的 functionDeclarations 同构（behavior 强制 NON_BLOCKING）。 */
export const LIVE_TOOL_DECLARATIONS = [
  {
    functionDeclarations: [
      {
        name: LIVE_TOOL_NAMES.patch,
        description:
          "增量更新前端《智能协议草案》（后台异步，不打断对话）。只传本次对话中新确认或变化的字段，不要回显未变化内容。",
        behavior: "NON_BLOCKING",
        parametersJsonSchema: {
          type: "object",
          properties: {
            category: str("服务类目，如 同城跑腿 / 看护陪诊 / 装修维修 / 日常保洁"),
            scene: str("行业场景名，如 同城跑腿"),
            focusTags: strList("行业侧重点标签，最多 6 个"),
            time: str("期望时间，如 明天下午三点"),
            area: str("服务地点（兼容旧字段，等同脱敏商圈），如 国贸附近小区"),
            publicArea: str("脱敏公开商圈（大厅可见），如 国贸附近小区——不要填门牌号"),
            exactAddress: str("精确履约地址（门牌，仅成交后当事方可见），如 国贸A座1508室"),
            onlineOnly: { type: "boolean", description: "是否纯线上远程交付（不用上门）：用户说线上交付/远程时传 true，线下上门时传 false（仅变化时传）" },
            quoteMode: str("接单匹配模式：A1 快接 / A2 带报价 / B 多人报价比选。仅用户明确表达要比价/多人报价时传 B，要单人报价传 A2，普通快接传 A1"),
            durationMinutes: num("服务时长（分钟），如 做6小时传 360、半小时传 30。仅用户说出时长时传"),
            guidedPatch: {
              type: "array",
              description: "结构化槽位答案增量：只传本轮新确认的槽位，每项 {key: 槽位键, value: 答案}，如时长 duration=360分钟、物品 itemInfo=贵重物品",
              items: {
                type: "object",
                properties: {
                  key: str("槽位键，如 duration / itemInfo / weight"),
                  value: str("答案文本"),
                },
                required: ["key", "value"],
              },
            },
            budgetYuan: num("预算金额（元），用户明确说过才传"),
            deliveryNotes: str("交付要求，如 取送双址核销、完工对比照片"),
            specialNotes: str("禁忌或特别约定，如 腰部不适不要推拿"),
            needsComparisonPhoto: { type: "boolean", description: "完工是否需要现场对比照片" },
            suggestedStages: {
              type: "array",
              description: "建议分期验收节点 1~3 期，weightPct 合计必须 100",
              items: {
                type: "object",
                properties: {
                  title: str("阶段名"),
                  weightPct: num("占比百分数"),
                  acceptance: str("该期验收标准/所需凭证"),
                },
                required: ["title", "weightPct"],
              },
            },
          },
        },
      },
      {
        name: LIVE_TOOL_NAMES.widgets,
        description:
          "向前端推送 1~3 个引导微件提示（快捷芯片/开关/时段），问题要短、选项要具体。用户点选后会以回答形式继续对话。",
        behavior: "NON_BLOCKING",
        parametersJsonSchema: {
          type: "object",
          properties: {
            widgets: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  key: str("字段键，如 itemInfo"),
                  question: str("引导问题，如 是什么物品？贵重吗？"),
                  widget: str("微件类型：chips | toggle | number_step | stage_ratio | time_slot"),
                  options: strList("快捷选项，最多 6 个"),
                },
                required: ["question"],
              },
            },
          },
          required: ["widgets"],
        },
      },
      {
        name: LIVE_TOOL_NAMES.negotiate,
        description:
          "仅微调协商会话：把用户口述的修改意见增量填入微调表单（新金额/时间/分期/补充条款/理由），只传明确说出的字段。相对时间（如明天下午四点）放 timeText 不要硬转 startsAtISO。",
        behavior: "NON_BLOCKING",
        parametersJsonSchema: {
          type: "object",
          properties: {
            amountYuan: num("用户明确说的新协议金额（元）"),
            startsAtISO: str("用户说出确切日期时间时给 ISO 字符串，否则留空"),
            timeText: str("用户的时间原话，如 明天下午四点"),
            stages: {
              type: "array",
              description: "建议分期计划 1~3 期，weightPct 合计必须 100",
              items: {
                type: "object",
                properties: {
                  title: str("阶段名"),
                  weightPct: num("占比百分数"),
                  acceptance: str("验收标准"),
                },
                required: ["title", "weightPct"],
              },
            },
            notes: str("规范补充条款正文"),
            reason: str("简短修改理由"),
          },
        },
      },
      {
        name: LIVE_TOOL_NAMES.camera,
        description:
          "当你判断看一眼现场更准确时（如漏水管道、破损物、物品体积），通知前端亮起「打开摄像头扫几秒」的温和建议。绝不要声称能控制摄像头。",
        behavior: "NON_BLOCKING",
        parametersJsonSchema: {
          type: "object",
          properties: {
            reason: str("为什么值得看一眼现场，如 需要确认漏水接口位置"),
            target: str("希望看的对象，如 卫生间漏水管道接口"),
          },
          required: ["reason"],
        },
      },
    ],
  },
];

/* ============ 参数围栏（纯函数：非法一律回 null，绝不抛） ============ */

function cleanStr(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().replace(/```/g, "").slice(0, max) : "";
}

function cleanStrList(v: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const s = cleanStr(item, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export type LiveQuoteMode = "A1" | "A2" | "B";

export interface PatchContractDraftDelta {
  category?: string;
  scene?: string;
  focusTags?: string[];
  time?: string;
  area?: string;
  /** 脱敏公开商圈（新字段优先于 area；area 保留兼容旧声明）。 */
  publicArea?: string;
  exactAddress?: string;
  onlineOnly?: boolean;
  quoteMode?: LiveQuoteMode;
  durationMinutes?: number;
  guidedPatch?: Array<{ key: string; value: string }>;
  budgetYuan?: number;
  deliveryNotes?: string;
  specialNotes?: string;
  needsComparisonPhoto?: boolean;
  suggestedStages?: SuggestedStage[];
  /** 模块8 合规：被三级合规硬拦而剔除的字段名（调用方据此回错误响应告知模型，绝不写入草案）。 */
  complianceRejected?: string[];
}

const QUOTE_MODES = new Set(["A1", "A2", "B"]);

/** 合规硬拦判定（🔴明确违法）：命中返回 true，由围栏剔除该字段。 */
function isHardBlocked(text: string): boolean {
  return text.trim() !== "" && checkContentCompliance(text).tier === "hard";
}

export function sanitizePatchContractDraft(args: unknown): PatchContractDraftDelta | null {
  if (!args || typeof args !== "object") return null;
  const r = args as Record<string, unknown>;
  const out: PatchContractDraftDelta = {};
  const rejected: string[] = [];
  // 模块8 三级合规入口：文本字段逐个过 checkContentCompliance，🔴 命中直接剔除该字段并记名，
  // 绝不进入草案（合法部分照常通过）；🟠 偏好仅放行（定价侧既有逻辑保证不加价）。
  const takeStr = (field: keyof PatchContractDraftDelta, raw: unknown, max: number) => {
    const v = cleanStr(raw, max);
    if (!v) return;
    if (isHardBlocked(v)) {
      rejected.push(field);
      return;
    }
    (out as Record<string, unknown>)[field] = v;
  };
  takeStr("category", r.category, 40);
  takeStr("scene", r.scene, 40);
  const focusTags = cleanStrList(r.focusTags, 6, 24).filter((t) => !isHardBlocked(t));
  if (focusTags.length > 0) out.focusTags = focusTags;
  takeStr("time", r.time, 60);
  takeStr("area", r.area, 60);
  takeStr("publicArea", r.publicArea, 60);
  takeStr("exactAddress", r.exactAddress, 60);
  if (typeof r.onlineOnly === "boolean") out.onlineOnly = r.onlineOnly;
  const qm = cleanStr(r.quoteMode, 4).toUpperCase();
  if (QUOTE_MODES.has(qm)) out.quoteMode = qm as LiveQuoteMode;
  const dur = Number(r.durationMinutes);
  if (Number.isFinite(dur) && dur > 0 && dur <= 1440) out.durationMinutes = Math.round(dur);
  if (Array.isArray(r.guidedPatch)) {
    const entries: Array<{ key: string; value: string }> = [];
    for (const it of r.guidedPatch.slice(0, 6)) {
      if (!it || typeof it !== "object") continue;
      const key = cleanStr((it as Record<string, unknown>).key, 32);
      const value = cleanStr((it as Record<string, unknown>).value, 60);
      if (!key || !value) continue;
      if (isHardBlocked(value)) {
        rejected.push(`guidedPatch:${key}`);
        continue;
      }
      entries.push({ key, value });
    }
    if (entries.length > 0) out.guidedPatch = entries;
  }
  const budget = Number(r.budgetYuan);
  if (Number.isFinite(budget) && budget > 0 && budget <= 10_000_000) out.budgetYuan = Math.round(budget);
  takeStr("deliveryNotes", r.deliveryNotes, 300);
  takeStr("specialNotes", r.specialNotes, 300);
  if (typeof r.needsComparisonPhoto === "boolean") out.needsComparisonPhoto = r.needsComparisonPhoto;
  const stages = normalizeSuggestedStages(r.suggestedStages);
  if (stages) out.suggestedStages = stages;
  if (rejected.length > 0) out.complianceRejected = rejected;
  const meaningful = Object.keys(out).some((k) => k !== "complianceRejected");
  return meaningful ? out : rejected.length > 0 ? { complianceRejected: rejected } : null;
}

export interface GuidedWidgetPush {
  key: string;
  question: string;
  widget: GuidedWidgetKind;
  options: string[];
}

export function sanitizeSetGuidedWidgets(args: unknown): GuidedWidgetPush[] | null {
  if (!args || typeof args !== "object") return null;
  const raw = (args as Record<string, unknown>).widgets;
  if (!Array.isArray(raw)) return null;
  const out: GuidedWidgetPush[] = [];
  for (let i = 0; i < raw.length && out.length < 3; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") continue;
    const question = cleanStr(item.question, 80);
    if (!question) continue;
    const options = cleanStrList(item.options, 6, 20);
    const declared = normalizeGuidedWidget(item.widget ?? item.component);
    // toggle 需双选项语义；其余非法/缺省类型按选项推导（有选项 chips、无选项丢弃该项）。
    let widget: GuidedWidgetKind | undefined = declared;
    if (widget === "toggle" && options.length < 2) widget = undefined;
    if (!widget) widget = options.length > 0 ? "chips" : undefined;
    if (!widget) continue;
    out.push({
      key: cleanStr(item.key, 32) || `widget_${i}`,
      question,
      widget,
      options,
    });
  }
  return out.length > 0 ? out : null;
}

export interface CameraSuggest {
  reason: string;
  target?: string;
}

export function sanitizeSuggestCameraInspection(args: unknown): CameraSuggest | null {
  if (!args || typeof args !== "object") return null;
  const r = args as Record<string, unknown>;
  const reason = cleanStr(r.reason, 80);
  if (!reason) return null;
  const target = cleanStr(r.target, 40);
  return { reason, ...(target ? { target } : {}) };
}

/** 7B 微调口述增量（与 polish 结构化同构：只提取明确说出的，不编造）。 */
export interface NegotiatePatchDelta {
  amountYuan?: number;
  startsAtISO?: string;
  timeText?: string;
  stages?: SuggestedStage[];
  notes?: string;
  reason?: string;
}

export function sanitizeNegotiationDraft(args: unknown): NegotiatePatchDelta | null {
  if (!args || typeof args !== "object") return null;
  const r = args as Record<string, unknown>;
  const out: NegotiatePatchDelta = {};
  const amt = Number(r.amountYuan);
  if (Number.isFinite(amt) && amt > 0 && amt <= 10_000_000) out.amountYuan = Math.round(amt);
  const iso = cleanStr(r.startsAtISO, 40);
  if (iso && iso.includes("T") && !Number.isNaN(Date.parse(iso))) out.startsAtISO = iso;
  const timeText = cleanStr(r.timeText, 40);
  if (timeText) out.timeText = timeText;
  const stages = normalizeSuggestedStages(r.stages);
  if (stages) out.stages = stages;
  const notes = cleanStr(r.notes, 300);
  if (notes) out.notes = notes;
  const reason = cleanStr(r.reason, 120);
  if (reason) out.reason = reason;
  return Object.keys(out).length > 0 ? out : null;
}

export type LiveToolDelta =
  | { kind: "patch"; patch: PatchContractDraftDelta }
  | { kind: "widgets"; widgets: GuidedWidgetPush[] }
  | { kind: "camera"; suggestion: CameraSuggest }
  | { kind: "negotiate"; patch: NegotiatePatchDelta };

/** 工具名 + 参数 → 白名单增量；未知工具/非法参数回 null（调用方静默回错误响应）。 */
export function sanitizeLiveToolCall(name: unknown, args: unknown): LiveToolDelta | null {
  if (typeof name !== "string") return null;
  if (name === LIVE_TOOL_NAMES.patch) {
    const patch = sanitizePatchContractDraft(args);
    return patch ? { kind: "patch", patch } : null;
  }
  if (name === LIVE_TOOL_NAMES.widgets) {
    const widgets = sanitizeSetGuidedWidgets(args);
    return widgets ? { kind: "widgets", widgets } : null;
  }
  if (name === LIVE_TOOL_NAMES.camera) {
    const suggestion = sanitizeSuggestCameraInspection(args);
    return suggestion ? { kind: "camera", suggestion } : null;
  }
  if (name === LIVE_TOOL_NAMES.negotiate) {
    const patch = sanitizeNegotiationDraft(args);
    return patch ? { kind: "negotiate", patch } : null;
  }
  return null;
}

/** 工具响应（NON_BLOCKING 静默调度：后台改契约不触发模型插话）。 */
export function buildLiveToolResponse(
  id: string | undefined,
  name: string,
  result: { ok: true } | { ok: false; error: string },
): {
  id?: string;
  name: string;
  response: Record<string, unknown>;
  scheduling: "SILENT";
  willContinue: false;
} {
  return {
    ...(id ? { id } : {}),
    name,
    response: result.ok ? { output: { ok: true } } : { output: { ok: false, error: result.error.slice(0, 80) } },
    scheduling: "SILENT",
    willContinue: false,
  };
}

/* ============ 会话上下文拼装（重连/首连共用：只取白名单概要） ============ */

export interface LiveDraftSnapshotLike {
  category?: unknown;
  scene?: unknown;
  focusTags?: unknown;
  time?: unknown;
  area?: unknown;
  budgetYuan?: unknown;
  deliveryNotes?: unknown;
  specialNotes?: unknown;
  /** 模块8 完整续传字段（新字段全覆盖，防断线失忆） */
  onlineOnly?: unknown;
  quoteMode?: unknown;
  publicArea?: unknown;
  exactAddress?: unknown;
  durationMinutes?: unknown;
  guidedValues?: unknown;
  stages?: unknown;
  photoFacts?: unknown;
  manualLocked?: unknown;
}

/** 客户端草案概要 → 服务端可安全拼入 systemInstruction 的中文摘要（其余字段一律忽略）。 */
export function composeLiveSessionContext(input: {
  mode?: unknown;
  draftSnapshot?: unknown;
}): string {
  const lines: string[] = [];
  const mode =
    input.mode === "provider" || input.mode === "demander" || input.mode === "negotiate"
      ? input.mode
      : null;
  if (mode === "demander") lines.push("当前模式：需求方发单");
  if (mode === "provider") lines.push("当前模式：供给方读单与微调");
  if (mode === "negotiate") lines.push("当前模式：合同微调协商（把口述意见用 patch_negotiation_draft 填入微调表单）");
  const snap = (input.draftSnapshot && typeof input.draftSnapshot === "object"
    ? input.draftSnapshot
    : {}) as Record<string, unknown>;
  const scene = cleanStr(snap.scene, 40) || cleanStr(snap.category, 40);
  if (scene) lines.push(`已识别场景：${scrubPiiForModel(scene)}`);
  const tags = cleanStrList(snap.focusTags, 6, 24);
  if (tags.length > 0) lines.push(`行业侧重点：${tags.join("、")}`);
  const time = cleanStr(snap.time, 60);
  if (time) lines.push(`期望时间：${time}`);
  const area = cleanStr(snap.area, 60);
  if (area) lines.push(`服务地点：${maskAddressToDistrict(area)}`);
  const budget = Number(snap.budgetYuan);
  if (Number.isFinite(budget) && budget > 0) lines.push(`预算：${Math.round(budget)} 元`);
  const delivery = cleanStr(snap.deliveryNotes, 120);
  if (delivery) lines.push(`交付要求：${scrubPiiForModel(delivery)}`);
  const special = cleanStr(snap.specialNotes, 120);
  if (special) lines.push(`禁忌/特别约定：${scrubPiiForModel(special)}`);
  // 模块8：新字段与结构化状态进摘要（重连/首连同路，模型不再从头追问已确认项）
  if (snap.onlineOnly === true) lines.push("交付方式：纯线上远程交付（不用上门）");
  else if (snap.onlineOnly === false) lines.push("交付方式：线下上门");
  const qm = cleanStr(snap.quoteMode, 4).toUpperCase();
  if (qm === "A1") lines.push("接单模式：A1 快接");
  else if (qm === "A2") lines.push("接单模式：A2 单接带报价");
  else if (qm === "B") lines.push("接单模式：B 多人报价比选");
  const pubArea = cleanStr(snap.publicArea, 60);
  if (pubArea) lines.push(`公开商圈：${pubArea}`);
  const exact = cleanStr(snap.exactAddress, 60);
  const district = exact ? maskAddressToDistrict(exact) : "";
  if (district) lines.push(`服务区位：${district}`);
  const dur = Number(snap.durationMinutes);
  if (Number.isFinite(dur) && dur > 0) lines.push(`服务时长：${Math.round(dur)} 分钟`);
  const guidedParts: string[] = [];
  if (Array.isArray(snap.guidedValues)) {
    for (const it of snap.guidedValues.slice(0, 8) as Array<Record<string, unknown>>) {
      const k = cleanStr(it?.key, 32);
      const v = cleanStr(it?.value, 40);
      if (k && v) guidedParts.push(`${k}=${scrubPiiForModel(v)}`);
    }
  } else if (snap.guidedValues && typeof snap.guidedValues === "object") {
    for (const [k, v] of Object.entries(snap.guidedValues as Record<string, unknown>).slice(0, 8)) {
      const val = cleanStr(v, 40);
      if (val) guidedParts.push(`${k}=${scrubPiiForModel(val)}`);
    }
  }
  if (guidedParts.length > 0) lines.push(`已确认要素：${guidedParts.join("；")}`);
  if (Array.isArray(snap.stages) && snap.stages.length > 0) {
    const titles = (snap.stages as unknown[]).slice(0, 3).map((s) =>
      typeof s === "string" ? cleanStr(s, 30) : cleanStr((s as Record<string, unknown>)?.title, 30),
    ).filter(Boolean);
    if (titles.length > 0) lines.push(`分期方案：${titles.join(" → ")}`);
  }
  const facts = cleanStrList(snap.photoFacts, 3, 60).map((f) => scrubPiiForModel(f));
  if (facts.length > 0) lines.push(`现场识图事实：${facts.join("；")}`);
  const locked = cleanStrList(snap.manualLocked, 8, 32);
  if (locked.length > 0) lines.push(`以下字段用户已手改锁定、不要覆盖：${locked.join("、")}`);
  return lines.join("\n");
}

/** 重连时喂给新会话的上下文消息（纯函数；空摘要回 null 不发送）。 */
export function buildReconnectContextMessage(snapshot: LiveDraftSnapshotLike | undefined | null): string | null {
  if (!snapshot) return null;
  const summary = composeLiveSessionContext({ draftSnapshot: snapshot });
  if (!summary) return null;
  return `（会话已重连，以下为当前权威协议草案状态，请在此基础上继续，不要从头询问已确认的信息）\n${summary}`;
}
