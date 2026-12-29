"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  emptyDraft,
  guidedStepOf,
  missingOf,
  parseDurationMinutes,
  semanticSlotOf,
  type DraftField,
  type InterpretResult,
  type SuggestedStage,
  type TalkDraft,
} from "@/base/order/publish-draft";
import { suggestPrice, classifyBudget, type PriceSuggestion } from "@/base/pricing/suggest-price";
import { cityTierFromText } from "@/lib/pricing/city-tier";
import {
  checkContentCompliance,
  checkTextsCompliance,
  COMPLIANCE_MESSAGE,
  SOFT_COMPLIANCE_MESSAGE,
  isPrivacySensitiveText,
} from "@/base/safe/content-compliance";
import { buildDemandBodyFromDraft, type QuoteMode } from "@/lib/demand/draft-to-demand";
// 批13 脑记忆插电：实现已抽至 useCabinHabitMemory（纯函数三键 + 本地画像 + 云端同步）
import { useCabinHabitMemory } from "./useCabinHabitMemory";
import { maskPublicArea } from "@/lib/demand/public-area";
import { downscaleImageDataUrl, downscalePhotoToDataUrl } from "@/lib/photo";
import { Camera, CloudRain, Hand, HeartPulse, Hammer, Map as MapIcon, MapPin, Monitor, Phone, Settings, Truck, Users, Wrench, type LucideIcon } from "lucide-react";
import { WebGeoSrc } from "@/adapters/geo/geoAdapter";
import dynamic from "next/dynamic";

const MapViewLazy = dynamic(() => import("@/components/shared/MapView"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center rounded-2xl bg-[var(--color-duo-polar)] text-xs text-[var(--color-duo-wolf)]">地图加载中…（也可直接输入商圈）</div>,
});
const LiveVoiceBridge = dynamic(() => import("@/components/cabin/LiveVoiceBridge"), { ssr: false });
import { readVoiceBroadcastPref } from "@/lib/voice-pref";
import { stopSpeaking } from "@/lib/speak";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { applyLivePatchToCabinState, mergeManualProtectedResult, toInterpretResult } from "@/lib/live/apply-patch";
import type { GuidedField } from "@/base/order/publish-draft";
import { sanitizeLiveToolCall, type PatchContractDraftDelta } from "@/base/live/tools";

/** 模块8 文字模式三态等待文案（轮换呈现，避免单一脉冲的漫长感）。 */
const BUSY_STAGES = ["① 理解需求要素…", "② 梳理行业侧重点…", "③ 同步更新协议与参考价…"];
import { assembleInterpret } from "@/base/ai/publish-interpret";
import ProtocolPreviewCard from "./ProtocolPreviewCard";
import CabinRetentionControls from "./CabinRetentionControls";
import { ComplianceAppealBanner, PatchSuggestionBanner } from "./CabinBanners";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import GuidedWidget from "./GuidedWidget";
import PressToTalkVoiceBar from "@/components/cabin/PressToTalkVoiceBar"; import type { LiveVoiceBridgeHandlers } from "@/components/cabin/LiveVoiceBridge"; import { usePlatformFeatures } from "./usePlatformFeatures";

export interface CabinPublishResult {
  ok: boolean;
  message?: string;
  code?: string;
  demandId?: string;
}

export interface AiDemandCabinProps {
  /** 批17A：服务端注入的模板起价表（类目/别名 → 起价元；前端零写死价，缺省不显锚）。 */
  capsuleStartPrices?: Record<string, number>;
  /** 真实发单执行方（DemanderView 负责 POST /api/demands + 结果回收）。 */
  onPublish: (body: Record<string, unknown>) => Promise<CabinPublishResult>;
  /** 库内既有模板直查（命中免生成）。 */
  knownAmmoIdFor?: (category: string) => string | null | undefined;
  /** 7B：登录态（未登录点实时通话走登录引导）。缺省视为已登录（兼容既有挂载）。 */
  isAuthed?: boolean;
  onRequestLogin?: () => void;
  /** 批20：家庭名义/直签摘要（DemanderView 发单面板状态，透传预览卡）。 */
  batch20Summary?: string;
  /** 22A：家庭/直签发单面板插槽（由 DemanderView 持有状态，开聊后收进草案卡高级约定抽屉）。 */
  advancedSlot?: ReactNode;
  /** 22A：开聊状态回调（欢迎态 → 双栏切换时通知父级收起直签快捷面板）。 */
  onStartedChange?: (started: boolean) => void;
}

interface ChatMsg {
  role: "user" | "assistant";
  text: string;
}

const EXAMPLES: Array<{
  icon: LucideIcon;
  label: string;
  sentence: string;
  /** 模块1 游客零成本冷启动：胶囊首轮本地预设草案（0 LLM Token）。 */
  preset: { category: string; time: string; area: string; budgetYuan: number; note: string };
}> = [
  {
    icon: Truck, label: "同城急件跑腿", sentence: "明天下午帮我跑腿取一份文件送到国贸，文件比较贵重，预算40元",
    preset: { category: "跑腿代办", time: "明天下午", area: "国贸", budgetYuan: 40, note: "明天下午帮我跑腿取一份文件送到国贸，文件比较贵重，预算40元" },
  },
  {
    icon: HeartPulse, label: "医院陪护看护", sentence: "明天下午陪我妈去协和复查，需要护工陪同，腿脚不便，预算300元",
    preset: { category: "陪护看护", time: "明天下午", area: "协和医院", budgetYuan: 300, note: "明天下午陪我妈去协和复查，需要护工陪同，腿脚不便，预算300元" },
  },
  {
    icon: Wrench, label: "卫生间/厨房装修", sentence: "家里厨房水电改造加刷墙，十平米左右，需要包工包料，预算5000元",
    preset: { category: "装修施工", time: "", area: "", budgetYuan: 5000, note: "家里厨房水电改造加刷墙，十平米左右，需要包工包料，预算5000元" },
  },
  {
    icon: Hand, label: "90分钟上门按摩", sentence: "上门按摩做全身推拿90分钟，女性技师优先，预算150元",
    preset: { category: "上门按摩", time: "", area: "", budgetYuan: 150, note: "上门按摩做全身推拿90分钟，女性技师优先，预算150元" },
  },
];

const FIELD_LABELS: Record<DraftField, string> = {
  category: "服务类目",
  time: "期望时间",
  area: "服务地点",
  budget: "预算",
};

const WELCOME = "今天需要找人帮什么忙？直接打字或按住说话，AI 帮你梳理事前保障并拟定专属协议。";

// 批13：压缩实现统一收编 lib/photo（1024px 原图档，quality 0.82 保持原画质口径）
async function downscalePhoto(file: File): Promise<string | null> {
  return downscalePhotoToDataUrl(file, { maxSide: 1024, quality: 0.82 });
}

/** 模块2 现场缩略图：480px 压缩 dataURL（仅非隐私类目发单时随单落库供大厅预览）。 */
async function makeThumbFromDataUrl(dataUrl: string): Promise<string | null> {
  return downscaleImageDataUrl(dataUrl, { maxSide: 480, quality: 0.72 });
}

/**
 * AI 语音对话需求舱（5B）：一句话进 → 多轮引导 → 协议草案实时生长 → 一键真实发单。
 * 语音双通道：原生 Web Speech 实时出字（hook 内优先）/ 录音转写兜底；播报受右上角开关控制。
 */
