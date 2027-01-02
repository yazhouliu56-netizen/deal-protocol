"use client";

/**
 * 家庭记忆面板（第 1 切片）：对接真实 household 接口的可视化透明记忆。
 * - 未登录：登录引导（回跳 /concierge）；
 * - 已登录无家庭：一步新建家庭档案；
 * - 有家庭：6 个白名单键行内编辑保存（PUT，accountGroupId 口径，清空即删除）；
 * - 固定服务人员列表展示与移除（DELETE JSON 体口径）。
 * 编辑后的非空摘要经 onHouseholdChange 回传主线，供对话拼装脱敏上下文。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { House, ShieldCheck, Star, Trash2 } from "lucide-react";
import { SHARED_ASSET_KEYS, type SharedAssetKey } from "@/lib/household/core";
import type { DistilledMemoryItem } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

const FIELD_META: Record<SharedAssetKey, { label: string; hint: string }> = {
  address: { label: "家庭地址", hint: "只存日常办事用的地址，办事时对外只显示附近区域" },
  taboos: { label: "禁忌与敏感事项", hint: "例如不要抽烟的师傅、忌油漆味、怕猫毛" },
  pets: { label: "家中宠物", hint: "例如我家有猫，怕生" },
  maintenanceNotes: { label: "维保备注", hint: "例如水表、电表、总开关的位置" },
  homeNotes: { label: "居家须知", hint: "例如爸妈下午两点午休" },
  emergencyNote: { label: "紧急联系备注", hint: "例如出事时先联系谁" },
};

interface GroupRow {
  id: string;
  name?: string | null;
  shared_assets?: Record<string, unknown> | null;
}

interface HouseholdEntry {
  group: GroupRow;
  myRole: string | null;
  memberCount: number;
}

interface FixedRow {
  id?: string;
  provider_id: string;
  note?: string | null;
  is_priority?: boolean;
}

type AssetsDraft = Record<SharedAssetKey, string>;

const EMPTY_ASSETS: AssetsDraft = {
  address: "",
  taboos: "",
  pets: "",
  maintenanceNotes: "",
  homeNotes: "",
  emergencyNote: "",
};

function assetsFromRecord(rec: Record<string, unknown> | null | undefined): AssetsDraft {
  const out: AssetsDraft = { ...EMPTY_ASSETS };
  for (const key of SHARED_ASSET_KEYS) {
    const v = rec?.[key];
    if (typeof v === "string") out[key] = v.slice(0, 500);
  }
  return out;
}

function nonEmptyAssets(draft: AssetsDraft): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SHARED_ASSET_KEYS) {
    const v = draft[key].trim();
    if (v) out[key] = v.slice(0, 500);
  }
  return out;
}

export interface HouseholdMemoryDrawerProps {
  userId: string | null;
  sessionLoading?: boolean;
  onHouseholdChange?: (info: { groupId: string | null; summary: Record<string, string> | null }) => void;
}

export default function HouseholdMemoryDrawer({ userId, sessionLoading = false, onHouseholdChange }: HouseholdMemoryDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [households, setHouseholds] = useState<HouseholdEntry[]>([]);
  const [groupId, setGroupId] = useState("");
  const [assets, setAssets] = useState<AssetsDraft>(EMPTY_ASSETS);
  const [fixedProviders, setFixedProviders] = useState<FixedRow[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [distilledMemory, setDistilledMemory] = useState<DistilledMemoryItem[]>([]);
  const [compactedSummary, setCompactedSummary] = useState<string | null>(null);
  const [memoryDraft, setMemoryDraft] = useState("");
  const notifyRef = useRef(onHouseholdChange);
  useEffect(() => {
    notifyRef.current = onHouseholdChange;
  });

  const notify = useCallback(
    (gid: string | null, draft: AssetsDraft | null) => {
      notifyRef.current?.({ groupId: gid, summary: draft ? nonEmptyAssets(draft) : null });
    },
    [],
  );

  const loadFixed = useCallback(async (gid: string) => {
    try {
      const r = await fetch(`/api/household/fixed-providers?groupId=${encodeURIComponent(gid)}`, { cache: "no-store" });
      const j = (await r.json().catch(() => null)) as { providers?: FixedRow[] } | null;
      if (r.ok && j?.providers) setFixedProviders(j.providers);
    } catch {
      setFixedProviders([]);
    }
  }, []);

  const loadAssets = useCallback(
    async (gid: string, fallback: Record<string, unknown> | null | undefined) => {
      try {
        const r = await fetch(`/api/household/shared?groupId=${encodeURIComponent(gid)}`, { cache: "no-store" });
        const j = (await r.json().catch(() => null)) as { sharedAssets?: Record<string, unknown> } | null;
        if (r.ok && j?.sharedAssets) {
          const next = assetsFromRecord(j.sharedAssets);
          setAssets(next);
          notify(gid, next);
          return;
        }
      } catch {
        /* 回落列表内已带资产 */
      }
      const next = assetsFromRecord(fallback);
      setAssets(next);
      notify(gid, next);
    },
    [notify],
  );

  const loadHouseholds = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/household", { cache: "no-store" });
      const j = (await r.json().catch(() => null)) as { households?: HouseholdEntry[]; error?: string } | null;
      if (!r.ok || !j?.households) {
        setStatus("家庭档案暂时没加载出来，请稍后再试。");
        return;
      }
      setHouseholds(j.households);
      const first = j.households[0];
      if (first) {
        setGroupId(first.group.id);
        await loadAssets(first.group.id, first.group.shared_assets);
        await loadFixed(first.group.id);
      } else {
        setGroupId("");
        setAssets(EMPTY_ASSETS);
        setFixedProviders([]);
        notify(null, null);
      }
    } catch {
      setStatus("网络不太顺畅，家庭档案没加载出来。");
    } finally {
      setLoading(false);
    }
  }, [loadAssets, loadFixed, notify]);

  useEffect(() => {
    if (!userId) return;
    const t = window.setTimeout(() => void loadHouseholds(), 0);
    return () => window.clearTimeout(t);
  }, [userId, loadHouseholds]);

  const loadMemoryBank = useCallback(async () => {
    try {
      const r = await fetch("/api/concierge/memory", { cache: "no-store" });
      const j = (await r.json().catch(() => null)) as { distilledMemory?: DistilledMemoryItem[]; compactedSummary?: string | null } | null;
      if (r.ok && j) {
        setDistilledMemory(Array.isArray(j.distilledMemory) ? j.distilledMemory : []);
        setCompactedSummary(j.compactedSummary ?? null);
      }
    } catch { /* 备忘读取失败保留上次内容 */ }
  }, []);

  useEffect(() => {
    if (!userId) return;
    const t = window.setTimeout(() => void loadMemoryBank(), 0);
    return () => window.clearTimeout(t);
  }, [userId, loadMemoryBank]);

  // 对话产生新蒸馏后回看抽屉时，于窗口聚焦/可见性恢复时静默刷新备忘区。
  useEffect(() => {
    if (!userId) return;
    const refresh = () => { if (document.visibilityState === "visible") void loadMemoryBank(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [userId, loadMemoryBank]);

  const addDistilled = async () => {
    const summary = memoryDraft.trim();
    if (!summary || busy) return;
    setBusy(true);
    try {
      const r = await fetch("/api/concierge/memory", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ summary }),
      });
      const j = (await r.json().catch(() => ({}))) as { distilledMemory?: DistilledMemoryItem[]; reason?: string; error?: string };
      if (!r.ok) { setStatus(`备忘没存进去：${j.reason || j.error || "请稍后再试"}`); return; }
      if (j.distilledMemory) setDistilledMemory(j.distilledMemory);
      setMemoryDraft("");
      setStatus("已记住这条习惯，以后办事我会先对照。");
    } catch { setStatus("网络不太顺畅，备忘没存进去。"); } finally { setBusy(false); }
  };

  const removeDistilled = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch("/api/concierge/memory", {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }),
      });
      const j = (await r.json().catch(() => ({}))) as { distilledMemory?: DistilledMemoryItem[] };
      if (!r.ok) { setStatus("删除没成功，请稍后再试。"); return; }
      if (j.distilledMemory) setDistilledMemory(j.distilledMemory);
      else setDistilledMemory((rows) => rows.filter((row) => row.id !== id));
      setStatus("已删除这条备忘，我不会再按它办事。");
    } catch { setStatus("网络不太顺畅，删除没成功。"); } finally { setBusy(false); }
  };

  const resetCompaction = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch("/api/concierge/memory", {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ resetSummary: true }),
      });
      if (!r.ok) { setStatus("重置没成功，请稍后再试。"); return; }
      setCompactedSummary(null);
      setStatus("历史折叠摘要已重置，之后的对话会重新整理。");
    } catch { setStatus("网络不太顺畅，重置没成功。"); } finally { setBusy(false); }
  };

  const createHousehold = async () => {
    setBusy(true);
    setStatus("");
    try {
      const r = await fetch("/api/household", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "我的家庭" }),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        setStatus(`新建没成功：${j.error || "请稍后再试"}`);
        return;
      }
      setStatus("家庭档案建好了，把家里常备的信息填进来，我以后办事会先对照。");
      await loadHouseholds();
    } catch {
      setStatus("网络不太顺畅，新建没成功，请稍后再试。");
    } finally {
      setBusy(false);
    }
  };

  const saveAssets = async () => {
    if (!groupId) return;
    setBusy(true);
    setStatus("");
    try {
      const r = await fetch("/api/household/shared", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountGroupId: groupId, sharedAssets: { ...assets } }),
      });
      const j = (await r.json().catch(() => ({}))) as { sharedAssets?: Record<string, unknown>; error?: string };
      if (!r.ok) {
        setStatus(`没存进去：${j.error || "请稍后再试"}`);
        return;
      }
      const next = assetsFromRecord(j.sharedAssets);
      setAssets(next);
      notify(groupId, next);
      setStatus("已存进家庭记忆，下次办事我会先对照这些习惯。");
    } catch {
      setStatus("网络不太顺畅，没存进去，请稍后再试。");
    } finally {
      setBusy(false);
    }
  };

  const removeFixed = async (providerId: string) => {
    if (!groupId) return;
    setBusy(true);
    try {
      const r = await fetch("/api/household/fixed-providers", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountGroupId: groupId, providerId }),
      });
      if (!r.ok) {
        setStatus("移除没成功，请稍后再试。");
        return;
      }
      setFixedProviders((rows) => rows.filter((row) => row.provider_id !== providerId));
      setStatus("已从固定服务人员里移除。");
    } catch {
      setStatus("网络不太顺畅，移除没成功。");
    } finally {
      setBusy(false);
    }
  };

  const selectGroup = (gid: string) => {
    setGroupId(gid);
    const entry = households.find((h) => h.group.id === gid);
    void loadAssets(gid, entry?.group.shared_assets);
    void loadFixed(gid);
  };

  return (
    <section
      data-testid="concierge-memory-drawer"
      className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4"
      aria-label="家庭记忆"
    >
      <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <House className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        家庭记忆
      </h2>
      <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-[var(--color-duo-wolf)]">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        只有您能看和改；办事时我只对照这里的习惯，对外下单只显示附近区域，不显示精确门牌。
      </p>

      {sessionLoading ? (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">正在确认登录状态</p>
      ) : !userId ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm leading-relaxed text-[var(--color-duo-eel)]">登录后可以绑定一个家庭档案，把地址、禁忌、宠物和居家习惯长期存下来，我每次办事都会先对照。</p>
          <button
            type="button"
            data-testid="concierge-memory-login"
            onClick={() => window.location.assign(`/?auth=open&next=${encodeURIComponent("/concierge")}`)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
            style={{ transition: TRANSITION }}
          >
            登录后绑定家庭记忆
          </button>
        </div>
      ) : loading ? (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">正在读取家庭档案</p>
      ) : households.length === 0 ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm leading-relaxed text-[var(--color-duo-eel)]">您还没有家庭档案。一步建好后，把家里常备的信息填进来就行。</p>
          <button
            type="button"
            data-testid="concierge-create-household"
            disabled={busy}
            onClick={() => void createHousehold()}
            className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-50"
            style={{ transition: TRANSITION }}
          >
            新建家庭档案
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-4">
          {households.length > 1 && (
            <div>
              <label htmlFor="concierge-household-select" className="text-sm font-bold text-[var(--color-duo-eel)]">
                选择家庭
              </label>
              <select
                id="concierge-household-select"
                data-testid="concierge-household-select"
                value={groupId}
                onChange={(e) => selectGroup(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
              >
                {households.map((h) => (
                  <option key={h.group.id} value={h.group.id}>
                    {h.group.name || "我的家庭"}（{h.memberCount}人）
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-3">
            {SHARED_ASSET_KEYS.map((key) => (
              <div key={key}>
                <label htmlFor={`concierge-asset-${key}`} className="text-sm font-bold text-[var(--color-duo-eel)]">
                  {FIELD_META[key].label}
                </label>
                <p className="text-xs text-[var(--color-duo-hare)]">{FIELD_META[key].hint}</p>
                <textarea
                  id={`concierge-asset-${key}`}
                  data-testid={`concierge-asset-${key}`}
                  value={assets[key]}
                  onChange={(e) => setAssets((prev) => ({ ...prev, [key]: e.target.value.slice(0, 500) }))}
                  maxLength={500}
                  rows={2}
                  placeholder={`填写${FIELD_META[key].label}，清空即删除`}
                  className="mt-1 min-h-[52px] w-full resize-y rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                />
                <p className="mt-0.5 text-right text-[10px] leading-none text-[var(--color-duo-hare)]">{assets[key].length}/500</p>
              </div>
            ))}
          </div>

          <button
            type="button"
            data-testid="concierge-assets-save"
            disabled={busy || !groupId}
            onClick={() => void saveAssets()}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-50 sm:w-auto"
            style={{ transition: TRANSITION }}
          >
            保存家庭记忆
          </button>

          <div className="border-t border-[var(--color-duo-swan)] pt-3">
            <h3 className="flex items-center gap-1.5 text-sm font-black text-[var(--color-duo-eel)]">
              <Star className="size-4 text-[var(--color-duo-orange-ink)]" aria-hidden="true" />
              固定服务人员
            </h3>
            {fixedProviders.length === 0 ? (
              <p className="mt-1.5 text-sm text-[var(--color-duo-wolf)]">暂无固定服务人员。合作顺手后，可以在订单里把人加进来长期合作。</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {fixedProviders.map((row) => (
                  <li
                    key={row.provider_id}
                    data-testid="concierge-fixed-provider-row"
                    className="flex items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-[var(--color-duo-eel)]">
                        服务人员 {row.provider_id.slice(0, 6)}
                        {row.is_priority ? <span className="ml-1.5 rounded-full bg-[var(--color-duo-green-light)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-green-ink)]">优先</span> : null}
                      </span>
                      {row.note ? <span className="block truncate text-xs text-[var(--color-duo-wolf)]">{row.note}</span> : null}
                    </span>
                    <button
                      type="button"
                      data-testid="concierge-fixed-provider-remove"
                      aria-label="移除这位固定服务人员"
                      disabled={busy}
                      onClick={() => void removeFixed(row.provider_id)}
                      className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)] disabled:opacity-40"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {userId && (
        <div className="mt-4 space-y-2 border-t border-[var(--color-duo-swan)] pt-3" data-testid="concierge-distilled-panel">
          <h3 className="flex items-center gap-1.5 text-sm font-black text-[var(--color-duo-eel)]">
            <Star className="size-4 text-[var(--color-duo-orange-ink)]" aria-hidden="true" />
            小肥肥平时记住的习惯
          </h3>
          <p className="text-xs leading-relaxed text-[var(--color-duo-wolf)]">这些是从日常对话里提炼的非敏感习惯，随时可以删掉或自己补充。</p>
          {distilledMemory.length === 0 ? (
            <p className="text-sm text-[var(--color-duo-wolf)]">还没有记住的习惯。您在对话里说过偏好后，我会把稳妥的习惯记在这里。</p>
          ) : (
            <ul className="space-y-2" data-testid="concierge-distilled-list">
              {distilledMemory.map((item) => (
                <li key={item.id} data-testid="concierge-distilled-item" className="flex items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-[var(--color-duo-eel)]">{item.summary}</span>
                    <span className="block text-[10px] text-[var(--color-duo-hare)]">{item.category} · {item.source}</span>
                  </span>
                  <button
                    type="button"
                    data-testid="concierge-distilled-delete"
                    aria-label="删除这条备忘"
                    disabled={busy}
                    onClick={() => void removeDistilled(item.id)}
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)] disabled:opacity-40"
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <input
              data-testid="concierge-distilled-input"
              value={memoryDraft}
              onChange={(e) => setMemoryDraft(e.target.value.slice(0, 120))}
              maxLength={120}
              placeholder="手动记一条习惯，例如：尽量周末上午约"
              aria-label="手动新增习惯备忘"
              className="min-h-[44px] min-w-0 flex-1 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
            />
            <button
              type="button"
              data-testid="concierge-distilled-add"
              disabled={busy || !memoryDraft.trim()}
              onClick={() => void addDistilled()}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-2xl bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-40"
              style={{ transition: TRANSITION }}
            >
              记住
            </button>
          </div>
          <div className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2">
            <p className="text-xs font-bold text-[var(--color-duo-eel)]">长对话折叠状态</p>
            {compactedSummary ? (
              <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-[var(--color-duo-wolf)]" data-testid="concierge-compacted-summary">{compactedSummary.slice(0, 300)}</p>
            ) : (
              <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">暂无折叠摘要，对话还不需要压缩。</p>
            )}
            <button
              type="button"
              data-testid="concierge-compacted-reset"
              disabled={busy || !compactedSummary}
              onClick={() => void resetCompaction()}
              className="mt-2 inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-40"
              style={{ transition: TRANSITION }}
            >
              重置历史摘要
            </button>
          </div>
        </div>
      )}

      {status && (
        <p role="status" className="mt-3 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]">
          {status}
        </p>
      )}
    </section>
  );
}
