"use client";

/**
 * 全站重整第2B批：现场勘验补充项目区（自 ContractWorkspace 原位抽离，testid/文案锚点逐字保留）。
 * 两步独立状态机：pending（买家三路处置）→ accepted_unpaid（待补款）→ accepted_paid（真实支付确认后）。
 * 同意只翻状态不宣称已付款；accepted_unpaid 卡片渲染「去支付补充费用 ¥X」，
 * 本人或同家庭户主/payer_admin（代付资格经 proxy-pay 预读）均可调起真实支付（payment/create 增项分支）。
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Camera, Receipt, Wrench } from "lucide-react";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import { resolveProxyPayChannel } from "./FamilyProxyPayBanner";

export interface AddendumConfirmRequest {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  action: () => void;
}

const inputCls =
  "w-full rounded-lg border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none";

export default function ContractAddendumPanel(props: {
  contractId: string;
  fundStatus: string;
  isProvider: boolean;
  isCustomer: boolean;
  materialMode?: string | null;
  inspectionFeeYuan?: number | null;
  contractAmount: number;
  onConfirmRequest: (req: AddendumConfirmRequest) => void;
  onChanged: () => void | Promise<void>;
}) {
  const { contractId, fundStatus, isProvider, isCustomer, materialMode, inspectionFeeYuan, contractAmount, onConfirmRequest, onChanged } = props;
  const [addendums, setAddendums] = useState<Array<Record<string, unknown>>>([]);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [addLabor, setAddLabor] = useState("");
  const [addMaterial, setAddMaterial] = useState("");
  const [addReason, setAddReason] = useState("");
  const [addDamagePhotos, setAddDamagePhotos] = useState<string[]>([]);
  const [addReceiptPhotos, setAddReceiptPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [proxyEligible, setProxyEligible] = useState<Record<string, boolean>>({});

  const loadList = useCallback(async () => {
    try {
      const r = await fetch(`/api/contracts/${contractId}/addendums`);
      if (!r.ok) {
        setAllowed(false);
        return;
      }
      const j = (await r.json().catch(() => null)) as { addendums?: Array<Record<string, unknown>> } | null;
      setAllowed(true);
      if (Array.isArray(j?.addendums)) setAddendums(j.addendums);
    } catch {
      setAllowed(false);
    }
  }, [contractId]);

  useEffect(() => {
    if (!contractId) return;
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/addendums`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { addendums?: Array<Record<string, unknown>> } | null) => {
        if (cancelled) return;
        if (!j) { setAllowed(false); return; }
        setAllowed(true);
        if (Array.isArray(j.addendums)) setAddendums(j.addendums);
      })
      .catch(() => { if (!cancelled) setAllowed(false); });
    return () => { cancelled = true; };
  }, [contractId]);

  // 非本人（家庭户主/payer_admin）逐单预读代付资格，决定「去支付」按钮是否渲染。
  useEffect(() => {
    if (isCustomer || allowed !== true) return;
    let cancelled = false;
    for (const a of addendums) {
      if (String(a.status ?? "") !== "accepted_unpaid") continue;
      const aid = String(a.id ?? "");
      if (!aid) continue;
      void fetch(`/api/contracts/${contractId}/proxy-pay?addendumId=${encodeURIComponent(aid)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { eligible?: boolean } | null) => {
          if (!cancelled && j?.eligible) setProxyEligible((prev) => (prev[aid] ? prev : { ...prev, [aid]: true }));
        })
        .catch(() => { /* 预读失败按不可代付隐藏按钮 */ });
    }
    return () => { cancelled = true; };
  }, [addendums, allowed, contractId, isCustomer]);

  const postJson = async (path: string, body: unknown) => {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    return { ok: res.ok, json: j };
  };

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    setErr("");
    setNotice("");
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
    } catch {
      setErr("请求失败，请稍后再试。");
    } finally {
      setBusy("");
      await loadList();
      await onChanged();
    }
  };

  const submitAddendum = () =>
    run("addendum-create", async () => {
      const r = await postJson(`/api/contracts/${contractId}/addendums`, {
        extraLaborYuan: Number(addLabor || 0),
        extraMaterialYuan: Number(addMaterial || 0),
        reason: addReason.trim(),
        damagePhotos: addDamagePhotos,
        receiptPhotos: addReceiptPhotos,
      });
      if (r.ok) {
        setAddLabor("");
        setAddMaterial("");
        setAddReason("");
        setAddDamagePhotos([]);
        setAddReceiptPhotos([]);
        return "补充项目申请已提交，等待买家确认。";
      }
      setErr(`补充项目发起失败：${r.json.message || r.json.error || "请稍后重试"}`);
      return "";
    });

  const respondAddendumAction = (addendumId: string, action: "accept" | "decline_inspection" | "reject") =>
    run(`addendum-respond-${addendumId}`, async () => {
      const r = await postJson(`/api/contracts/${contractId}/addendums/${addendumId}/respond`, { action });
      if (!r.ok) {
        setErr(`处置失败：${r.json.message || r.json.error || "请稍后重试"}`);
        return "";
      }
      return action === "accept"
        ? "已同意补充项目，请补足差额到平台暂存。"
        : action === "decline_inspection"
          ? "已仅结清检测费，余款原路退回。"
          : "已拒绝本次补充项目。";
    });

  const payAddendum = (addendumId: string) =>
    run(`addendum-pay-${addendumId}`, async () => {
      const r = await postJson("/api/payment/create", {
        contractId,
        addendumId,
        channel: resolveProxyPayChannel(process.env),
      });
      if (!r.ok) {
        setErr(`付款失败：${r.json.message || r.json.error || "请稍后重试"}`);
        return "";
      }
      const payUrl = (r.json as { payUrl?: unknown }).payUrl;
      if (typeof payUrl === "string" && payUrl) {
        window.location.href = payUrl;
        return "";
      }
      return "补充费用已付到平台暂存，合同金额已同步增加。";
    });

  if (fundStatus !== "HELD" || allowed !== true) return null;

  return (
    <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="addendum-section">
      <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Wrench className="size-4" aria-hidden="true" />现场勘验补充项目（材料/工时变更）</h3>
      {materialMode && (
        <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="addendum-material-mode-note">
          材料模式：
          {materialMode === "inspect_first"
            ? `先上门检测定损（预设检测费 ¥${inspectionFeeYuan ?? 0}，继续修抵扣、不修仅结检测费）`
            : materialMode === "labor_only"
              ? `纯人工安装 · 自备材料（配件错漏仍付基础检测费 ¥${inspectionFeeYuan ?? 0}）`
              : "一口价包工包料（超约补充项目须先确认）"}
        </p>
      )}
      {err && <p className="mt-2 text-sm text-red-700" role="alert">{err}</p>}
      {notice && <p className="mt-2 text-sm font-medium text-[var(--color-duo-green-ink)]">{notice}</p>}
      {addendums.map((a) => {
        const aid = String(a.id ?? "");
        const status = String(a.status ?? "");
        const total = Number(a.total_extra_yuan ?? 0);
        const aiCheck = (a.ai_price_check ?? null) as { verdict?: string; note?: string } | null;
        const damage = Array.isArray(a.damage_photos) ? (a.damage_photos as string[]) : [];
        return (
          <div key={aid} className="mt-3 rounded-2xl bg-[var(--color-duo-polar)] p-3" data-testid={`addendum-card-${aid}`}>
            <p className="text-sm font-bold text-[var(--color-duo-eel)]">
              补充项目 +¥{total}（工时 ¥{Number(a.extra_labor_yuan ?? 0)} + 材料 ¥{Number(a.extra_material_yuan ?? 0)}）
              <span className="ml-2 text-xs font-medium text-[var(--color-duo-blue-ink)]" data-testid={`addendum-status-${aid}`}>
                {status === "pending" ? "待买家确认" : status === "accepted_unpaid" ? "已同意，待补足平台暂存" : status === "accepted_paid" ? "已同意并补足平台暂存" : status === "declined_inspection_settled" ? "已仅结检测费结案" : "已被拒绝"}
              </span>
            </p>
            <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">{String(a.reason ?? "")}</p>
            {damage.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {damage.map((u, i) => (
                  // eslint-disable-next-line @next/next/no-img-element -- 故障实况照 dataURL
                  <img key={`dmg-${i}`} src={u} alt="故障/现场实况" className="h-16 w-16 rounded-lg border border-[var(--color-duo-swan)] object-cover" />
                ))}
              </div>
            )}
            {aiCheck?.note && (
              <p className="mt-1 text-xs text-[var(--color-duo-hare)]" data-testid={`addendum-ai-check-${aid}`}>
                小票初核：{aiCheck.note}
              </p>
            )}
            {isCustomer && status === "pending" && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid={`addendum-accept-${aid}`}
                  disabled={busy === `addendum-respond-${aid}`}
                  className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
                  onClick={() =>
                    onConfirmRequest({
                      title: "同意补充项目？",
                      body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">同意后请再补足差额 ¥{total} 到平台暂存，服务方继续服务。</p>,
                      confirmLabel: `同意补充项目 ¥${total}`,
                      action: () => void respondAddendumAction(aid, "accept"),
                    })
                  }
                >
                  ✓ 同意补充项目 ¥{total}
                </button>
                {materialMode === "inspect_first" && (
                  <button
                    type="button"
                    data-testid={`addendum-decline-inspection-${aid}`}
                    disabled={busy === `addendum-respond-${aid}`}
                    className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 hover:bg-red-50 active:scale-[0.98]"
                    onClick={() =>
                      onConfirmRequest({
                        title: "不修了，仅结清检测费？",
                        body: (
                          <p className="text-sm leading-6 text-[var(--color-duo-eel)]">
                            仅放款上门检测费 ¥{inspectionFeeYuan ?? 0} 给服务方，剩余已平台暂存金额 ¥{Math.max(0, contractAmount - Number(inspectionFeeYuan ?? 0))} 原路退回，本合同结案。
                          </p>
                        ),
                        confirmLabel: `仅结清检测费 ¥${inspectionFeeYuan ?? 0}`,
                        danger: true,
                        action: () => void respondAddendumAction(aid, "decline_inspection"),
                      })
                    }
                  >
                    不修了 · 仅结清上门检测费 ¥{inspectionFeeYuan ?? 0}，余款原路退回
                  </button>
                )}
                <button
                  type="button"
                  data-testid={`addendum-reject-${aid}`}
                  disabled={busy === `addendum-respond-${aid}`}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-medium text-[var(--color-duo-wolf)] active:scale-[0.98]"
                  onClick={() =>
                    onConfirmRequest({
                      title: "拒绝本次补充项目？",
                      body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">拒绝后按原约继续沟通；如需计较可带全套照片/小票发起争议仲裁。</p>,
                      confirmLabel: "拒绝本次补充项目",
                      action: () => void respondAddendumAction(aid, "reject"),
                    })
                  }
                >
                  拒绝本次补充项目
                </button>
              </div>
            )}
            {status === "accepted_unpaid" && (isCustomer || proxyEligible[aid]) && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid={`addendum-pay-${aid}`}
                  disabled={busy === `addendum-pay-${aid}`}
                  className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
                  onClick={() =>
                    onConfirmRequest({
                      title: "补足补充项目费用？",
                      body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">将支付补充费用 ¥{total} 到平台暂存，合同金额同步增加并更新全文，服务方继续服务。</p>,
                      confirmLabel: `去支付补充费用 ¥${total}`,
                      action: () => void payAddendum(aid),
                    })
                  }
                >
                  {busy === `addendum-pay-${aid}` ? "付款中…" : `去支付补充费用 ¥${total}`}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {isProvider && (
        <div className="mt-3 space-y-2 border-t border-[var(--color-duo-swan)] pt-3" data-testid="addendum-create-form">
          <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Wrench className="size-4" aria-hidden="true" />现场勘验 · 发起补充项目/材料申请</p>
          <div className="flex flex-wrap gap-2">
            <label className="text-xs font-medium text-[var(--color-duo-wolf)]">
              新增工时费（元）
              <input type="number" min={0} inputMode="decimal" data-testid="addendum-labor-input" aria-label="新增工时费" className="mt-1 block min-h-[44px] w-36 rounded-lg border border-[var(--color-duo-swan)] px-3 text-base" value={addLabor} onChange={(e) => setAddLabor(e.target.value)} placeholder="如 80" />
            </label>
            <label className="text-xs font-medium text-[var(--color-duo-wolf)]">
              新增材料费（元）
              <input type="number" min={0} inputMode="decimal" data-testid="addendum-material-input" aria-label="新增材料费" className="mt-1 block min-h-[44px] w-36 rounded-lg border border-[var(--color-duo-swan)] px-3 text-base" value={addMaterial} onChange={(e) => setAddMaterial(e.target.value)} placeholder="如 120" />
            </label>
          </div>
          <input
            className={`${inputCls} max-w-lg`}
            data-testid="addendum-reason-input"
            aria-label="补充项目说明"
            placeholder="补充项目说明：故障情况 + 外出采购规则（短途采购按实票，路程补贴封顶 ¥30）"
            value={addReason}
            onChange={(e) => setAddReason(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
              <Camera className="size-4" aria-hidden="true" />故障实况照（至少 1 张）
              <input
                type="file"
                accept="image/*"
                multiple
                data-testid="addendum-damage-input"
                className="sr-only"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void (async () => {
                    const urls = await Promise.all(files.slice(0, 4).map((f) => downscalePhotoToDataUrl(f).catch(() => null)));
                    setAddDamagePhotos((prev) => [...prev, ...urls.filter((u): u is string => !!u)].slice(0, 4));
                  })();
                }}
              />
            </label>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
              <Receipt className="size-4" aria-hidden="true" />商店小票/发票照（选填）
              <input
                type="file"
                accept="image/*"
                multiple
                data-testid="addendum-receipt-input"
                className="sr-only"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void (async () => {
                    const urls = await Promise.all(files.slice(0, 4).map((f) => downscalePhotoToDataUrl(f).catch(() => null)));
                    setAddReceiptPhotos((prev) => [...prev, ...urls.filter((u): u is string => !!u)].slice(0, 4));
                  })();
                }}
              />
            </label>
            <span className="text-xs text-[var(--color-duo-hare)]">故障照 {addDamagePhotos.length}/4 · 小票 {addReceiptPhotos.length}/4</span>
          </div>
          <button
            type="button"
            data-testid="addendum-submit-btn"
            disabled={busy === "addendum-create" || addDamagePhotos.length === 0}
            onClick={() => void submitAddendum()}
            className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
          >
            {busy === "addendum-create" ? "提交中…" : "提交补充项目申请（通知买家确认）"}
          </button>
          {addDamagePhotos.length === 0 && <p className="text-xs text-[var(--color-duo-hare)]">上传至少 1 张故障/现场实况照片后可提交。</p>}
        </div>
      )}
    </section>
  );
}