export default function AiDemandCabin({ capsuleStartPrices, onPublish, knownAmmoIdFor, isAuthed = true, onRequestLogin, batch20Summary, advancedSlot, onStartedChange }: AiDemandCabinProps) {
  const voice = useVoiceConversation(); const features = usePlatformFeatures();
  const [messages, setMessages] = useState<ChatMsg[]>([{ role: "assistant", text: WELCOME }]);
  const [input, setInput] = useState("");
  const [draft, setDraft] = useState<TalkDraft>(() => emptyDraft());
  const [result, setResult] = useState<InterpretResult | null>(null);
  const [stages, setStages] = useState<SuggestedStage[]>([]);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishMsg, setPublishMsg] = useState<CabinPublishResult | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [photoFacts, setPhotoFacts] = useState<string[]>([]);
  // 模块2 地址双保险 + 接单模式（进会话暂存，登录/切页不丢）
  const [quoteMode, setQuoteMode] = useState<QuoteMode>("A1");
  const [onlineOnly, setOnlineOnly] = useState(false);
  // 批19A 恶劣天气勾选（发单人手动标识；估价 +20% 全额归出勤服务方）
  const [severeWeather, setSevereWeather] = useState(false);
  // 批19B 材料三模式（维修/安装类草案卡可见；检测费仅 inspect_first 预设进平台暂存约定）
  const [materialMode, setMaterialMode] = useState<"labor_only" | "all_inclusive" | "inspect_first">("all_inclusive");
  const [inspectionFeeDraft, setInspectionFeeDraft] = useState("50");
  // 批19C 多席位拓扑（默认 1:1 不变；仅已接线的 1 对多/0 佣金搭子局可展开选择）
  const [topologyMode, setTopologyMode] = useState<"one_to_one" | "one_to_many" | "buddy_meetup">("one_to_one");
  const [topologyOpen, setTopologyOpen] = useState(false);
  // 22A：草案卡高级约定抽屉（默认收起；识别到对应意图/已定制非默认项时自动亮出）
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [providerSlotsDraft, setProviderSlotsDraft] = useState("2");
  const isRepairishDraft = /维修|安装|装修|装机|家电|空调|洗衣机|冰箱|热水器|水电|电脑/.test(draft.category);
  // 批12：A1 极速直签（干完确认再扣款） + 周期重复服务 + 复约定向（发单时随单落库）
  const [preAuthorized, setPreAuthorized] = useState(false);
  const [preauthConfirmOpen, setPreauthConfirmOpen] = useState(false);
  const preauthConfirmedRef = useRef(false);
  const [recurringOn, setRecurringOn] = useState(false);
  const [recurringFreq, setRecurringFreq] = useState<"weekly" | "biweekly" | "monthly">("weekly");
  const [recurringCycles, setRecurringCycles] = useState(4);
  const [exactAddress, setExactAddress] = useState("");
  const [geoPoint, setGeoPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [addressBook, setAddressBook] = useState<Array<{ id: string; label: string; public_area: string; exact_address: string; latitude: number | null; longitude: number | null }>>([]);
  const [addrLabel, setAddrLabel] = useState("");
  const [addrMsg, setAddrMsg] = useState("");
  const [mapOpen, setMapOpen] = useState(false);
  /** 批17A 胶囊起价查价：精确类目优先，其次预设类目包含别名键（如「跑腿代办」命中「跑腿」）。 */
  const capsulePriceFor = (category: string): number | null => {
    if (!capsuleStartPrices) return null;
    if (capsuleStartPrices[category] != null) return capsuleStartPrices[category];
    const hit = Object.entries(capsuleStartPrices).find(([k]) => k && category.includes(k));
    return hit ? hit[1] : null;
  };
  const [rebookTarget, setRebookTarget] = useState<{ providerId: string; name: string; contractId: string } | null>(null);
  const rebookAppliedRef = useRef(false);

  // 批12 一键复约：?rebook=<contractId> 时按上次合同预填类目/地点/参考价/交付要求并定向邀约
  useEffect(() => {
    if (!isAuthed || rebookAppliedRef.current) return;
    const search = new URLSearchParams(window.location.search);
    const param = search.get("rebook");
    const targetParam = search.get("rebookTarget");
    if (!param && !targetParam) return;
    rebookAppliedRef.current = true;
    if (!param && targetParam) {
      void (async () => {
        try {
          const tpRes = await fetch(`/api/users/${targetParam}/trust-profile`).then((r) => r.json()).catch(() => null) as { trustProfile?: { displayName?: string } } | null;
          const disp = tpRes?.trustProfile?.displayName ?? "上次的服务方";
          setRebookTarget({ providerId: targetParam, name: disp, contractId: "" });
          setMessages((prev) => [...prev, { role: "assistant", text: `正在定向预约 ${disp}，保护期内优先推送给 TA；也可以在下方补充类目与参考价后发布。` }]);
        } catch { /* 定向失败保持普通发单 */ }
      })();
      return;
    }
    void (async () => {
      try {
        const sb = getBrowserSupabase();
        if (!sb) return;
        const { data: ctr } = await sb.from("contracts").select("id, provider_id, customer_id, amount, terms").eq("id", param).maybeSingle();
        const c = ctr as { id: string; provider_id?: string | null; amount?: number | null; terms?: string | null } | null;
        if (!c?.provider_id) return;
        let terms: Record<string, unknown> = {};
        try { terms = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {}; } catch { terms = {}; }
        const biz = ((terms.bizParams ?? {}) as Record<string, unknown>) ?? {};
        const category = typeof terms.category === "string" && terms.category ? terms.category : "";
        setDraft((prev) => ({
          ...prev,
          category: category || prev.category,
          budgetYuan: Number(c.amount ?? prev.budgetYuan) || prev.budgetYuan,
          area: typeof biz.area === "string" && biz.area ? biz.area : prev.area,
          note: Array.isArray(biz.notes) ? (biz.notes as string[]).join("；") : prev.note,
        }));
        if (Array.isArray(terms.stages) && (terms.stages as unknown[]).length > 0) setStages(terms.stages as SuggestedStage[]);
        if (biz.onlineOnly === true) setOnlineOnly(true);
        if (typeof biz.exactAddress === "string" && biz.exactAddress) setExactAddress(biz.exactAddress);
        const tpRes = await fetch(`/api/users/${c.provider_id}/trust-profile`).then((r) => r.json()).catch(() => null) as { trustProfile?: { displayName?: string } } | null;
        const disp = tpRes?.trustProfile?.displayName ?? "上次的服务方";
        setRebookTarget({ providerId: c.provider_id, name: disp, contractId: c.id });
        setMessages((prev) => [...prev, { role: "assistant", text: `已按上次合作单预填完成（类目/地点/参考价/交付要求沿用上次协议）。正在定向预约 ${disp}，保护期内优先推送给 TA。` }]);
      } catch {
        /* 预填失败保持空白草案，不阻断正常发单 */
      }
    })();
  }, [isAuthed]);

  // 批17A SEO 导流预填：?preset=&category=&city=&rec= 纯本地参数装配草案（不查库，游客/登录同），价格为模板推荐参考档位
  const presetAppliedRef = useRef(false);
  useEffect(() => {
    if (presetAppliedRef.current) return;
    const search = new URLSearchParams(window.location.search);
    const preset = search.get("preset");
    const category = search.get("category");
    if (!preset || !category) return;
    presetAppliedRef.current = true;
    const city = search.get("city") ?? "";
    const rec = Number(search.get("rec") ?? 0);
    queueMicrotask(() => {
      setDraft((prev) => ({
        ...prev,
        category,
        area: city || prev.area,
        budgetYuan: Number.isFinite(rec) && rec > 0 ? rec : prev.budgetYuan,
      }));
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant" as const,
          text: `已按「${category}」参考方案预填${city ? `（${city}）` : ""}，价格为推荐参考档位——在右侧草案补齐细节即可确认发布。`,
        },
      ]);
    });
  }, []);
  const [previewVersion, setPreviewVersion] = useState(0);
  // 7B Live 实时通话状态（微件推送/相机建议/错误行）
  const [liveWidgets, setLiveWidgets] = useState<GuidedField[]>([]);
  const [cameraSuggest, setCameraSuggest] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveLastLine, setLiveLastLine] = useState<string | null>(null);
  const outputBufferRef = useRef("");
  // 8A 手改保护：用户在卡上改过的字段键集合，服务端新结果不得覆盖。
  const manualDirtyRef = useRef<Set<string>>(new Set());
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  }, [input]);
  const liveWidgetsRef = useRef<GuidedField[]>([]);
  useEffect(() => {
    liveWidgetsRef.current = liveWidgets;
  }, [liveWidgets]);
  const [needsPhotoState, setNeedsPhotoState] = useState(false);
  // 9 批：分期开关（null=跟随服务端推荐），发布同步锁与幂等键，发布成功状态卡。
  const [stagedState, setStagedState] = useState<boolean | null>(null);
  const [showPublishedCard, setShowPublishedCard] = useState(false);
  // 模块8：发布直达（刚发布单 id + 发布时的接单模式，成功后卡片按钮据此定位/标明待报价）
  const [publishedDemandId, setPublishedDemandId] = useState<string | null>(null);
  const [publishedQuoteMode, setPublishedQuoteMode] = useState<QuoteMode>("A1");
  // 模块8：Live 手改建议条（字段 + 建议值），采纳走正常手改通道
  const [patchSuggestion, setPatchSuggestion] = useState<{ field: string; label: string; valueText: string } | null>(null);
  // 模块8：文字模式三态等待反馈
  const [busyStage, setBusyStage] = useState(0);
  // 模块10 合规申诉：被拦截文本暂存，点【申诉复核】直达合规台审计队列
  const [appealText, setAppealText] = useState<string | null>(null);
  // 22A：首次发送/通话结束即记开聊（合规拦截等仅助手气泡的路径也要展开对话区可见反馈）
  const [hasInteracted, setHasInteracted] = useState(false);
  const publishingRef = useRef(false);
  const publishReqIdRef = useRef<string | null>(null);
  const prevStagesRef = useRef<SuggestedStage[]>([]);
  // 11 批：职责基线（指南/LLM 样板条目，用 state 存以触发计价重算）——只有用户新增/改写的交付要求进附加计价。
  const [respBaseline, setRespBaseline] = useState<string[] | null>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);

  // 8A 会话暂存：切换视角/刷新不清空未发布对话与草案（mounted 后恢复，水合安全）。
  const restoredRef = useRef(false);
  useEffect(() => {
    // 回调内应用恢复状态（不在 effect 体内同步 setState）。
    queueMicrotask(() => {
      try {
        const raw = window.sessionStorage.getItem("oto:cabin:v1");
        if (raw) {
          const saved = JSON.parse(raw) as {
            messages?: ChatMsg[];
            draft?: TalkDraft;
            result?: InterpretResult | null;
            stages?: SuggestedStage[];
            liveWidgets?: GuidedField[];
            photoFacts?: string[];
            needsPhotoState?: boolean;
            manualDirty?: string[];
            stagedState?: boolean;
            quoteMode?: string;
            onlineOnly?: boolean;
            exactAddress?: string;
            geoPoint?: { lat: number; lng: number } | null;
          };
          if (Array.isArray(saved.messages) && saved.messages.length > 0) setMessages(saved.messages.slice(-12));
          if (saved.draft) setDraft(saved.draft);
          if (saved.result) setResult(saved.result);
          if (Array.isArray(saved.stages)) setStages(saved.stages);
          if (Array.isArray(saved.liveWidgets)) setLiveWidgets(saved.liveWidgets);
          if (Array.isArray(saved.photoFacts)) setPhotoFacts(saved.photoFacts);
          if (typeof saved.needsPhotoState === "boolean") setNeedsPhotoState(saved.needsPhotoState);
          if (Array.isArray(saved.manualDirty)) {
            manualDirtyRef.current = new Set(saved.manualDirty.filter((x): x is string => typeof x === "string"));
          }
          if (typeof saved.stagedState === "boolean") setStagedState(saved.stagedState);
          if (saved.quoteMode === "A2" || saved.quoteMode === "B") setQuoteMode(saved.quoteMode);
          if (typeof saved.onlineOnly === "boolean") setOnlineOnly(saved.onlineOnly);
          if (typeof saved.exactAddress === "string") setExactAddress(saved.exactAddress);
          if (saved.geoPoint && typeof saved.geoPoint.lat === "number" && typeof saved.geoPoint.lng === "number") setGeoPoint(saved.geoPoint);
        }
      } catch {
        /* 暂存不可用则从零开始 */
      }
      restoredRef.current = true;
    });
  }, []);
  useEffect(() => {
    if (!restoredRef.current) return;
    try {
      window.sessionStorage.setItem(
        "oto:cabin:v1",
        JSON.stringify({
          messages: messages.slice(-12),
          draft,
          result,
          stages,
          liveWidgets,
          photoFacts,
          needsPhotoState,
          manualDirty: [...manualDirtyRef.current],
          stagedState,
          quoteMode,
          onlineOnly,
          exactAddress,
          geoPoint,
        }),
      );
    } catch {
      /* 配额超限静默降级不持久化 */
    }
  }, [messages, draft, result, stages, liveWidgets, photoFacts, needsPhotoState, stagedState, quoteMode, onlineOnly, exactAddress, geoPoint]);
  const draftRef = useRef(draft);
  const resultRef = useRef(result);
  const stagesRef = useRef<SuggestedStage[]>([]);
  const photoFactsRef = useRef<string[]>([]);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);
  useEffect(() => {
    stagesRef.current = stages;
  }, [stages]);
  useEffect(() => {
    photoFactsRef.current = photoFacts;
  }, [photoFacts]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const appendMsg = useCallback((role: ChatMsg["role"], text: string) => {
    setMessages((prev) => [...prev.slice(-11), { role, text }]);
  }, []);

  // 批13 跨会话习惯记忆已抽至 useCabinHabitMemory（本地画像先行 + 云端双向合并 + 手改学习）
  const { learnFromEdit } = useCabinHabitMemory({ isAuthed, draftRef, setDraft, appendMsg });

  // 模块8 文字模式三态等待：busy 期间每 2.6s 前进一步（重置点在 send() 事件路径）
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setBusyStage((s) => Math.min(BUSY_STAGES.length - 1, s + 1)), 2600);
    return () => clearInterval(t);
  }, [busy]);

  // 模块8 Live patch 手改保护：dirty 字段绝不覆盖，改为建议条；新字段（线上/模式/精确地址）落位舱状态
  const handleLivePatch = useCallback(
    (patch: PatchContractDraftDelta) => {
      const next = applyLivePatchToCabinState(
        {
          draft: draftRef.current,
          domainProfile: resultRef.current?.domainProfile ?? null,
          guidedFields: resultRef.current?.guidedFields ?? [],
          stages: stagesRef.current,
          photoFacts: photoFactsRef.current,
          liveProtocolPreview: resultRef.current?.liveProtocolPreview ?? null,
          onlineOnly,
          quoteMode,
          exactAddress,
        },
        patch,
        { dirty: manualDirtyRef.current },
      );
      setDraft(next.draft);
      setStages(next.stages);
      setResult(toInterpretResult(next));
      if (next.onlineOnly != null) setOnlineOnly(next.onlineOnly);
      if (next.quoteMode === "A1" || next.quoteMode === "A2" || next.quoteMode === "B") setQuoteMode(next.quoteMode);
      if (next.exactAddress != null) setExactAddress(next.exactAddress);
      if (next.patchSuggestions && next.patchSuggestions.length > 0) {
        setPatchSuggestion(next.patchSuggestions[0]);
      }
      setPreviewVersion((v) => v + 1);
    },
    [onlineOnly, quoteMode, exactAddress],
  );
  const handleLivePatchRef = useRef(handleLivePatch);
  useEffect(() => {
    handleLivePatchRef.current = handleLivePatch;
  }, [handleLivePatch]);

  // 模块8 摄像头定格留存：最多 2 张，自动帧与手动帧同走舱内 photos 通道（可删除、随发布进 photoThumbs）
  const frozenCountRef = useRef(0);
  const handleFreezeFrame = useCallback(
    (dataUrl: string, auto: boolean) => {
      if (!dataUrl.startsWith("data:image/")) return;
      if (frozenCountRef.current >= 2) return;
      frozenCountRef.current += 1;
      setPhotos((prev) => (prev.includes(dataUrl) ? prev : [...prev, dataUrl]));
      appendMsg(
        "assistant",
        auto
          ? "已为您保存 1 张现场照随单展示给师傅，不用可删除照片后重新发布。"
          : "定格成功，这张现场照会随单展示给接单师傅看。",
      );
    },
    [appendMsg],
  );
  const handleFreezeRef = useRef(handleFreezeFrame);
  useEffect(() => {
    handleFreezeRef.current = handleFreezeFrame;
  }, [handleFreezeFrame]);

  // 模块8 E2E 测试桥：生产构建默认不暴露；仅 E2E context 注入 window.__otoE2E__ 时放行（供 Playwright 确定性触发 Live patch/定格回调）
  useEffect(() => {
    const isE2e = (window as unknown as { __otoE2E__?: boolean }).__otoE2E__ === true;
    if (process.env.NODE_ENV === "production" && !isE2e) return;
    const w = window as unknown as { __otoCabinLive?: unknown };
    w.__otoCabinLive = {
      // 与真实链路同口径：先过 sanitizeLiveToolCall 围栏（含合规剔除）再找不到合并
      patch: (raw: unknown) => {
        const delta = sanitizeLiveToolCall("patch_contract_draft", raw);
        if (delta?.kind === "patch") handleLivePatchRef.current(delta.patch);
      },
      freeze: (url: string) => handleFreezeRef.current(url, false),
    };
  }, []);

  // 7B Gemini Live（第6刀抽离：handlers 仍由舱内持有，SDK 会话与 Dock 移入 LiveVoiceBridge 懒桥）。
  const [liveBridgeOn, setLiveBridgeOn] = useState(false);
  const liveHandlers = useMemo<LiveVoiceBridgeHandlers>(() => ({
    mode: "demander",
    getDraftSnapshot: () => {
      // 模块8 完整续传快照：新字段 + 已答引导 + 分期 + photoFacts + 手改锁全量（断线不失忆）
      const guidedNow = resultRef.current?.guidedFields ?? [];
      const durField = guidedNow.find((g) => semanticSlotOf(g) === "duration" && g.value);
      return {
        category: draftRef.current.category,
        scene: resultRef.current?.domainProfile?.scene,
        focusTags: resultRef.current?.domainProfile?.focusTags,
        time: draftRef.current.time,
        area: draftRef.current.area,
        budgetYuan: draftRef.current.budgetYuan,
        deliveryNotes: draftRef.current.note || undefined,
        onlineOnly,
        quoteMode,
        publicArea: maskPublicArea(exactAddress || draftRef.current.area),
        exactAddress: exactAddress || undefined,
        durationMinutes: durField ? parseDurationMinutes(durField.value) ?? undefined : undefined,
        guidedValues: guidedNow.filter((g) => g.value).map((g) => ({ key: g.key, value: g.value })),
        stages: stagesRef.current.map((s) => s.title),
        photoFacts: photoFactsRef.current,
        manualLocked: [...manualDirtyRef.current],
      };
    },
    onPatch: handleLivePatch,
    onWidgets: (widgets) => {
      const mapped: GuidedField[] = widgets.map((w) => ({
        key: w.key,
        question: w.question,
        widget: w.widget,
        options: w.options,
        required: false,
        value: "",
      }));
      // 模块8 槽位归一：同语义槽位只留最新微件（key 不同但同槽位也不并排）
      setLiveWidgets((prev) =>
        [...prev.filter((p) => !mapped.some((m) => m.key === p.key || semanticSlotOf(m) === semanticSlotOf(p))), ...mapped].slice(-3),
      );
    },
    onCameraSuggest: (s) => setCameraSuggest(s.reason),
    onInputTranscript: (text, final) => {
      if (final) {
        appendMsg("user", text);
        // 模块8：终稿同样遵循非空保护——用户手打的半句绝不被语音终稿冲掉
        if (inputRef.current.trim() === "") setInput("");
        else setLiveLastLine(`听到你说：${text}`);
      } else if (inputRef.current.trim() === "") {
        // 8A：用户正在手打半句时，实时转写绝不覆盖输入框，改走通话行展示。
        setInput(text);
      } else {
        setLiveLastLine(`听到你说：${text}`);
      }
    },
    onOutputTranscript: (text) => {
      // 模块8 累积平滑缓冲：Dock 实时行显示累积全文（不再单 chunk 跳闪），整轮结束才落气泡清零
      outputBufferRef.current += text;
      setLiveLastLine(outputBufferRef.current);
    },
    onTurnComplete: () => {
      const t = outputBufferRef.current.trim();
      if (t) appendMsg("assistant", t);
      outputBufferRef.current = "";
    },
    onError: (m) => { setLiveError(m); if (/麦克风|语音/.test(m)) chatInputRef.current?.focus(); }, onSessionLimitReached: () => appendMsg("assistant", "本次实时通话满 10 分钟已自动挂断，草案已保留，直接在下方文字框继续告诉我即可。"),
    onIdleTimeout: () => {
      appendMsg("assistant", "实时通话已自动挂断（长时间无语音往来），右侧草案已保留，继续打字告诉我即可。");
    },
  }), [handleLivePatch, onlineOnly, quoteMode, exactAddress, appendMsg]);

  const startLiveCall = useCallback(() => {
    if (!isAuthed) {
      onRequestLogin?.();
      return;
    }
    // 防双重语音：进 Live 前先静默旧版浏览器 TTS 与原生播报。
    stopSpeaking();
    voice.stopSpeaking();
    setLiveError(null);
    setCameraSuggest(null);
    setLiveBridgeOn(true);
  }, [isAuthed, onRequestLogin, voice]);

  // 8C 一键新建：清空对话/草案/手改锁/暂存，开启全新需求（通话中先挂断）。
  const resetCabin = useCallback(() => {
    setLiveBridgeOn(false);
    manualDirtyRef.current.clear();
    outputBufferRef.current = "";
    setMessages([{ role: "assistant", text: WELCOME }]);
    setDraft(emptyDraft());
    setResult(null);
    setStages([]);
    setLiveWidgets([]);
    setPhotos([]);
    setPhotoFacts([]);
    setNeedsPhotoState(false);
    setStagedState(null);
    setShowPublishedCard(false);
    publishReqIdRef.current = null;
    prevStagesRef.current = [];
    setRespBaseline(null);
    setCameraSuggest(null);
    setLiveError(null);
    setLiveLastLine(null);
    setPublishMsg(null);
    setInput("");
    setPreviewVersion(0);
    setHasInteracted(false);
    try {
      window.sessionStorage.removeItem("oto:cabin:v1");
    } catch {
      /* ignore */
    }
  }, []);

  const hangupLive = useCallback(() => {
    setHasInteracted(true);
    setCameraSuggest(null);
    appendMsg("assistant", "通话结束，右侧草案已保留完整——可以继续打字补充，也可以直接确认发布匹配。");
  }, [appendMsg]);

  /** 模块1 游客胶囊冷启动：本地纯装配预设草案，0 LLM Token；草案照常经 sessionStorage 保留待登录续接。 */
  const sendGuestPreset = useCallback(
    (ex: (typeof EXAMPLES)[number]) => {
      if (busyRef.current) return;
      appendMsg("user", ex.sentence);
      const prev = draftRef.current;
      const isSwitch = !!prev.category;
      const assembled = assembleInterpret(
        prev,
        ex.preset,
        [],
        null,
        [...(resultRef.current?.guidedFields ?? []), ...liveWidgetsRef.current],
        null,
        isSwitch ? { previousCategory: prev.category, newCategoryLabel: ex.preset.category, rawText: ex.sentence } : null,
      );
      if (isSwitch) {
        manualDirtyRef.current.clear();
        setRespBaseline(null);
        setLiveWidgets([]);
        setNeedsPhotoState(false);
        setCameraSuggest(null);
      }
      setDraft(assembled.draft);
      setResult(assembled as unknown as InterpretResult);
      if (assembled.suggestedStages && assembled.suggestedStages.length > 0) setStages(assembled.suggestedStages);
      setPreviewVersion((v) => v + 1);
      const q =
        assembled.question ??
        `已按「${ex.label}」示例为你整理好草案（游客本地示例，不消耗 AI）。登录后草案会保留，可继续完善并发布。`;
      appendMsg(
        "assistant",
        isSwitch ? `好的，已为您切换为「${assembled.draft.category || ex.preset.category}」。${q}` : q,
      );
    },
    [appendMsg],
  );

  const send = useCallback(
    async (rawText: string, withPhotos?: string[], opts?: { forceSwitch?: boolean }) => {
      const text = rawText.trim();
      const pics = withPhotos ?? photos;
      if ((!text && pics.length === 0) || busyRef.current) return;
      setHasInteracted(true);
      // 12 批三级合规：违法红线前端先拦不发请求；场景偏好放行并给温和中立提醒（不扣涉黄帽子）。
      const compNow = text ? checkContentCompliance(text, { category: draftRef.current.category }) : null;
      if (compNow?.tier === "hard") {
        appendMsg("assistant", COMPLIANCE_MESSAGE);
        setAppealText(text);
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setBusyStage(0);
      setPublishMsg(null);
      voice.stopSpeaking();
      appendMsg("user", text || "（发送了一张图片）");
      if (compNow?.tier === "soft") appendMsg("assistant", SOFT_COMPLIANCE_MESSAGE);
      setInput("");
      try {
        const res = await fetch("/api/publish/interpret", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text,
            history: messages.slice(-6).map((m) => `${m.role === "user" ? "我" : "AI"}：${m.text}`),
            // 用 ref 取乐观最新草案（chips 点选的同 tick 回写已同步进 ref，避免发旧快照）。
            draft: draftRef.current,
            photos: pics,
            // 8A 单一数据源：已确认引导值随请求上行，服务端按 key 保留不覆盖。
            guidedFields: [...(resultRef.current?.guidedFields ?? []), ...liveWidgetsRef.current],
            // 8C：场景胶囊点击且已有草案时强制切换品类（服务端整单重置）。
            ...(opts?.forceSwitch ? { intentAction: "switch_demand" } : {}),
          }),
        });
        const j = (await res.json().catch(() => null)) as InterpretResult | null;
        if (!res.ok || !j?.draft) {
          // 11 批：服务端合规拦截（COMPLIANCE_BLOCKED）原样提示，不当作网络抖动吞掉。
          const code = (j as unknown as { code?: string } | null)?.code;
          appendMsg(
            "assistant",
            code === "COMPLIANCE_BLOCKED" ? COMPLIANCE_MESSAGE : "刚才连接有点不稳，我没听清——请再说一遍或直接打字补充。",
          );
          if (code === "COMPLIANCE_BLOCKED") setAppealText(text);
          return;
        }
        // 8A 手改优先：用户改过的字段不被本轮服务端结果覆盖。
        // 8C switch_demand 例外：服务端已整单重置，手改保护必须让位并清空旧锁。
        const isSwitchResp = j.intentAction === "switch_demand";
        const merged = isSwitchResp
          ? j
          : mergeManualProtectedResult({
              localDraft: draftRef.current,
              localGuided: [...(resultRef.current?.guidedFields ?? []), ...liveWidgetsRef.current],
              localStages: stagesRef.current,
              server: j,
              dirty: manualDirtyRef.current,
            });
        if (isSwitchResp) {
          manualDirtyRef.current.clear();
          setRespBaseline(null);
          setLiveWidgets([]);
          setNeedsPhotoState(false);
          setCameraSuggest(null);
        }
        setDraft(merged.draft);
        setResult(merged);
        const facts = (j.photoFacts ?? []).filter(Boolean);
        if (facts.length > 0) setPhotoFacts(facts);
        if (merged.suggestedStages && merged.suggestedStages.length > 0) setStages(merged.suggestedStages);
        setPreviewVersion((v) => v + 1);
        if (pics.length > 0) setPhotos([]);
        if (pics.length > 0 && facts.length > 0) {
          appendMsg(
            "assistant",
            `已看清现场：${facts.join("；")}。完工时须提供现场对比照片，这条已写进验收条款。`,
          );
        }
        const preview = merged.liveProtocolPreview;
        const assistantText = isSwitchResp
          ? `好的，已为您从「${j.previousCategory ?? "上一单"}」切换为「${merged.draft.category || "新需求"}」。${merged.question ? `\n${merged.question}` : ""}`
          : (merged.question ??
            (merged.missing.length > 0
              ? `还差一点信息：${merged.missing.map((f) => FIELD_LABELS[f]).join("、")}，右侧草案已同步更新。`
              : `草案已成型${preview ? `：《${preview.title}》` : ""}，你看右侧确认后即可发布匹配。`));
        // 8A 防复读：与上一条 AI 气泡完全相同则不再追加、不再朗读。
        const lastAssistant = [...messagesRef.current].reverse().find((m) => m.role === "assistant");
        if (lastAssistant?.text !== assistantText) {
          appendMsg("assistant", assistantText);
          if (readVoiceBroadcastPref()) {
            void voice.speakText(assistantText);
          }
        }
        // 模块1 游客配额耗尽：服务端已降级本地规则应答，温柔引导登录续接（草案不丢）。
        if ((j as unknown as { guestQuotaExceeded?: boolean }).guestQuotaExceeded) {
          appendMsg(
            "assistant",
            "游客免费 AI 体验次数已用完（每天 3 次）。登录后草案会完整保留，可继续完善并正式发布。",
          );
        }
      } catch {
        appendMsg("assistant", "网络好像断了一下，请再试一次。");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [appendMsg, draft, messages, photos, voice],
  );

  // 8A 引导乐观确认：点选/作答立即本地确认并回写草案 note，再走 interpret（服务端按 key 保留）。
  const answerGuided = useCallback(
    (field: GuidedField, text: string) => {
      const value = text.includes("：") ? text.slice(text.indexOf("：") + 1) : text;
      // 12 批三级合规：违法作答直接拦截（不乐观确认）；场景偏好放行并温和提醒。
      {
        const c = checkContentCompliance(value, { category: draftRef.current.category });
        if (c.tier === "hard") {
          appendMsg("assistant", COMPLIANCE_MESSAGE);
          setAppealText(value);
          return;
        }
        if (c.tier === "soft") appendMsg("assistant", SOFT_COMPLIANCE_MESSAGE);
      }
      manualDirtyRef.current.add(`guided:${field.key}`);
      manualDirtyRef.current.add("note");
      // 8A 同步双写 ref：setState 未提交前 send() 立即发请求时，refs 必须已是乐观最新值，
      // 否则本轮响应合并会把刚确认的值当旧值覆盖（鬼打墙的第二条暗道）。
      if (resultRef.current) {
        resultRef.current = {
          ...resultRef.current,
          guidedFields: (resultRef.current.guidedFields ?? []).map((g) =>
            g.key === field.key ? { ...g, value } : g,
          ),
        };
      }
      draftRef.current = {
        ...draftRef.current,
        note: [draftRef.current.note, text].filter(Boolean).join("；").slice(0, 300),
      };
      setResult((prev) =>
        prev
          ? { ...prev, guidedFields: (prev.guidedFields ?? []).map((g) => (g.key === field.key ? { ...g, value } : g)) }
          : prev,
      );
      setLiveWidgets((prev) => prev.map((g) => (g.key === field.key ? { ...g, value } : g)));
      setDraft((prev) => ({ ...prev, note: [prev.note, text].filter(Boolean).join("；").slice(0, 300) }));
      void send(text);
    },
    [appendMsg, send],
  );

  const voiceAnswerGuided = useCallback(
    (field: GuidedField) => {
      voice.stopSpeaking();
      void voice.startListening({
        onText: (t) => answerGuided(field, `关于「${field.question}」：${t}`),
        onError: (m) => appendMsg("assistant", m),
      });
    },
    [answerGuided, appendMsg, voice],
  );

  // 第 4 刀按住说话：按下停播起听，松开发出/上滑取消由 PressToTalkVoiceBar 驱动。
  const onPressStart = useCallback(() => {
    if (busyRef.current) return;
    voice.stopSpeaking();
    void voice.startListening({
      onText: (t) => { void send(t); },
      onInterim: (t) => setInput(t),
      onError: (m) => appendMsg("assistant", m),
    });
  }, [appendMsg, send, voice]);
  const onPressEnd = useCallback((commit: boolean) => { if (commit) voice.stopListening(); else voice.cancelListening(); }, [voice]);
  const onMicToggle = useCallback(() => { if (busyRef.current) return; if (voice.listening) { voice.stopListening(); return; } onPressStart(); }, [onPressStart, voice]);

  const onPickPhotos = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const picked: string[] = [];
    for (const f of Array.from(files).slice(0, 3)) {
      if (!f.type.startsWith("image/")) continue;
      const url = await downscalePhoto(f);
      if (url) picked.push(url);
    }
    if (picked.length > 0) setPhotos((prev) => [...prev, ...picked].slice(0, 3));
  }, []);

  // 解读引导 + Live 推送微件合并展示/发单（微件点选值同步进草案）。
  const displayGuided = useMemo(
    () => [...(result?.guidedFields ?? []), ...liveWidgets],
    [result, liveWidgets],
  );

  // 10 批秩序重构：已确认收拢标签栏 + 未答按步序聚焦前 2 道。
  const confirmedGuided = useMemo(() => displayGuided.filter((g) => g.value), [displayGuided]);
  const focusGuided = useMemo(
    () =>
      displayGuided
        .map((g, i) => ({ g, i }))
        .filter((x) => !x.g.value)
        .sort((a, b) => guidedStepOf(a.g) - guidedStepOf(b.g) || a.i - b.i)
        .slice(0, 2)
        .map((x) => x.g),
    [displayGuided],
  );
  // 11 批：其余待选收拢条（聚焦之外的未答项，如技师性别偏好）永远找得回，不凭空失踪。
  const remainingGuided = useMemo(() => {
    const focusKeys = new Set(focusGuided.map((g) => g.key));
    return displayGuided.filter((g) => !g.value && !focusKeys.has(g.key));
  }, [displayGuided, focusGuided]);
  const [remainingOpen, setRemainingOpen] = useState(false);
  const [editingConfirmedKey, setEditingConfirmedKey] = useState<string | null>(null);
  const [editConfirmedText, setEditConfirmedText] = useState("");
  const [focusSignal, setFocusSignal] = useState<{ fieldLabel: string; n: number } | null>(null);
  const [allowProviderQuote, setAllowProviderQuote] = useState(false);

  // 11 批：合法附加交付要求（草案卡新增/改写的 responsibilities）实时进定价；指南样板条目不计价；防抖调服务端重估协同。
  useEffect(() => {
    const r = result?.liveProtocolPreview?.responsibilities;
    // 微任务回调内 setState（与卡片定位信号同口径，避同步级联渲染）。
    if (r) queueMicrotask(() => setRespBaseline((prev) => prev ?? [...r]));
  }, [result]);
  const pricingExtras = useMemo(() => {
    const all = (result?.liveProtocolPreview?.responsibilities ?? []).filter(Boolean);
    const base = respBaseline ?? [];
    return all.filter((x) => !base.includes(x));
  }, [result, respBaseline]);
  const pricingCtx = useMemo(() => {
    // 模块9 时空锚点（本地近似采集，服务端另有模板/校准注入）：时段文本判夜间/周末，品类词判价值类型
    const timeText = `${draft.time} ${draft.note}`;
    return {
      category: draft.category,
      guidedValues: Object.fromEntries(displayGuided.filter((g) => g.value).map((g) => [g.key, g.value])),
      note: draft.note,
      extras: pricingExtras,
      isNight: /凌晨|深夜|半夜|夜里两点|夜里11|夜里12|晚上11点后|22[:：]|23[:：]|0[0-6]点|两点多/.test(timeText),
      isWeekendOrHoliday: /周末|节假日|五一|国庆|春节|元旦|中秋|清明|端午/.test(timeText),
      // 批19A：恶劣天气勾选或文本中的暴雨/暴雪/台风/极寒高温自动标识进估价
      weatherSeverity: severeWeather || /暴雨|暴雪|台风|极寒|极热|高温预警|寒潮/.test(timeText) ? "severe" : undefined,
      // 模块10：城市能级从地点文本反查（定位商圈/常用地址/地图选点地名）；无城市语境不臆测
      cityTier: cityTierFromText(`${draft.area} ${exactAddress}`),
      valueType: /按摩|推拿|理疗|陪伴|组局/.test(draft.category)
        ? "experiential"
        : /看护|陪诊|照护/.test(draft.category)
          ? "hybrid"
          : "functional",
    };
  }, [draft.category, draft.note, draft.time, draft.area, exactAddress, displayGuided, pricingExtras, severeWeather]);
  const localPriceSuggestion = useMemo(() => suggestPrice(pricingCtx), [pricingCtx]);
  const [serverPrice, setServerPrice] = useState<{ key: string; suggestion: PriceSuggestion } | null>(null);
  const pricingCtxKey = JSON.stringify(pricingCtx);
  useEffect(() => {
    if (!pricingCtx.category) return;
    // 违法上下文不发估价请求（本地纯引擎已排除违规/偏好条目计价，且避免无谓 400 噪声）。
    if (
      checkTextsCompliance(
        [pricingCtx.note, ...Object.values(pricingCtx.guidedValues), ...(pricingCtx.extras ?? [])],
        { category: pricingCtx.category },
      ).tier === "hard"
    ) {
      return;
    }
    const t = setTimeout(() => {
      void fetch("/api/pricing/estimate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: pricingCtxKey,
      })
        .then(async (r) => {
          if (!r.ok) return;
          const j = (await r.json().catch(() => null)) as { suggestion?: PriceSuggestion } | null;
          if (j?.suggestion) setServerPrice({ key: pricingCtxKey, suggestion: j.suggestion });
        })
        .catch(() => {});
    }, 900);
    return () => clearTimeout(t);
  }, [pricingCtx, pricingCtxKey]);
  const priceSuggestion = serverPrice && serverPrice.key === pricingCtxKey ? serverPrice.suggestion : localPriceSuggestion;

  // 模块4：预算落在 [floor, min) 区间时自动建议开启报价协商（每组定价上下文只自动切一次，不覆盖手切）
  const autoQuoteKeyRef = useRef("");
  useEffect(() => {
    if (!priceSuggestion || !draft.budgetYuan) return;
    const gap = classifyBudget(draft.budgetYuan, priceSuggestion);
    if (gap.kind !== "belowRange") return;
    if (autoQuoteKeyRef.current === pricingCtxKey) return;
    autoQuoteKeyRef.current = pricingCtxKey;
    setQuoteMode((prev) => {
      if (prev === "A1") {
        setAllowProviderQuote(true);
        return "A2";
      }
      return prev;
    });
  }, [draft.budgetYuan, priceSuggestion, pricingCtxKey]);

  // 8A 统一缺项清单：主字段 + 必填引导未答，点击定位补齐（发布门禁与清单同源）。
  const missingItems = useMemo(
    () => [
      ...missingOf(draft).map((f) => ({ key: `main:${f}`, label: FIELD_LABELS[f] })),
      ...displayGuided
        .filter((g) => g.required && !g.value)
        .map((g) => ({ key: `guided:${g.key}`, label: g.question.replace(/[？?]+$/, "") })),
    ],
    [draft, displayGuided],
  );
  const missingLabelsAll = useMemo(() => missingItems.map((i) => i.label), [missingItems]);

  const locateMissing = useCallback((key: string) => {
    if (key.startsWith("main:")) {
      const field = key.slice(5);
      const labelByField: Record<string, string> = {
        category: "服务类目",
        time: "期望时间",
        area: "服务地点",
        budget: "预算金额",
      };
      document
        .querySelector("[data-testid='protocol-preview']")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      const label = labelByField[field];
      if (label) {
        const n = Date.now();
        setFocusSignal({ fieldLabel: label, n });
        // 瞬时信号：高亮 2 秒后清除，避免卡片日后重挂载时旧信号复活重开已填字段。
        setTimeout(() => {
          setFocusSignal((prev) => (prev && prev.n === n ? null : prev));
        }, 3000);
      }
      return;
    }
    document
      .querySelector("[data-testid='guided-focus']")
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    const target = document.querySelector<HTMLElement>(
      "[data-testid='guided-fields'] input, [data-testid='guided-fields'] button",
    );
    target?.focus?.({ preventScroll: true });
  }, []);

  const handleDraftChange = useCallback((patch: Partial<TalkDraft>) => {
    // 12 批三级合规：右侧手改 违法不应用并明确提示；场景偏好放行（卡上同步给温和提醒）。
    const patchTexts = Object.values(patch).filter((v): v is string => typeof v === "string");
    if (checkTextsCompliance(patchTexts, { category: draftRef.current.category }).tier === "hard") {
      setPublishMsg({ ok: false, message: COMPLIANCE_MESSAGE });
      return;
    }
    // 批13 脑记忆学习：手改即学（仅时段/价格倾向/备注习惯三键；学习失败绝不阻断手改）
    learnFromEdit("time", patch.time, draftRef.current.budgetYuan);
    if ("budgetYuan" in patch) learnFromEdit("budget", patch.budgetYuan != null ? String(patch.budgetYuan) : "", draftRef.current.budgetYuan);
    if ("note" in patch) learnFromEdit("note", patch.note, draftRef.current.budgetYuan);
    Object.keys(patch).forEach((k) => manualDirtyRef.current.add(k));
    // 同步双写 ref：手改后同 tick 点芯片发请求时，乐观合并读到的必须是最新草案（与 answerGuided 同口径）。
    draftRef.current = { ...draftRef.current, ...patch };
    setDraft((prev) => ({ ...prev, ...patch }));
  }, [learnFromEdit]);

  const handleGuidedChange = useCallback((key: string, value: string) => {
    if (checkContentCompliance(value, { category: draftRef.current.category }).tier === "hard") {
      setPublishMsg({ ok: false, message: COMPLIANCE_MESSAGE });
      return;
    }
    manualDirtyRef.current.add(`guided:${key}`);
    setResult((prev) =>
      prev ? { ...prev, guidedFields: (prev.guidedFields ?? []).map((g) => (g.key === key ? { ...g, value } : g)) } : prev,
    );
    setLiveWidgets((prev) => prev.map((g) => (g.key === key ? { ...g, value } : g)));
  }, []);

  const handlePreviewChange = useCallback(
    (next: import("@/base/order/publish-draft").LiveProtocolPreview) => {
      manualDirtyRef.current.add("preview");
      setResult((prev) => {
        if (prev) return { ...prev, liveProtocolPreview: next };
        return toInterpretResult({
          draft: draftRef.current,
          domainProfile: resultRef.current?.domainProfile ?? null,
          guidedFields: displayGuided,
          stages: stagesRef.current,
          photoFacts: photoFactsRef.current,
          liveProtocolPreview: next,
        });
      });
    },
    [displayGuided],
  );

  const handleStagesChange = useCallback((s: SuggestedStage[]) => {
    manualDirtyRef.current.add("stages");
    setStages(s);
  }, []);

  // 11 批隐私红线：按摩等身体隐私品类强制关对比照（口径与卡片、服务端 assemble 三处同源）。
  const privacySensitiveCabin = isPrivacySensitiveText(
    `${draft.category} ${result?.domainProfile?.scene ?? ""}`,
  );
  const needPhotoDerived =
    !privacySensitiveCabin &&
    (needsPhotoState || photoFacts.length > 0 || stages.some((s) => s.acceptance.includes("对比照片")));

  const toggleComparisonPhoto = useCallback((v: boolean) => {
    if (privacySensitiveCabin) {
      setNeedsPhotoState(false);
      return;
    }
    setNeedsPhotoState(v);
    manualDirtyRef.current.add("stages");
    const suffix = "完工须提供现场对比照片（与发单时现场图对照）";
    setStages((prev) =>
      prev.map((s) =>
        v
          ? s.acceptance.includes("对比照片")
            ? s
            : { ...s, acceptance: `${s.acceptance}；${suffix}` }
          : { ...s, acceptance: s.acceptance.replace(`；${suffix}`, "").replace(suffix, "").trim() },
      ),
    );
    setResult((prev) => {
      if (!prev?.liveProtocolPreview) return prev;
      const rules = prev.liveProtocolPreview.acceptanceRules.filter((r) => !r.includes("对比照片"));
      return {
        ...prev,
        liveProtocolPreview: {
          ...prev.liveProtocolPreview,
          acceptanceRules: v ? [`验收凭证：${suffix}`, ...rules] : rules,
        },
      };
    });
  }, [privacySensitiveCabin]);

  // 10 批：Live 微件已并入统一引导展示（displayGuided 按步序聚焦），作答统一走 answerGuided（同步回写 liveWidgets）。

  // 9 批分期开关：关=整单一次交付（发布时合成单期）；开=展开多期编辑（关时暂存原多期备恢复）。
  const stagedEnabled = stagedState ?? stages.length > 1;
  const toggleStaged = useCallback(
    (v: boolean) => {
      setStagedState(v);
      manualDirtyRef.current.add("stages");
      if (!v) {
        prevStagesRef.current = stagesRef.current;
        setStages([
          {
            title: "整单一次交付",
            weightPct: 100,
            acceptance: stagesRef.current[0]?.acceptance ?? "整体完工确认",
          },
        ]);
      } else if (stagesRef.current.length <= 1) {
        const cur = stagesRef.current[0];
        setStages(
          prevStagesRef.current.length > 1
            ? prevStagesRef.current
            : [
                { title: cur?.title ?? "第一阶段", weightPct: 40, acceptance: cur?.acceptance ?? "阶段成果确认" },
                { title: "完工验收", weightPct: 60, acceptance: "整体完工确认" },
              ],
        );
      }
    },
    [],
  );

  // 9 批跳过本项：记为「不需要」出队（必填门禁视为已处理；服务端保留逻辑只留未答项）。
  const skipGuided = useCallback((field: GuidedField) => {
    manualDirtyRef.current.add(`guided:${field.key}`);
    setResult((prev) =>
      prev
        ? { ...prev, guidedFields: (prev.guidedFields ?? []).map((g) => (g.key === field.key ? { ...g, value: "不需要" } : g)) }
        : prev,
    );
    setLiveWidgets((prev) => prev.map((g) => (g.key === field.key ? { ...g, value: "不需要" } : g)));
  }, []);

  const handleConfirmPublish = useCallback(async () => {
    // 批12 极速直签透明确认：A1 快签开启时发布前弹确认（确认后同入口直发，ref 防循环）
    if (preAuthorized && quoteMode === "A1" && !preauthConfirmedRef.current) {
      setPreauthConfirmOpen(true);
      return;
    }
    preauthConfirmedRef.current = false;
    // 模块1 游客发布前置：未登录先弹登录（草案经 sessionStorage 保留，登录回来可续发）。
    if (!isAuthed) {
      appendMsg("assistant", "登录后即可正式发布并匹配服务方，当前草案已为你保留，登录完成后回来继续即可。");
      onRequestLogin?.();
      return;
    }
    // 12 批三级合规双保险：发布前再验——仅 违法红线绝不发请求（偏好放行，卡上有温和提醒）。
    {
      const comp = checkTextsCompliance(
        [
          ...(result?.liveProtocolPreview?.responsibilities ?? []),
          ...(result?.liveProtocolPreview?.breachNotes ?? []),
          ...displayGuided.filter((g) => g.value).map((g) => g.value),
          draft.note,
        ],
        { category: draft.category },
      );
      if (comp.tier === "hard") {
        setPublishMsg({ ok: false, message: COMPLIANCE_MESSAGE });
        return;
      }
    }
    // 9 批防重同步锁：ref 同步置位（不依赖渲染时序），慢网双击零窗口。
    if (publishingRef.current) return;
    publishingRef.current = true;
    setPublishing(true);
    setPublishMsg(null);
    try {
      if (!publishReqIdRef.current) {
        publishReqIdRef.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      const publishStages = stagedEnabled
        ? stages
        : [{ title: "整单一次交付", weightPct: 100, acceptance: stages[0]?.acceptance ?? "整体完工确认" }];
      // 模块2：现场缩略图（隐私类目禁传）+ 地址分层 + 接单模式随单落库
      let photoThumbs: string[] = [];
      if (
        photos.length > 0 &&
        !isPrivacySensitiveText(`${draft.category} ${result?.domainProfile?.scene ?? ""}`)
      ) {
        const thumb = await makeThumbFromDataUrl(photos[0]).catch(() => null);
        if (thumb) photoThumbs = [thumb];
      }
      const body = await buildDemandBodyFromDraft(
        draft,
        {
          extras: {
            domainProfile: result?.domainProfile ?? null,
            guidedFields: displayGuided,
            suggestedStages: publishStages,
            photoFacts,
            liveProtocolPreview: result?.liveProtocolPreview ?? null,
            exactAddress: exactAddress.trim() || draft.area,
            onlineOnly,
            severeWeather,
            ...(isRepairishDraft
              ? {
                  materialMode,
                  inspectionFeeYuan:
                    materialMode === "inspect_first" ? Math.max(0, Number(inspectionFeeDraft) || 0) : Math.max(0, Number(inspectionFeeDraft) || 0),
                }
              : {}),
            ...((features.multiSeatScene || features.buddyScene) && topologyMode !== "one_to_one"
              ? {
                  topologyMode,
                  providerSlots: Math.max(1, Number(providerSlotsDraft) || 1),
                }
              : {}),
            quoteMode,
            photoThumbs,
            preAuthorized: preAuthorized && quoteMode === "A1",
            recurring: recurringOn ? { frequency: recurringFreq, totalCycles: recurringCycles } : undefined,
            targetProviderId: rebookTarget?.providerId,
            rebookFromContractId: rebookTarget?.contractId,
          },
          ammoId: knownAmmoIdFor?.(draft.category) ?? null,
          clientRequestId: publishReqIdRef.current,
          allowProviderQuote: quoteMode !== "A1" || allowProviderQuote || undefined,
          latitude: geoPoint?.lat,
          longitude: geoPoint?.lng,
        },
        {
          findByCategory: async (category) => knownAmmoIdFor?.(category) ?? null,
        },
      );
      const r = await onPublish(body);
      setPublishMsg(r);
      if (r.ok) {
        // 9 批成功即清草稿：清空草案与暂存，只留成功状态卡，避免原样草案诱发重复发布。
        manualDirtyRef.current.clear();
        publishReqIdRef.current = null;
        setPreviewVersion(0);
        setHasInteracted(false);
        setDraft(emptyDraft());
        setResult(null);
        setStages([]);
        setLiveWidgets([]);
        setPhotoFacts([]);
        setNeedsPhotoState(false);
        setStagedState(null);
        setAllowProviderQuote(false);
        setQuoteMode("A1");
        setPreAuthorized(false);
        setRecurringOn(false);
        setRebookTarget(null);
        prevStagesRef.current = [];
        setRespBaseline(null);
        // 22A 成功提示三合一：气泡不再复述成功文案，只留欢迎语；唯一成功卡见 published-card。
        setMessages([{ role: "assistant", text: WELCOME }]);
        setShowPublishedCard(true);
        setPublishedDemandId(r.demandId ?? null);
        setPublishedQuoteMode(quoteMode);
        try {
          window.sessionStorage.removeItem("oto:cabin:v1");
        } catch {
          /* ignore */
        }
      }
    } catch {
      setPublishMsg({ ok: false, message: "发布失败，请检查网络后重试。" });
    } finally {
      publishingRef.current = false;
      setPublishing(false);
    }
  }, [allowProviderQuote, appendMsg, displayGuided, draft, exactAddress, geoPoint, isAuthed, knownAmmoIdFor, onPublish, onRequestLogin, onlineOnly, severeWeather, materialMode, inspectionFeeDraft, isRepairishDraft, topologyMode, providerSlotsDraft, photoFacts, photos, quoteMode, result, stagedEnabled, stages, preAuthorized, recurringOn, recurringFreq, recurringCycles, rebookTarget]);

  // 模块2 地址双保险处理函数（定位/地址簿/地图选点）
  const loadAddressBook = useCallback(async () => {
    if (!isAuthed) return;
    try {
      const r = await fetch("/api/address-book");
      if (!r.ok) return;
      const j = (await r.json().catch(() => null)) as { addresses?: typeof addressBook } | null;
      if (j?.addresses) setAddressBook(j.addresses);
    } catch {
      /* 地址簿读失败不阻断发单 */
    }
  }, [isAuthed]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadAddressBook();
    });
  }, [loadAddressBook]);

  const locateCurrent = async () => {
    setAddrMsg("");
    try {
      const p = await new WebGeoSrc().current();
      if (!p) {
        setAddrMsg("未取到当前位置（权限被拒或设备不支持），可直接输入商圈名或在地图上点选。");
        return;
      }
      setGeoPoint(p);
      setAddrMsg("已定位到当前区域，精确门牌请在下方补充（仅成交后可见）。");
    } catch {
      setAddrMsg("定位失败，可直接输入商圈名或在地图上点选。");
    }
  };

  const saveCurrentToBook = async () => {
    if (!isAuthed) {
      onRequestLogin?.();
      return;
    }
    const pub = maskPublicArea(exactAddress || draft.area);
    const exact = exactAddress.trim() || draft.area.trim();
    if (!exact && !geoPoint) {
      setAddrMsg("先填写地址或完成定位，再存为常用地址。");
      return;
    }
    try {
      const r = await fetch("/api/address-book", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          label: addrLabel.trim() || "常用地址",
          publicArea: pub,
          exactAddress: exact,
          latitude: geoPoint?.lat ?? null,
          longitude: geoPoint?.lng ?? null,
        }),
      });
      if (!r.ok) throw new Error("save failed");
      setAddrMsg("已存入常用地址簿。");
      void loadAddressBook();
    } catch {
      setAddrMsg("保存失败，请稍后再试。");
    }
  };

  const pickSavedAddress = (id: string) => {
    const hit = addressBook.find((a) => a.id === id);
    if (!hit) return;
    setExactAddress(hit.exact_address || "");
    if (hit.latitude != null && hit.longitude != null) setGeoPoint({ lat: hit.latitude, lng: hit.longitude });
    handleDraftChange({ area: hit.public_area || hit.exact_address });
    setAddrMsg(`已选用「${hit.label}」：精确门牌仅成交后可见。`);
  };

  const toggleOnlineOnly = (v: boolean) => {
    manualDirtyRef.current.add("onlineOnly");
    setOnlineOnly(v);
    if (v) {
      handleDraftChange({ area: "纯线上远程交付" });
      manualDirtyRef.current.add("area");
    }
  };

  // 模块8 采纳 AI 建议（简单字段走正常手改通道；复杂字段仅关闭提示）
  const applyPatchSuggestion = useCallback(() => {
    const s = patchSuggestion;
    if (!s) return;
    if (s.field === "budgetYuan") {
      const n = Number(s.valueText.replace(/[^0-9.]/g, ""));
      if (Number.isFinite(n) && n > 0) handleDraftChange({ budgetYuan: n });
    } else if (s.field === "category") handleDraftChange({ category: s.valueText });
    else if (s.field === "time") handleDraftChange({ time: s.valueText });
    else if (s.field === "publicArea") handleDraftChange({ area: s.valueText });
    else if (s.field === "onlineOnly") toggleOnlineOnly(s.valueText.startsWith("纯线上"));
    else if (s.field === "quoteMode" && (s.valueText === "A1" || s.valueText === "A2" || s.valueText === "B")) {
      manualDirtyRef.current.add("quoteMode");
      setQuoteMode(s.valueText);
      setAllowProviderQuote(s.valueText !== "A1");
    } else if (s.field === "exactAddress") {
      manualDirtyRef.current.add("exactAddress");
      setExactAddress(s.valueText);
    }
    setPatchSuggestion(null);
  }, [patchSuggestion, handleDraftChange, toggleOnlineOnly]);

  // 22A 欢迎态判定：已有对话/草案字段/胶囊预填即展开双栏；未开聊单列居中大留白，只留输入舱。
  const started =
    previewVersion > 0 ||
    messages.some((m) => m.role === "user") ||
    Boolean(draft.category) ||
    hasInteracted;
  useEffect(() => {
    onStartedChange?.(started);
  }, [started, onStartedChange]);
  // 高级约定偏离默认标准单时抽屉自动亮出（恶劣天气/多人/极速直签/周期/定向预约）
  const advancedActive =
    severeWeather ||
    ((features.multiSeatScene || features.buddyScene) && topologyMode !== "one_to_one") ||
    preAuthorized ||
    recurringOn ||
    Boolean(rebookTarget);
  const advancedEffectiveOpen = advancedOpen || advancedActive;

  return (
    <div className={started ? "grid items-start gap-4 lg:grid-cols-[3fr_2fr]" : "mx-auto w-full max-w-2xl"}>
      {/* 左：对话舱 */}
      <div className={`duo-card flex min-w-0 flex-col p-4 sm:p-5 ${started ? "min-h-[480px]" : ""}`}>
        {!started && (
          <div className="pb-4 pt-2 text-center">
            <h2 className="text-xl font-bold text-[var(--color-duo-eel)]">你好，今天想办什么事？</h2>
            <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">打字或语音说一句，AI 帮你拟定带保障的协议草案。</p>
          </div>
        )}
        {started && (
        <div className="mb-2 flex items-center justify-end">
          <button
            type="button"
            onClick={resetCabin}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
          >
            ↺ 新建需求 / 清空重来
          </button>
        </div>
        )}
        {/* 22A：拍现场照大白框下线，传图入口统一收进底部输入舱 钮 */}
        {/* 22A：灵感胶囊移至输入舱下方且仅欢迎态渲染（见输入舱后） */}

        {started && (
        <div ref={scrollRef} className="max-h-[380px] flex-1 space-y-3 overflow-y-auto pr-1" data-testid="chat-scroll">
          {messages.map((m, i) => (
            <div
              key={i}
              style={{ animationDelay: `${Math.min(i, 6) * 60}ms` }}
              className={`duo-rise flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] whitespace-pre-wrap rounded-3xl px-4 py-2.5 text-sm leading-6 ${
                  m.role === "user"
                    ? "rounded-br-md bg-[var(--color-duo-green)] font-medium text-neutral-900"
                    : "rounded-bl-md bg-[var(--color-duo-polar)] text-[var(--color-duo-eel)]"
                }`}
              >
                {m.text}
              </div>
            </div>
          ))}

          {busy && (
            <div className="flex justify-start" aria-live="polite">
              <div className="animate-pulse rounded-3xl rounded-bl-md bg-[var(--color-duo-blue-mist)] px-4 py-2.5 text-sm text-[var(--color-duo-blue-ink)]">
                {BUSY_STAGES[busyStage] ?? BUSY_STAGES[0]}
              </div>
            </div>
          )}

          {/* 10 批秩序重构：已确认收拢顶部标签栏（点改），下方一次只聚焦当前最重要 1-2 道未答题 */}
          {confirmedGuided.length > 0 && (
            <div className="pt-1" data-testid="confirmed-bar">
              <p className="text-[11px] font-medium text-[var(--color-duo-hare)]">已确认要素（点任意一项可改）</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {confirmedGuided.map((f) =>
                  editingConfirmedKey === f.key ? (
                    <span key={f.key} className="flex items-center gap-1">
                      <input
                        autoFocus
                        aria-label={`修改${f.question}`}
                        value={editConfirmedText}
                        onChange={(e) => setEditConfirmedText(e.target.value)}
                        onBlur={() => {
                          handleGuidedChange(f.key, editConfirmedText.trim() || f.value);
                          setEditingConfirmedKey(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            handleGuidedChange(f.key, editConfirmedText.trim() || f.value);
                            setEditingConfirmedKey(null);
                          }
                          if (e.key === "Escape") setEditingConfirmedKey(null);
                        }}
                        className="min-h-[44px] w-44 rounded-full border border-[var(--color-duo-blue)] bg-white px-3 text-base text-[var(--color-duo-eel)] focus:outline-none"
                      />
                    </span>
                  ) : (
                    <button
                      key={f.key}
                      type="button"
                      aria-label={`修改已确认项：${f.question}`}
                      onClick={() => {
                        setEditingConfirmedKey(f.key);
                        setEditConfirmedText(f.value);
                      }}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-3 text-xs font-medium text-neutral-900 shadow-sm"
                    >
                      ✓ {f.question.replace(/[？?]+$/, "")}：{f.value}
                    </button>
                  ),
                )}
              </div>
            </div>
          )}
          {focusGuided.length > 0 && (
            <div data-testid="guided-focus">
              <p className="pt-2 text-[11px] font-medium text-[var(--color-duo-hare)]" data-testid="guided-progress">
                第 {guidedStepOf(focusGuided[0])}/5 步 · 当前：{focusGuided[0].question}
              </p>
              <div className="space-y-2 pt-1" data-testid="guided-fields">
                {focusGuided.map((f) => (
                  <div key={f.key} className="duo-rise rounded-3xl border border-[var(--color-duo-swan)]/70 bg-white px-4 py-3 shadow-sm">
                    <p className="text-sm font-medium text-[var(--color-duo-eel)]">
                      {f.question}
                      {f.required ? <span className="ml-1 text-red-500">*</span> : null}
                    </p>
                    <GuidedWidget
                      field={f}
                      disabled={busy}
                      onAnswer={(t) => answerGuided(f, t)}
                      onVoiceAnswer={voiceAnswerGuided}
                    />
                    {!f.value && (
                      <button
                        type="button"
                        onClick={() => skipGuided(f)}
                        className="mt-1 inline-flex min-h-[44px] items-center rounded-full px-3 text-xs text-[var(--color-duo-hare)] underline hover:text-[var(--color-duo-blue-ink)]"
                      >
                        跳过此项（不需要）
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 11 批其余待选收拢条：聚焦之外的可选偏好（技师性别等）收成一条，点开直接选，绝不失踪 */}
          {remainingGuided.length > 0 && (
            <div className="pt-2" data-testid="guided-remaining">
              <button
                type="button"
                aria-expanded={remainingOpen}
                onClick={() => setRemainingOpen((v) => !v)}
                className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm"
              >
                其余待选/可选偏好（{remainingGuided.length} 项）{remainingOpen ? " ▴" : " ▾"}
              </button>
              {remainingOpen && (
                <div className="duo-rise mt-2 space-y-2">
                  {remainingGuided.map((f) => (
                    <div key={f.key} className="rounded-3xl border border-[var(--color-duo-swan)]/70 bg-white px-4 py-3 shadow-sm">
                      <p className="text-sm font-medium text-[var(--color-duo-eel)]">{f.question}</p>
                      <GuidedWidget
                        field={f}
                        disabled={busy}
                        onAnswer={(t) => answerGuided(f, t)}
                        onVoiceAnswer={voiceAnswerGuided}
                      />
                      <button
                        type="button"
                        onClick={() => skipGuided(f)}
                        className="mt-1 inline-flex min-h-[44px] items-center rounded-full px-3 text-xs text-[var(--color-duo-hare)] underline hover:text-[var(--color-duo-blue-ink)]"
                      >
                        跳过此项（不需要）
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        )}

        {photos.length > 0 && (
          <p className="pt-2 text-xs text-[var(--color-duo-blue-ink)]">
            已选 {photos.length} 张现场照，点发送后 AI 会看图，并把完工对比照片要求写进验收条款。
          </p>
        )}
        {photos.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2">
            {photos.map((p, i) => (
              <span key={i} className="relative inline-block">
                {/* eslint-disable-next-line @next/next/no-img-element -- 本地预览 dataURL，无需 next/image */}
                <img src={p} alt={`待发送图片${i + 1}`} className="h-14 w-14 rounded-2xl object-cover" />
                <button
                  type="button"
                  aria-label="移除图片"
                  onClick={() => setPhotos((prev) => prev.filter((_, x) => x !== i))}
                  className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-duo-eel)] text-xs text-white"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* 7B 实时通话（第6刀：LiveVoiceBridge 按需懒加载，@google/genai 不进首屏） */}
        {liveBridgeOn && (
          <LiveVoiceBridge
            {...liveHandlers}
            onClose={() => setLiveBridgeOn(false)}
            onHangupRequest={hangupLive}
            onFreezeFrame={handleFreezeFrame}
            showCamera={!isPrivacySensitiveText(`${draft.category} ${result?.domainProfile?.scene ?? ""}`)}
            cameraSuggestReason={cameraSuggest}
            lastLine={liveLastLine}
            error={liveError}
          />
        )}

        {/* 模块10 合规申诉入口（被拦截后可一键提交复核）——批13 拆分至 CabinBanners */}
        <ComplianceAppealBanner
          appealText={appealText}
          onAppealSuccess={() => {
            appendMsg("assistant", "✅ 申诉已提交，管理员会在合规台复核，确认误判后会自动放行同类表述。");
            setAppealText(null);
          }}
          onDismiss={() => setAppealText(null)}
        />

        {/* 模块8 AI 修改建议条（手改锁挡下时展示，可一键采纳） */}
        <PatchSuggestionBanner
          suggestion={patchSuggestion}
          onApply={applyPatchSuggestion}
          onDismiss={() => setPatchSuggestion(null)}
        />

        {/* ChatGPT 式底部输入胶囊 */}
        <div className="flex items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white p-1.5 shadow-[0_6px_24px_-8px_rgba(15,23,42,0.18)]">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void onPickPhotos(e.target.files);
              e.target.value = "";
            }}
          />
          {/* 第4刀：gemini-4-live 直连入口默认关闭，显式开 NEXT_PUBLIC_GEMINI_LIVE_ENABLED=true 才暴露 */}
          {!liveBridgeOn && process.env.NEXT_PUBLIC_GEMINI_LIVE_ENABLED === "true" && (
            <button
              type="button"
              onClick={startLiveCall}
              aria-label="实时通话"
              title="实时通话：像打电话一样跟 AI 聊需求"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full bg-[var(--color-duo-green)] px-3 text-sm font-bold text-neutral-900 shadow-sm transition hover:brightness-105"
            >
              <Phone className="size-4" aria-hidden="true" /><span className="hidden sm:inline">通话</span>
            </button>
          )}
          <button
            type="button"
            aria-label="拍照或传图补充需求"
            title="拍现场照发单"
            onClick={() => {
              if (!isAuthed) {
                appendMsg("assistant", "登录后即可传图识别现场，当前草案已保留，登录完成后回来继续即可。");
                onRequestLogin?.();
                return;
              }
              fileRef.current?.click();
            }}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-lg text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-polar)]"
          >
            <Camera className="size-6" aria-hidden="true" />
          </button>
          <input
            ref={chatInputRef}
            data-testid="chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void send(input);
            }}
            placeholder={voice.listening ? "正在听你说话…" : "说说你需要什么帮忙…"}
            aria-label="需求输入"
            className="min-w-0 flex-1 bg-transparent px-2 text-base text-[var(--color-duo-eel)] outline-none placeholder:text-[var(--color-duo-hare)]"
          />
          <PressToTalkVoiceBar
            listening={voice.listening}
            level={voice.level}
            disabled={busy}
            onPressStart={onPressStart}
            onPressEnd={onPressEnd}
            onToggle={onMicToggle}
          />
          <button
            type="button"
            aria-label="发送"
            disabled={busy || (!input.trim() && photos.length === 0)}
            onClick={() => void send(input)}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-green)] text-lg font-bold text-neutral-900 shadow-sm transition hover:brightness-105 disabled:opacity-40"
          >
            ↑
          </button>
        </div>

        {/* 22A 欢迎态：输入舱下方 4 枚起价灵感胶囊 + 一行克制信任细字 */}
        {!started && (
          <div className="flex flex-wrap justify-center gap-2 pt-3" aria-label="情境示例">
            {EXAMPLES.map((ex, exIdx) => (
              <button
                key={ex.label}
                type="button"
                disabled={busy}
                onClick={() => {
                  // 模块1：游客点情境胶囊走本地预设冷启动（0 Token），登录用户走真实解读链。
                  if (!isAuthed) {
                    sendGuestPreset(ex);
                    return;
                  }
                  void send(ex.sentence, undefined, { forceSwitch: !!draftRef.current.category });
                }}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-eel)] shadow-sm transition hover:border-[var(--color-duo-blue)] hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50"
              >
                <span aria-hidden><ex.icon className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /></span>
                {ex.label}
                {capsulePriceFor(ex.preset.category) != null && (
                  <span aria-hidden="true" data-testid={`capsule-price-${exIdx}`} className="text-xs font-bold text-[var(--color-duo-blue-ink)]">
                    · ¥{capsulePriceFor(ex.preset.category)} 起
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        <p className="pt-3 text-center text-[11px] leading-4 text-[var(--color-duo-hare)]" data-testid="cabin-trust-line">
          全款付款到平台暂存 · 平台保障 · 验收后放款 · 实名 AES 加密 · 结案 24h 自动隐门牌 · 线下服务行程守护
        </p>
      </div>

      {/* 右：唯一合体草案卡（22A：地点操作与高级约定全部收进同一张卡，不再多框堆叠） */}
      {started && (
      <div key={previewVersion} className="min-w-0 duo-grow">
        <ProtocolPreviewCard
          draft={draft}
          domainProfile={result?.domainProfile ?? null}
          guidedFields={displayGuided}
          stages={stages}
          liveProtocolPreview={result?.liveProtocolPreview ?? null}
          photoFacts={photoFacts}
          missingLabels={missingLabelsAll}
          missingItems={missingItems}
          onLocateMissing={locateMissing}
          publishing={publishing}
          onStagesChange={handleStagesChange}
          onConfirm={() => void handleConfirmPublish()}
          onDraftChange={handleDraftChange}
          onGuidedChange={handleGuidedChange}
          onPreviewChange={handlePreviewChange}
          needsComparisonPhoto={needPhotoDerived}
          onToggleComparisonPhoto={toggleComparisonPhoto}
          stagedEnabled={stagedEnabled}
          onToggleStaged={toggleStaged}
          aiRecommendedStaged={stages.length > 1}
          priceSuggestion={priceSuggestion}
          allowProviderQuote={allowProviderQuote}
          onToggleAllowProviderQuote={(v) => {
            setAllowProviderQuote(v);
            if (v && quoteMode === "A1") setQuoteMode("A2");
            if (!v && quoteMode === "A2") setQuoteMode("A1");
          }}
          quoteMode={quoteMode} showProfessionalQuoteModes={features.advancedQuoteModes}
          onQuoteModeChange={(m) => {
            manualDirtyRef.current.add("quoteMode");
            setQuoteMode(m);
            setAllowProviderQuote(m !== "A1");
          }}
          focusSignal={focusSignal}
          privacyOnlineOnly={onlineOnly}
          batch20Summary={batch20Summary}
          locationSlot={
            <div className="mt-2" data-testid="address-panel">
              <p className="text-xs text-[var(--color-duo-wolf)]">
                {onlineOnly ? "纯线上远程交付 · 不限距离" : `大厅只看脱敏商圈：${maskPublicArea(exactAddress || draft.area)} · 精确门牌仅成交后服务方可见`}
              </p>
              {!onlineOnly && (
                <input
                  aria-label="精确门牌（仅成交后服务方可见）"
                  data-testid="exact-address-input"
                  value={exactAddress}
                  onChange={(e) => setExactAddress(e.target.value)}
                  placeholder="精确门牌（仅成交后服务方可见，如 幸福家园3号楼2单元802室）"
                  className="mt-2 min-h-[48px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                />
              )}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void locateCurrent()}
                  data-testid="locate-current-btn"
                  className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:brightness-105"
                >
                  <MapPin className="mr-1 inline size-4" aria-hidden="true" />一键当前定位
                </button>
                <button
                  type="button"
                  aria-pressed={mapOpen}
                  onClick={() => setMapOpen((v) => !v)}
                  data-testid="map-pick-toggle"
                  className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                >
                  <MapIcon className="mr-1 inline size-4" aria-hidden="true" />地图选点
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={onlineOnly}
                  onClick={() => toggleOnlineOnly(!onlineOnly)}
                  data-testid="online-only-toggle"
                  className={`inline-flex min-h-[44px] items-center rounded-full px-3.5 text-xs font-bold shadow-sm ${
                    onlineOnly
                      ? "bg-[var(--color-duo-green)] text-neutral-900"
                      : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                  }`}
                >
                  <Monitor className="mr-1 inline size-4" aria-hidden="true" />纯线上远程交付{onlineOnly ? " ✓" : ""}
                </button>
              </div>
              {geoPoint && (
                <p className="mt-1.5 text-[11px] text-[var(--color-duo-wolf)]" data-testid="geo-point-readout">
                  已选坐标 {geoPoint.lat.toFixed(4)}, {geoPoint.lng.toFixed(4)}（发布时随单落库算距离）
                </p>
              )}
              {mapOpen && !onlineOnly && (
                <div className="mt-2">
                  <div className="h-[220px] overflow-hidden rounded-2xl border border-[var(--color-duo-swan)]">
                    <MapViewLazy
                      className="h-full w-full"
                      focus={geoPoint ?? undefined}
                      dots={geoPoint ? [{ id: "pick", position: geoPoint, hot: 1, category: "选点" }] : []}
                      onMapClick={(p) => setGeoPoint(p)}
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--color-duo-wolf)]">点地图任意位置即设为服务地点；地图加载慢/失败时直接输入商圈名同样可用。</p>
                </div>
              )}
              {isAuthed && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {addressBook.length > 0 && (
                    <select
                      aria-label="选择常用地址"
                      data-testid="saved-address-select"
                      defaultValue=""
                      onChange={(e) => pickSavedAddress(e.target.value)}
                      className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs text-[var(--color-duo-eel)]"
                    >
                      <option value="" disabled>选择常用地址</option>
                      {addressBook.map((a) => (
                        <option key={a.id} value={a.id}>{a.label} · {a.public_area}</option>
                      ))}
                    </select>
                  )}
                  <input
                    aria-label="常用地址备注名"
                    value={addrLabel}
                    onChange={(e) => setAddrLabel(e.target.value)}
                    placeholder="备注名（家/公司…）"
                    className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-base sm:max-w-44"
                  />
                  <button
                    type="button"
                    onClick={() => void saveCurrentToBook()}
                    data-testid="save-address-btn"
                    className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-xs font-bold text-neutral-900 shadow-sm hover:brightness-105"
                  >
                    存为常用地址
                  </button>
                </div>
              )}
              {addrMsg && (
                <p className="mt-1.5 text-xs text-[var(--color-duo-blue-ink)]" role="status">{addrMsg}</p>
              )}
            </div>
          }
          advancedSlot={
            <div className="mt-4 border-t border-[var(--color-duo-swan)] pt-3">
              <button
                type="button"
                data-testid="advanced-drawer-toggle"
                aria-expanded={advancedEffectiveOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
                className="inline-flex min-h-[44px] w-full items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-eel)] shadow-sm hover:bg-[var(--color-duo-polar)]"
              >
                <Settings className="size-4" aria-hidden="true" />高级约定（默认标准 1 对 1 · 点击定制）
                {advancedActive && <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[11px] font-black text-neutral-900">已定制</span>}
                <span aria-hidden="true" className="ml-auto">{advancedEffectiveOpen ? "▴" : "▾"}</span>
              </button>
              {advancedEffectiveOpen && (
                <div className="mt-3 space-y-3" data-testid="advanced-drawer">
                  <div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={severeWeather}
                      onClick={() => setSevereWeather((v) => !v)}
                      data-testid="severe-weather-toggle"
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3.5 text-xs font-bold shadow-sm ${
                        severeWeather
                          ? "bg-amber-400 text-neutral-900"
                          : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                      }`}
                    >
                      <CloudRain className="mr-1 inline size-4" aria-hidden="true" />恶劣天气出勤{severeWeather ? " ✓" : ""}
                    </button>
                    {severeWeather && (
                      <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]" data-testid="severe-weather-note">
                        已标识恶劣天气（暴雨/暴雪/台风/极寒高温）：参考价将透明追加 +20% 出勤补贴，全额归出勤服务方。
                      </p>
                    )}
                  </div>
                  {/* 批19C 多人协作折叠选项（默认 1:1；搭子局为 0 佣金互助模式） */}
                  {(features.multiSeatScene || features.buddyScene) && (<div className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3" data-testid="topology-picker">
                    <button
                      type="button"
                      aria-expanded={topologyOpen}
                      data-testid="topology-toggle"
                      onClick={() => setTopologyOpen((v) => !v)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"
                    >
                      <Users className="mr-1 inline size-4" aria-hidden="true" />多人协作 / 拼单 / 互助搭子模式{topologyMode !== "one_to_one" ? `（${topologyMode === "buddy_meetup" ? "0佣金搭子局" : topologyMode}）` : ""}
                      <span aria-hidden="true">{topologyOpen ? "▾" : "▸"}</span>
                    </button>
                    {topologyOpen && (
                      <div className="mt-1.5">
                        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="契约拓扑模式">
                          {(
                            [
                              ["one_to_one", "1 对 1（默认）"],
                              ["one_to_many", "1 对多招人"],
                              ["buddy_meetup", "0佣金搭子局"],
                            ] as const
                          ).filter(([mode]) => mode === "one_to_one" || (mode === "one_to_many" ? features.multiSeatScene : features.buddyScene)).map(([mode, label]) => (
                            <button
                              key={mode}
                              type="button"
                              role="radio"
                              aria-checked={topologyMode === mode}
                              data-testid={`topology-mode-${mode}`}
                              onClick={() => setTopologyMode(mode)}
                              className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold shadow-sm ${
                                topologyMode === mode
                                  ? "bg-[var(--color-duo-blue)] text-white"
                                  : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {topologyMode === "one_to_many" && (
                          <label className="mt-2 flex items-center gap-2 text-xs font-medium text-[var(--color-duo-eel)]">
                            招募服务方人数
                            <input type="number" min={1} max={20} data-testid="topology-provider-slots" aria-label="服务方席位数" className="min-h-[44px] w-20 rounded-lg border border-[var(--color-duo-swan)] bg-white px-2 py-1 text-base" value={providerSlotsDraft} onChange={(e) => setProviderSlotsDraft(e.target.value)} />
                            <span className="text-[var(--color-duo-hare)]">每位独立占席、各算各钱</span>
                          </label>
                        )}
                        {topologyMode === "buddy_meetup" && (
                          <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]" data-testid="buddy-mode-note">
                            0% 佣金互助搭子局：仅收 ¥1~¥5 防放鸽子守约金（碰面签到全额退回）；免费额度有限、超额缴 ¥1 诚意金；禁发公众号/楼盘/引流广告。
                          </p>
                        )}
                      </div>
                    )}
                  </div>)}
                  {isRepairishDraft && (
                    <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3" data-testid="material-mode-picker">
                      <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-duo-eel)]"><Hammer className="size-4" aria-hidden="true" />材料模式（维修/安装类必选，写入合同）</p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label="材料模式">
                        {(
                          [
                            ["labor_only", "纯人工 · 自备材料"],
                            ["all_inclusive", "一口价包工包料"],
                            ["inspect_first", "先检测定损"],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            role="radio"
                            aria-checked={materialMode === mode}
                            data-testid={`material-mode-${mode}`}
                            onClick={() => setMaterialMode(mode)}
                            className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold shadow-sm ${
                              materialMode === mode
                                ? "bg-[var(--color-duo-blue)] text-white"
                                : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">
                        {materialMode === "labor_only" && "自备配件错漏无法装时，仍按约付基础空跑/检测费。"}
                        {materialMode === "all_inclusive" && "约定范围内工时与材料一口价；超约补充项目须先确认再施工。"}
                        {materialMode === "inspect_first" && "先上门检测定损：继续修检测费抵扣，不修仅结检测费。"}
                      </p>
                      {(materialMode === "inspect_first" || materialMode === "labor_only") && (
                        <label className="mt-1.5 flex items-center gap-2 text-xs font-medium text-[var(--color-duo-eel)]">
                          预设上门检测费（元）
                          <input
                            type="number"
                            min={0}
                            inputMode="decimal"
                            data-testid="inspection-fee-input"
                            aria-label="上门检测费"
                            className="min-h-[44px] w-24 rounded-lg border border-[var(--color-duo-swan)] bg-white px-2 py-1 text-base"
                            value={inspectionFeeDraft}
                            onChange={(e) => setInspectionFeeDraft(e.target.value)}
                          />
                        </label>
                      )}
                    </div>
                  )}
                  <CabinRetentionControls
                    rebookTarget={rebookTarget}
                    onClearRebookTarget={() => setRebookTarget(null)}
                    preAuthorized={preAuthorized}
                    onPreAuthorizedChange={setPreAuthorized}
                    quoteMode={quoteMode}
                    recurringOn={recurringOn}
                    onRecurringOnChange={setRecurringOn}
                    recurringFreq={recurringFreq}
                    onRecurringFreqChange={setRecurringFreq}
                    recurringCycles={recurringCycles}
                    onRecurringCyclesChange={setRecurringCycles}
                    preauthConfirmOpen={preauthConfirmOpen}
                    onPreauthConfirmCancel={() => setPreauthConfirmOpen(false)}
                    onPreauthConfirm={() => {
                      setPreauthConfirmOpen(false);
                      preauthConfirmedRef.current = true;
                      void handleConfirmPublish();
                    }}
                  />
                  {advancedSlot}
                </div>
              )}
            </div>
          }
        />
      </div>
      )}

      {showPublishedCard && (
        <div
          className="duo-rise rounded-3xl bg-[var(--color-duo-blue-mist)] px-4 py-4 text-sm leading-6 text-[var(--color-duo-blue-ink)] lg:col-span-2"
          data-testid="published-card"
          role="status"
        >
          <p className="font-bold">✅ 已成功发布！</p>
          <p className="mt-1">可在「我的订单」查看这笔需求，或直接开始下一单。</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="published-view-btn"
              onClick={() => {
                // 22A 发布直达：订单已剥离至 /workspace/orders，带 highlight 深链定位高亮
                window.location.href = publishedDemandId
                  ? `/workspace/orders?highlight=${encodeURIComponent(publishedDemandId)}`
                  : "/workspace/orders";
              }}
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm"
            >
              {publishedQuoteMode === "B" ? "立即查看这笔需求 · 待收报价 →" : "立即查看这笔需求 →"}
            </button>
            <button
              type="button"
              data-testid="published-new-btn"
              onClick={resetCabin}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm"
            >
              发新需求
            </button>
          </div>
        </div>
      )}

      {/* 22A 成功只留 published-card 一处；此处仅失败时展示错误提示 */}
      {publishMsg && !publishMsg.ok && (
        <div
          className="rounded-3xl bg-red-50 px-4 py-3 text-sm text-red-700 lg:col-span-2"
          role="status"
        >
          {publishMsg.message}
          {!publishMsg.ok && publishMsg.code === "VERIFICATION_REQUIRED" && (
            <>
              {" "}
              <Link
                href={`/verification?next=${encodeURIComponent(
                  typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/",
                )}`}
                className="font-medium underline"
              >
                去完成实名认证 →
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
