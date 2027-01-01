/** 全站重整第 6 批自 ContractWorkspace 抽出的动作层（付款/交验/放款/协商/评价/SOS/二次确认发起器）。 */
import type { Dispatch, SetStateAction } from "react";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import { WebGeoSrc } from "@/adapters/geo/geoAdapter";
import { snapshotGeoTrail } from "@/adapters/device/geo-tracker";
import { audioVaultCount } from "@/adapters/device/audio-recorder";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";
import type { ContractConfirmState, ContractRow, FeeWaiverPreviewState, InspectHint, MilestoneRow, TermsShape } from "./contract-workspace-shared";

export interface ContractActionsInput {
  contractId: string;
  contract: ContractRow | null;
  terms: TermsShape;
  demandTitle: string;
  amountLabel: string;
  isCustomer: boolean;
  isProvider: boolean;
  isMockPay: boolean;
  payConfigMissing: boolean;
  isEldercare: boolean;
  nextStatus: string | undefined;
  elderHealth: { confirmed: boolean; photoUrl: string | null };
  arrivalCodeInput: string;
  milestones: MilestoneRow[];
  submitNotes: Record<string, string>;
  proofImages: Record<string, string[]>;
  cleanupConfirmed: Record<string, boolean>;
  revisionTarget: MilestoneRow | null;
  revisionText: string;
  setRevisionBusy: Dispatch<SetStateAction<boolean>>;
  setRevisionTarget: Dispatch<SetStateAction<MilestoneRow | null>>;
  setRevisionText: Dispatch<SetStateAction<string>>;
  setFulfillErrs: Dispatch<SetStateAction<Record<string, string>>>;
  setProofImages: Dispatch<SetStateAction<Record<string, string[]>>>;
  setInspectBusyId: Dispatch<SetStateAction<string>>;
  setInspectResults: Dispatch<SetStateAction<Record<string, InspectHint>>>;
  feeWaiverOn: boolean;
  feeWaiverPreview: FeeWaiverPreviewState | null;
  setFeeWaiverOn: Dispatch<SetStateAction<boolean>>;
  cancelWaiverOn: boolean;
  setCancelWaiverOn: Dispatch<SetStateAction<boolean>>;
  payChannels: Array<{ channel: string; label: string }>;
  setPayChannels: Dispatch<SetStateAction<Array<{ channel: string; label: string }>>>;
  setConfirmState: Dispatch<SetStateAction<ContractConfirmState | null>>;
  setErr: Dispatch<SetStateAction<string>>;
  setBusy: Dispatch<SetStateAction<string>>;
  setSosSent: Dispatch<SetStateAction<boolean>>;
  setSosCardText: Dispatch<SetStateAction<string | null>>;
  demandProtocolId: string | null;
  myRating: number;
  reviewDims: { punctuality: number | null; professionalism: number | null; cleanliness: number | null };
  myComment: string;
  myPrivateNote: string;
  setMyPrivateNote: Dispatch<SetStateAction<string>>;
  setReviewUnlockAt: Dispatch<SetStateAction<string | null>>;
  setReviewCooldown: Dispatch<SetStateAction<boolean>>;
  negAmount: string;
  negStartsAt: string;
  negNotes: string;
  negReason: string;
  negStages: Array<{ title: string; weightPct: number; acceptance: string }>;
  setNegAmount: Dispatch<SetStateAction<string>>;
  setNegStartsAt: Dispatch<SetStateAction<string>>;
  setNegNotes: Dispatch<SetStateAction<string>>;
  setNegReason: Dispatch<SetStateAction<string>>;
  setNegStages: Dispatch<SetStateAction<Array<{ title: string; weightPct: number; acceptance: string }>>>;
  setNegErr: Dispatch<SetStateAction<string>>;
  setShowNegotiate: Dispatch<SetStateAction<boolean>>;
  setPolishMsg: Dispatch<SetStateAction<string>>;
  setPolishBusy: Dispatch<SetStateAction<boolean>>;
  loadAll: () => Promise<void>;
}

