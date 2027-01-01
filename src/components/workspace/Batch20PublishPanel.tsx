"use client";

/**
 * 批20 发单增益面板：家庭名义发单 + 家庭严选固定熟人优先 + 自带关系直签平台暂存（费率见真源直签档）。
 * 状态由 DemanderView 持有并在 POST /api/demands 时合并（对话舱与传统表同口径）。
 * 无家庭时家庭区整段隐藏（个人工作流零感知）；直签区为可折叠开关，默认收起。
 */
import { useCallback, useEffect, useState } from "react";
import { Handshake, House, Star } from "lucide-react";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";

export interface Batch20PublishValue {
  accountGroupId: string;
  fixedProviderId: string;
  directOn: boolean;
  directTarget: string;
  directSplitNote: string;
}

export const EMPTY_BATCH20_PUBLISH: Batch20PublishValue = {
  accountGroupId: "",
  fixedProviderId: "",
  directOn: false,
  directTarget: "",
  directSplitNote: "",
};

interface HouseholdLite {
  group: { id: string; name?: string | null };
}

interface FixedProviderLite {
  provider_id?: string;
  note?: string | null;
  is_priority?: boolean;
}

const inputCls =
  "min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]";

export default function Batch20PublishPanel(props: {
  value: Batch20PublishValue;
  onChange: (v: Batch20PublishValue) => void;
  authed: boolean;
}) {
  const { value, onChange, authed } = props;
  const [households, setHouseholds] = useState<HouseholdLite[]>([]);
  const [fixedProviders, setFixedProviders] = useState<FixedProviderLite[]>([]);
  const [directOpen, setDirectOpen] = useState(false);

  const loadHouseholds = useCallback(async () => {
    if (!authed) return;
    try {
      const r = await fetch("/api/household", { cache: "no-store" });
      if (!r.ok) return;
      const j = (await r.json().catch(() => null)) as { households?: HouseholdLite[] } | null;
      if (Array.isArray(j?.households)) setHouseholds(j.households);
    } catch {
      /* 家庭列表失败按无家庭（零感知回落） */
    }
  }, [authed]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadHouseholds();
    });
  }, [loadHouseholds]);

  useEffect(() => {
    if (!value.accountGroupId) {
      queueMicrotask(() => setFixedProviders([]));
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch(`/api/household/fixed-providers?groupId=${encodeURIComponent(value.accountGroupId)}`, { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json().catch(() => null)) as { providers?: FixedProviderLite[] } | null;
        if (!cancelled && Array.isArray(j?.providers)) {
          setFixedProviders(j.providers);
          const ids = new Set(j.providers.map((p) => p.provider_id));
          if (value.fixedProviderId && !ids.has(value.fixedProviderId)) {
            onChange({ ...value, fixedProviderId: "" });
          }
        }
      } catch {
        /* 固定熟人列表失败保持空态 */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅家庭切换时重拉
  }, [value.accountGroupId]);

  const set = (patch: Partial<Batch20PublishValue>) => onChange({ ...value, ...patch });

  return (
    <section className="space-y-3 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4 shadow-sm" data-testid="b20-publish-panel">
      {households.length > 0 && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]" htmlFor="b20-household-toggle">
            <House className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
            以家庭名义发单
          </label>
          <select
            id="b20-household-toggle"
            data-testid="b20-household-select"
            className={inputCls}
            value={value.accountGroupId}
            onChange={(e) => set({ accountGroupId: e.target.value, fixedProviderId: "" })}
          >
            <option value="">个人发单（不选择家庭）</option>
            {households.map((h) => (
              <option key={h.group.id} value={h.group.id}>
                {h.group.name?.trim() ? `家庭：${h.group.name}` : "我的家庭"}
              </option>
            ))}
          </select>
          {value.accountGroupId && (
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="b20-fixed-provider">
                <Star className="mr-1 inline size-4 text-amber-500" aria-hidden="true" />
                优先固定熟人师傅（家庭严选）
              </label>
              <select
                id="b20-fixed-provider"
                data-testid="b20-fixed-provider-select"
                className={inputCls}
                value={value.fixedProviderId}
                onChange={(e) => set({ fixedProviderId: e.target.value })}
              >
                <option value="">不指定，公开匹配</option>
                {fixedProviders.map((p) => (
                  <option key={p.provider_id} value={p.provider_id}>
                    {(p.is_priority ? "★ 优先锁档 · " : "") + (p.note?.trim() || "家庭严选师傅")}
                  </option>
                ))}
              </select>
              {fixedProviders.length === 0 && (
                <p className="mt-1 text-xs leading-5 text-[var(--color-duo-hare)]">暂无固定熟人，可去家庭空间添加常用师傅。</p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="rounded-2xl bg-[var(--color-duo-polar)] p-3">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]">
          <input
            type="checkbox"
            data-testid="b20-direct-toggle"
            className="size-5 shrink-0 accent-[var(--color-duo-blue)]"
            checked={value.directOn}
            onChange={(e) => {
              set({ directOn: e.target.checked });
              setDirectOpen(e.target.checked);
            }}
          />
          <Handshake className="size-4 shrink-0 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
          找我熟悉的熟人/阿姨走平台保障（仅 {Math.round(DEFAULT_COMMISSION_POLICY.directRate * 100)}% 服务费）
        </label>
        <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">已经约好熟悉的师傅/阿姨时走这里，钱先由平台保管更安心。</p>
        {directOpen && value.directOn && (
          <div className="mt-2 space-y-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="b20-direct-target">
                受邀服务方账号 ID 或手机号
              </label>
              <input
                id="b20-direct-target"
                data-testid="b20-direct-target"
                className={inputCls}
                value={value.directTarget}
                onChange={(e) => set({ directTarget: e.target.value })}
                placeholder="填写受邀师傅的用户 ID 或 11 位手机号"
                inputMode="text"
                autoComplete="off"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="b20-direct-split">
                分润预设（可选，协议内约定）
              </label>
              <input
                id="b20-direct-split"
                data-testid="b20-direct-split"
                className={inputCls}
                value={value.directSplitNote}
                onChange={(e) => set({ directSplitNote: e.target.value })}
                placeholder={`如：师傅 90% / 协助方 10%（平台仅按 ${Math.round(DEFAULT_COMMISSION_POLICY.directRate * 100)}% 收平台暂存存证费）`}
                autoComplete="off"
              />
            </div>
            <p className="text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="b20-direct-note">
              熟人单只收 {Math.round(DEFAULT_COMMISSION_POLICY.directRate * 100)}% 服务费（封顶 ¥{DEFAULT_COMMISSION_POLICY.directCapYuan}），不叠加任何补贴券和会员减免；费用从结算款里扣，不另向服务方加收。
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