export function useContractActions(input: ContractActionsInput) {
  const { contractId, contract, terms, demandTitle, amountLabel, isCustomer, isMockPay, payConfigMissing, isEldercare, nextStatus, elderHealth, arrivalCodeInput, milestones, submitNotes, proofImages, cleanupConfirmed, revisionTarget, revisionText, setRevisionBusy, setRevisionTarget, setRevisionText, setFulfillErrs, setProofImages, setInspectBusyId, setInspectResults, feeWaiverOn, feeWaiverPreview, setFeeWaiverOn, cancelWaiverOn, setCancelWaiverOn, payChannels, setPayChannels, setConfirmState, setErr, setBusy, setSosSent, setSosCardText, demandProtocolId, myRating, reviewDims, myComment, myPrivateNote, setMyPrivateNote, setReviewUnlockAt, setReviewCooldown, negAmount, negStartsAt, negNotes, negReason, negStages, setNegAmount, setNegStartsAt, setNegNotes, setNegReason, setNegStages, setNegErr, setShowNegotiate, setPolishMsg, setPolishBusy, loadAll } = input;

  const act = async (label: string, fn: () => Promise<{ ok: boolean; msg: string }>) => {
    setBusy(label);
    setErr("");
    try {
      const r = await fn();
      if (!r.ok) setErr(r.msg);
    } catch {
      setErr("请求失败，请稍后再试。");
    } finally {
      setBusy("");
      await loadAll();
    }
  };

  const postJson = async (path: string, body: unknown, method: string = "POST") => {
    const res = await fetch(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string; reason?: string; detail?: string; code?: string; unlockAt?: string };
    return { ok: res.ok, status: res.status, json: j };
  };

  // 批12 行前改期：发起 / 响应（同意经 ConfirmDialog 二次确认在渲染处触发；面板 UI 已抽至 ContractReschedulePanel）
  const submitReschedule = async (atLocal: string, reasonText: string, useWaiverCard?: boolean): Promise<boolean> => {
    let succeeded = false;
    await act("reschedule", async () => {
      if (!atLocal) return { ok: false, msg: "请选择新的约定时间。" };
      if (!reasonText.trim()) return { ok: false, msg: "请填写改期原因，方便对方理解。" };
      const r = await postJson(`/api/contracts/${contractId}/reschedule`, {
        newStartsAt: new Date(atLocal).toISOString(),
        reason: reasonText.trim(),
        ...(useWaiverCard !== undefined ? { useWaiverCard } : {}),
      });
      if (!r.ok) return { ok: false, msg: (r.json as { error?: string }).error || "改期申请失败，请稍后重试。" };
      succeeded = true;
      return { ok: true, msg: "" };
    });
    return succeeded;
  };
  const respondReschedule = (action: "agree" | "reject") =>
    act(`reschedule-${action}`, async () => {
      const r = await postJson(`/api/contracts/${contractId}/reschedule/respond`, { action });
      if (!r.ok) return { ok: false, msg: (r.json as { error?: string }).error || "响应失败，请稍后重试。" };
      return { ok: true, msg: "" };
    });

  const openNegotiate = () => {
    setNegAmount(String(terms.amountYuan ?? contract?.amount ?? ""));
    setNegStartsAt("");
    setNegNotes("");
    setNegReason("");
    setNegStages(
      (terms.stages ?? []).map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance })),
    );
    setShowNegotiate(true);
  };

  const submitNegotiate = () => {
    // 8A 就地校验：按钮旁红字，不再搬去页首红框。
    const sum = negStages.reduce((s, x) => s + (Number(x.weightPct) || 0), 0);
    if (negStages.length > 0 && sum !== 100) {
      setNegErr(`分期权重合计是 ${sum}，须等于 100，请调整后再提交。`);
      return Promise.resolve();
    }
    // 12 批三级合规：协商文本仅 违法红线前端先拦（偏好放行）；服务端落库再验一层。
    if (checkTextsCompliance([negNotes, negReason, ...negStages.flatMap((s) => [s.title, s.acceptance])]).tier === "hard") {
      setNegErr(COMPLIANCE_MESSAGE);
      return Promise.resolve();
    }
    setNegErr("");
    return act("negotiate", async () => {
      const body: Record<string, unknown> = { reason: negReason || undefined };
      if (negAmount) body.amount = Number(negAmount);
      if (negStartsAt) body.startsAt = new Date(negStartsAt).toISOString();
      if (negNotes) body.customNotes = negNotes;
      if (negStages.length > 0) body.stages = negStages;
      const r = await postJson(`/api/contracts/${contractId}/negotiate`, body);
      if (!r.ok) {
        setNegErr(`提交失败：${r.json.reason || r.json.message || r.json.error || `状态码 ${r.status}`}`);
        return { ok: true, msg: "" };
      }
      setShowNegotiate(false);
      // 模块3：提交成功立即重拉（不只等 Realtime），确保红绿对比与折叠全文即刻同步新条款
      await loadAll();
      return { ok: true, msg: "" };
    });
  };

  // 5A 一句话润色：把口语/语音转文字的大白话补充约定润色为规范条款（失败不阻断手填提交）。
  // 6 批结构化回填：AI 解析出新金额/时间/分期/条款/理由后自动填表（人核对后才点提交；失败走原文）。
  const polishNotes = async () => {
    const draft = negNotes.trim() || negReason.trim();
    setPolishMsg("");
    if (!draft) {
      setPolishMsg("先写一句大白话想法（或用语音转文字填入），再点 AI 润色。");
      return;
    }
    setPolishBusy(true);
    try {
      const r = await postJson("/api/haggle/polish", {
        draft,
        structuredDraft: true,
        priceYuan: terms.amountYuan ?? contract?.amount ?? undefined,
      });
      const j = r.json as {
        polished?: string;
        structured?: {
          amountYuan?: number;
          startsAtISO?: string;
          timeText?: string;
          stages?: Array<{ title: string; weightPct: number; acceptance: string }>;
          notes?: string;
          reason?: string;
        } | null;
      };
      const polished = j.polished?.trim();
      const st = j.structured ?? null;
      if (r.ok && (polished || st)) {
        const filled: string[] = [];
        if (st?.notes?.trim()) {
          setNegNotes(st.notes.trim());
          filled.push("条款");
        } else if (polished) {
          setNegNotes(polished);
          filled.push("条款");
        }
        if (st?.amountYuan) {
          setNegAmount(String(st.amountYuan));
          filled.push("金额");
        }
        if (st?.stages && st.stages.length > 0) {
          setNegStages(st.stages.map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance })));
          filled.push("分期");
        }
        if (st?.reason?.trim()) {
          setNegReason(st.reason.trim());
          filled.push("理由");
        }
        if (st?.startsAtISO) {
          const d = new Date(st.startsAtISO);
          if (!Number.isNaN(d.getTime())) {
            const p2 = (n: number) => String(n).padStart(2, "0");
            setNegStartsAt(
              `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`,
            );
            filled.push("时间");
          }
        } else if (st?.timeText?.trim()) {
          filled.push(`时间说法「${st.timeText.trim()}」请在时间框手动确认`);
        }
        setPolishMsg(
          filled.length > 0
            ? `AI 已自动填好${filled.join("、")}，请核对后提交修改（不对可直接改）。`
            : "AI 已润色为规范条款，可继续编辑后提交修改。",
        );
      } else {
        setPolishMsg("AI 润色暂时不可用，可直接用原文提交修改。");
      }
    } catch {
      setPolishMsg("AI 润色请求失败，可直接用原文提交修改。");
    } finally {
      setPolishBusy(false);
    }
  };

  const doConfirm = (action: "confirm" | "reject" | "keep") =>
    act(action, async () => {
      const r = await postJson(`/api/contracts/${contractId}/confirm`, { action });
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `操作失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const doPay = () =>
    act("pay", async () => {
      // 8B 实测揪出：不显式传通道时服务端默认走 PAYMENT_CHANNEL 环境（本地为 wechat），
      // 返回 200 预支付参数却不推进平台暂存——按钮显示「模拟付款到平台暂存」但点了没反应。显式对齐 UI 通道。
      const ch =
        process.env.NEXT_PUBLIC_PAYMENT_CHANNEL ||
        (process.env.NODE_ENV !== "production" ? "mock" : "");
      const r = await postJson("/api/payment/create", {
        contractId,
        channel: ch,
        // 批20 D：未勾选免服务费券时落 opt-out 意向（结算跳过券消费）；勾选零回归旧体
        ...(feeWaiverOn ? {} : { feeWaiverOptOut: true }),
      });
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `付款失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const doDevExpire = () =>
    act("dev-expire", async () => {
      const r = await postJson(`/api/contracts/${contractId}/dev-expire`, {});
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `测试过期失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const advance = (nextStatus: string) =>
    act(`advance-${nextStatus}`, async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      const body: Record<string, unknown> = { nextStatus };
      // 模块5 到场核验：ARRIVED 附当前定位；STARTED 附到场确认码（无则靠客户确认/近距定位门禁）
      if (nextStatus === "ARRIVED") {
        const p = await new WebGeoSrc().current().catch(() => null);
        if (p) { body.latitude = p.lat; body.longitude = p.lng; if (typeof p.accuracy === "number" && Number.isFinite(p.accuracy)) body.accuracy = p.accuracy; }
      }
      if (nextStatus === "ARRIVED" && isEldercare) { body.eldercareHealthConfirmed = elderHealth.confirmed; if (elderHealth.photoUrl) body.eldercareArrivalPhotoUrl = elderHealth.photoUrl; }
      if (nextStatus === "STARTED" && arrivalCodeInput.trim()) body.arrivalCode = arrivalCodeInput.trim();
      const r = await postJson(`/api/demands/${contract.demand_id}/status`, body, "PATCH");
      if (r.ok && nextStatus === "ARRIVED") await loadAll();
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `推进失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 8A 单轨交验：凭证规则全站唯一——照片每张算 1 条、文字说明算 1 条，至少 2 条；
  // 最后一期交验同时完成「申报完工」；无分期行整单合同走合成整单行（C2 消灭死路）。
  const submitMilestone = (row: MilestoneRow) => {
    const note = (submitNotes[row.id] ?? "").trim();
    const imgs = proofImages[row.id] ?? [];
    const proofCount = imgs.length + (note ? 1 : 0);
    if (proofCount < 2) {
      setFulfillErrs((prev) => ({
        ...prev,
        [row.id]: `还差凭证：至少需要 2 条（照片每张算 1 条、文字说明算 1 条），现在只有 ${proofCount} 条，请再补一张照片或写一句交付说明。`,
      }));
      return Promise.resolve();
    }
    setFulfillErrs((prev) => {
      const next = { ...prev };
      delete next[row.id];
      return next;
    });
    return act(`submit-${row.id}`, async () => {
      const isSynthetic = row.id === "__single__";
      const maxStep = milestones.reduce((mx, x) => Math.max(mx, x.step_number), 1);
      const isLast = isSynthetic || row.step_number === maxStep;
      if (isLast && nextStatus === "COMPLETED" && contract?.demand_id) {
        const urls = [...imgs, ...(note ? [note] : [])];
        const advRes = await postJson(
          `/api/demands/${contract.demand_id}/status`,
          { nextStatus: "COMPLETED", imageUrls: urls },
          "PATCH",
        );
        if (!advRes.ok) {
          setFulfillErrs((prev) => ({
            ...prev,
            [row.id]: `申报完工失败：${advRes.json.message || advRes.json.error || `状态码 ${advRes.status}`}`,
          }));
          return { ok: true, msg: "" };
        }
      }
      // 交付说明 + 真图先存证（服务端逐图真 SHA-256 并有界存图），失败不阻断交验
      await fetch("/api/provider/upload-proof", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contractId,
          imageData: note || `第${row.step_number}期完工照片×${imgs.length}`,
          description: `第${row.step_number}期交付：${row.title}${cleanupConfirmed[row.id] ? "（现场收尾整洁已恢复原貌）" : ""}`,
          milestoneId: isSynthetic ? undefined : row.id,
          images: imgs,
        }),
      }).catch(() => {});
      if (isSynthetic) return { ok: true, msg: "" };
      const r = await postJson(`/api/milestones/${row.id}/submit`, {});
      if (!r.ok) {
        setFulfillErrs((prev) => ({
          ...prev,
          [row.id]: `交验失败：${r.json.message || r.json.error || `状态码 ${r.status}`}`,
        }));
        return { ok: true, msg: "" };
      }
      return { ok: true, msg: "" };
    });
  };

  // 7B 交验选图：压缩后按期分存（≤3 张），缩略图可逐张移除。
  const pickProofImages = async (rowId: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    const picked: string[] = [];
    for (const f of Array.from(files).slice(0, 3)) {
      if (!f.type.startsWith("image/")) continue;
      const url = await downscalePhotoToDataUrl(f);
      if (url) picked.push(url);
    }
    if (picked.length > 0) {
      setProofImages((prev) => ({ ...prev, [rowId]: [...(prev[rowId] ?? []), ...picked].slice(0, 3) }));
    }
  };

  // 模块5 退回整改提交（下单人对已交验期填写意见 → 回待重交并清倒计时）
  const submitRevision = async () => {
    if (!revisionTarget) return;
    if (!revisionText.trim()) {
      setErr("请填写具体修改意见");
      return;
    }
    setRevisionBusy(true);
    try {
      const r = await postJson(`/api/contracts/${contractId}/milestones/${revisionTarget.id}/revision`, { comment: revisionText.trim() });
      if (!r.ok) {
        setErr(`退回失败：${r.json.message || r.json.error || `状态码 ${r.status}`}`);
        return;
      }
      setRevisionTarget(null);
      setRevisionText("");
      await loadAll();
    } catch {
      setErr("退回失败：网络异常，请稍后再试");
    } finally {
      setRevisionBusy(false);
    }
  };

  const releaseMilestone = (row: MilestoneRow) =>
    act(`release-${row.id}`, async () => {
      if (row.id === "__single__") {
        const r = await postJson(`/api/contracts/${contractId}/release-single`, {});
        return r.ok
          ? { ok: true, msg: "" }
          : { ok: false, msg: `整单放款失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
      }
      const r = await postJson(`/api/milestones/${row.id}/release`, {});
      return r.ok ? { ok: true, msg: "" } : { ok: false, msg: `放款失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 6 批 AI 视觉初检：只读参考（绝不自动放款），失败温柔降级，不影响确认放款主链。
  const inspectMilestone = async (row: MilestoneRow) => {
    setInspectBusyId(row.id);
    try {
      // 模块10 交验前预检复用同一接口：带上待传照片与说明（未提交也可检；买家侧无本地图时回落存证）
      const r = await postJson(`/api/contracts/${contractId}/inspect-proof`, {
        milestoneId: row.id.startsWith("__") ? undefined : row.id,
        images: (proofImages[row.id] ?? []).slice(0, 3),
        description: submitNotes[row.id] ?? "",
      });
      if (r.ok) {
        setInspectResults((prev) => ({ ...prev, [row.id]: r.json as InspectHint }));
      } else {
        setInspectResults((prev) => ({
          ...prev,
          [row.id]: {
            degraded: true,
            verdictHint: "AI 初检请求失败",
            riskPoints: [String(r.json.message || r.json.error || "请稍后重试，或直接按验收标准核对凭证")],
          },
        }));
      }
    } catch {
      setInspectResults((prev) => ({
        ...prev,
        [row.id]: { degraded: true, verdictHint: "AI 初检请求失败", riskPoints: ["网络异常，请直接按验收标准核对凭证"] },
      }));
    } finally {
      setInspectBusyId("");
    }
  };

  const cancelDemand = () =>
    act("cancel-demand", async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      const r = await postJson(`/api/demands/${contract.demand_id}/cancel`, { useWaiverCard: cancelWaiverOn });
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `取消失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const submitReview = () =>
    act("review", async () => {
      const r = await postJson(`/api/contracts/${contractId}/review`, {
        rating: myRating,
        ...(reviewDims.punctuality != null ? { ratingPunctuality: reviewDims.punctuality } : {}),
        ...(reviewDims.professionalism != null ? { ratingProfessionalism: reviewDims.professionalism } : {}),
        ...(reviewDims.cleanliness != null ? { ratingCleanliness: reviewDims.cleanliness } : {}),
        comment: myComment || undefined,
        // 批15 私密安全/体验反馈：仅平台风控可见，绝不对外展示
        privateFeedback: myPrivateNote.trim() || undefined,
      });
      if (r.ok) {
        setMyPrivateNote("");
        await loadAll();
      } else if (r.json?.code === "REVIEW_COOLDOWN" && typeof r.json?.unlockAt === "string") {
        // 批19A：冷静期被服务端挡下 → 立刻渲染挡箭牌卡片（解锁时刻 HH:mm）
        setReviewUnlockAt(r.json.unlockAt);
        setReviewCooldown(true);
      }
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `评价失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 4A 二次确认发起器：不可逆动作先弹站内确认（含金额与后果复述），确认后才真正执行。
  const askPay = () => {
    // 模块4 收银台透明：费用明细（合同价即实付、无附加费）+ 三大平台保障承诺 + 截止时间 + 可用通道
    void fetch("/api/payment/channels")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.channels) setPayChannels(j.channels);
      })
      .catch(() => {});
    setConfirmState({
      title: "付款到平台安全暂存",
      body: (
        <div className="space-y-1.5 text-sm leading-6">
          <p>
            合同《{terms.title || demandTitle || "服务订单"}》全款{" "}
            <span className="font-bold text-[var(--color-duo-eel)]">¥{amountLabel}</span>
          </p>
          <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-[var(--color-duo-blue-ink)]">
            费用明细：合同全款 ¥{amountLabel} · 无平台附加费（所见即所得，平台抽佣只在验收结算分配环节处理）
          </p>
          {feeWaiverPreview?.available && (
            <label className="flex min-h-[44px] items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-amber-900" data-testid="cashier-fee-waiver-row">
              <input
                type="checkbox"
                data-testid="cashier-fee-waiver-checkbox"
                className="size-5 shrink-0 accent-amber-500"
                checked={feeWaiverOn}
                onChange={(e) => setFeeWaiverOn(e.target.checked)}
              />
              <span>
                使用比例免服务费券（免 {feeWaiverPreview.discountPct ?? 0}% 平台服务费
                {feeWaiverPreview.estimatedDiscountYuan != null ? `，预计减免 ¥${feeWaiverPreview.estimatedDiscountYuan}` : ""}）
                <span className="block text-xs">平台补贴，不扣服务方工钱；勾选后结算时自动抵扣。</span>
              </span>
            </label>
          )}
          {feeWaiverPreview?.isDirectContract && (
            <p className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-[var(--color-duo-wolf)]" data-testid="cashier-direct-note">
              本单为自带关系直签平台暂存（固定 {Math.round(DEFAULT_COMMISSION_POLICY.directRate * 100)}%）：不叠加任何平台补贴券，会员减免不适用。
            </p>
          )}
          <ul className="list-disc pl-5 text-[var(--color-duo-eel)]">
            <li>全款锁存平台保障账户，服务方单独不可支取</li>
            <li>验收确认后才逐期放款，未达标款项不会自动打给服务方</li>
            <li>未服务按合同退款规则原路退回（取消/争议退款均生成退款流水可查）</li>
          </ul>
          {contract?.payment_deadline && (
            <p>请在 <b>{new Date(contract.payment_deadline).toLocaleString("zh-CN", { hour12: false })}</b> 前完成付款，超时合同将自动作废并释放需求。</p>
          )}
          {payChannels.length > 0 && (
            <p className="text-xs text-[var(--color-duo-wolf)]">当前可用通道：{payChannels.map((c) => c.label).join(" / ")}</p>
          )}
          {isMockPay && <p className="text-amber-700">当前为本地测试通道（模拟付款到平台暂存），不会真实扣款。</p>}
          {payConfigMissing && <p className="text-amber-700">正式支付通道尚未配置，请联系平台完成配置后再付款。</p>}
        </div>
      ),
      confirmLabel: isMockPay ? "确认模拟付款到平台暂存付款" : "确认全款付款到平台安全暂存",
      action: () => void doPay(),
    });
  };

  const askRelease = (m: MilestoneRow) =>
    setConfirmState({
      title: `确认验收并放款第${m.step_number}期`,
      body: (
        <div className="space-y-1">
          <p>
            本期《{m.title}》放款 <span className="font-bold text-[var(--color-duo-eel)]">¥{m.amount}</span>
          </p>
          <p>放款后款项不可撤回，请确认本期服务已按约定交付验收。</p>
        </div>
      ),
      confirmLabel: "确认验收并放款",
      action: () => void releaseMilestone(m),
    });

  const askReject = () =>
    setConfirmState({
      title: "拒绝修改并退回大厅",
      danger: true,
      body: "拒绝后本合同将作废，需求重新回到大厅等待其他服务方接单。若只是金额不合意，也可以选择「保持原约」继续原条款。",
      confirmLabel: "确认拒绝并退回大厅",
      action: () => void doConfirm("reject"),
    });

  const askCancel = () =>
    setConfirmState({
      title: "按统一规则取消需求",
      danger: true,
      body: (
        <div className="space-y-2">
          <p>取消后将按平台统一规则计算费用归属并结束本次委托，操作确认后立即生效。</p>
          {feeWaiverPreview?.waiverCardAvailable && (
            <label className="flex min-h-[44px] items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-amber-900" data-testid="cancel-waiver-row">
              <input
                type="checkbox"
                data-testid="cancel-waiver-checkbox"
                className="size-5 shrink-0 accent-amber-500"
                checked={cancelWaiverOn}
                onChange={(e) => setCancelWaiverOn(e.target.checked)}
              />
              使用 1 张改期/违约豁免卡，免除本次取消违约金
            </label>
          )}
        </div>
      ),
      confirmLabel: "确认取消",
      action: () => void cancelDemand(),
    });

  // 模块3 服务方待付款撤单：作废未付合同 + 释放需求回大厅（信用记一次违约）
  const doWithdraw = async () => {
    if (!contract?.demand_id) return;
    try {
      const r = await fetch(`/api/demands/${contract.demand_id}/unassign`, { method: "POST" });
      const j = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!r.ok) {
        setErr(j.message || j.error || "撤回失败，请稍后再试");
        return;
      }
      window.location.assign("/");
    } catch {
      setErr("撤回失败：网络异常，请稍后再试");
    }
  };

  const askWithdraw = () =>
    setConfirmState({
      title: "撤回接单",
      danger: true,
      body: (
        <div className="space-y-1.5">
          <p>确认撤回本单接单？未付款合同将作废，需求释放回大厅由其他师傅接单。</p>
          <p>撤回会按平台规则记一次服务方违约（信用分与限单将受影响），操作确认后立即生效。</p>
        </div>
      ),
      confirmLabel: "确认撤回接单",
      action: () => void doWithdraw(),
    });

  // 模块5 客户确认到达（旧页双确认接回新合同页，幂等）
  const doConfirmArrival = () =>
    act("confirm-arrival", async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      const r = await postJson(`/api/demands/${contract.demand_id}/confirm-arrival`, {});
      if (r.ok) await loadAll();
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `确认失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 批15 拉黑对方：二次确认后即时互锁（门牌隐藏 + 聊天锁死 + 匹配屏蔽）
  const askBlockOther = () => {
    const otherId = isCustomer ? contract?.provider_id : contract?.customer_id;
    if (!otherId) return;
    setConfirmState({
      title: "拉黑对方？",
      danger: true,
      body: "拉黑后将立即互锁：精确门牌隐藏、聊天关闭、以后不再互相匹配/接单/报价。历史合同与证据仍保留备查。确认拉黑吗？",
      confirmLabel: "确认拉黑",
      action: () => {
        void (async () => {
          const r = await fetch("/api/blocks", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ blockedId: otherId }),
          }).catch(() => null);
          if (r?.ok) await loadAll();
        })();
      },
    });
  };

  // 4B 原生安全守护 SOS：真实 /api/sos/trigger（冻结订单 + 值班报警 + 证据锚点），确认后发送。
  // 批15：silent=true 为隐蔽静默 SOS（长按 3 秒触发，不弹确认窗，界面保持平静）
  const doSos = (silentMode = false) =>
    act("sos", async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      // 模块5 真实快照：当前定位 + 守护轨迹尾点 + 录音存证摘要（不再对 {0,0} 算空哈希）
      const geo = await new WebGeoSrc().current().catch(() => null);
      const trail = snapshotGeoTrail();
      const r = await postJson("/api/sos/trigger", {
        protocolId: demandProtocolId || undefined,
        waveId: contract.demand_id,
        note: "合同服务紧急求助（合同页安全守护区）",
        silent: silentMode,
        level: 3,
        latitude: geo?.lat,
        longitude: geo?.lng,
        snapshot: {
          snapshotId: `cw-${Date.now()}`,
          level: 3,
          timestamp: Date.now(),
          trajectoryPayload: { pointCount: trail.length, points: trail.slice(-10) },
          audioEvidenceSummary: { chunkCount: audioVaultCount() },
        },
      });
      if (r.ok) {
        setSosSent(true);
        const notice = (r.json as { contactNotice?: { cardText?: string } | null }).contactNotice;
        if (notice?.cardText) setSosCardText(notice.cardText);
      }
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `SOS 发送失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });
  const askSos = () =>
    setConfirmState({
      title: "紧急 SOS 求助",
      danger: true,
      body: "确认触发吗？平台值班将立即收到报警，相关订单会被冻结并留存证据。请在确保自身安全的前提下操作。",
      confirmLabel: "确认发送 SOS",
      action: () => void doSos(),
    });
  return { act, postJson, submitReschedule, respondReschedule, openNegotiate, submitNegotiate, polishNotes, doConfirm, doPay, doDevExpire, advance, submitMilestone, pickProofImages, submitRevision, releaseMilestone, inspectMilestone, cancelDemand, submitReview, askPay, askRelease, askReject, askCancel, doWithdraw, askWithdraw, doConfirmArrival, askBlockOther, doSos, askSos };
}
