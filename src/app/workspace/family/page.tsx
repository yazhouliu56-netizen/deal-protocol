"use client";

/**
 * 批20 家庭空间协同页：建家/邀请码与手机号加入（≤5 人）、角色调整与退出/移除、
 * 共享常备信息、家庭严选固定熟人、家庭订单与长辈待代付队列、家庭护航会员开通。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Gem, House, ShieldCheck, Star, Users } from "lucide-react";
import { useSession } from "@/components/SessionProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { SHARED_ASSET_KEYS, type SharedAssetKey } from "@/lib/household/core";

interface GroupRow {
  id: string;
  name?: string | null;
  owner_user_id?: string;
  invite_code?: string;
  shared_assets?: Record<string, unknown> | null;
}
interface HouseholdEntry {
  group: GroupRow;
  myRole: string | null;
  memberCount: number;
}
interface MemberRow {
  id: string;
  user_id: string;
  member_role: string;
  joined_at?: string;
}
interface FixedRow {
  id?: string;
  provider_id: string;
  note?: string | null;
  is_priority?: boolean;
}
interface DemandLite {
  id: string;
  title: string;
  status: string;
  price: number | null;
  budget: number | null;
  demander_id: string;
  timeslot_start: string | null;
  created_at: string;
}

const ROLE_LABELS: Record<string, string> = {
  payer_admin: "户主代付",
  elder_member: "长辈成员",
  co_manager: "协同人",
};
const SHARED_LABELS: Record<SharedAssetKey, string> = {
  address: "家庭共享地址",
  taboos: "常备禁忌偏好（如忌油漆味、怕猫毛）",
  pets: "家中宠物",
  maintenanceNotes: "维保备注（如水表位置）",
  homeNotes: "居家须知",
  emergencyNote: "紧急联系备注",
};
const inputCls =
  "min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]";
const btnCls =
  "inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 text-sm font-bold shadow-sm active:scale-[0.98] disabled:opacity-50";

async function apiJson<T>(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: T | null }> {
  try {
    const r = await fetch(path, { cache: "no-store", ...init });
    const body = (await r.json().catch(() => null)) as T | null;
    return { ok: r.ok, status: r.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

export default function FamilyPage() {
  const { user, loading } = useSession();
  const [households, setHouseholds] = useState<HouseholdEntry[]>([]);
  const [groupId, setGroupId] = useState("");
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [fixed, setFixed] = useState<FixedRow[]>([]);
  const [orders, setOrders] = useState<DemandLite[]>([]);
  const [contractByDemand, setContractByDemand] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [createName, setCreateName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [fixedProviderId, setFixedProviderId] = useState("");
  const [fixedNote, setFixedNote] = useState("");
  const [shared, setShared] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");

  const current = households.find((h) => h.group.id === groupId) ?? households[0];
  const gid = current?.group.id ?? "";
  const isAdmin = current?.myRole === "payer_admin" || current?.group.owner_user_id === user?.id;

  const loadHouseholds = useCallback(async () => {
    const { ok, body } = await apiJson<{ households?: HouseholdEntry[] }>("/api/household");
    if (ok && Array.isArray(body?.households)) {
      setHouseholds(body.households);
      if (!groupId && body.households[0]) setGroupId(body.households[0].group.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅首次加载
  }, []);

  const loadGroupData = useCallback(async (g: string) => {
    if (!g) return;
    const [memRes, fixedRes] = await Promise.all([
      apiJson<{ members?: MemberRow[] }>(`/api/household/members?groupId=${encodeURIComponent(g)}`),
      apiJson<{ providers?: FixedRow[] }>(`/api/household/fixed-providers?groupId=${encodeURIComponent(g)}`),
    ]);
    if (memRes.ok && Array.isArray(memRes.body?.members)) {
      setMembers(memRes.body.members);
      const sb = getBrowserSupabase();
      if (sb) {
        const ids = memRes.body.members.map((m) => m.user_id);
        void sb.from("profiles").select("id, name").in("id", ids).then(({ data }) => {
          const map: Record<string, string> = {};
          for (const p of (data ?? []) as Array<{ id: string; name?: string | null }>) {
            if (p.name) map[p.id] = p.name;
          }
          setNames(map);
        });
      }
    }
    if (fixedRes.ok && Array.isArray(fixedRes.body?.providers)) setFixed(fixedRes.body.providers);

    const entry = households.find((h) => h.group.id === g);
    const assets = (entry?.group.shared_assets ?? {}) as Record<string, unknown>;
    const next: Record<string, string> = {};
    for (const k of SHARED_ASSET_KEYS) next[k] = typeof assets[k] === "string" ? (assets[k] as string) : "";
    setShared(next);

    const sb = getBrowserSupabase();
    if (sb) {
      const { data } = await sb
        .from("demands")
        .select("id, title, status, price, budget, demander_id, timeslot_start, created_at")
        .eq("account_group_id", g)
        .order("created_at", { ascending: false })
        .limit(20);
      const rows = (data ?? []) as DemandLite[];
      setOrders(rows);
      if (rows.length > 0) {
        const { data: ctrs } = await sb.from("contracts").select("id, demand_id").in("demand_id", rows.map((r) => r.id));
        const map: Record<string, string> = {};
        for (const c of (ctrs ?? []) as Array<{ id: string; demand_id: string }>) map[c.demand_id] = c.id;
        setContractByDemand(map);
      } else {
        setContractByDemand({});
      }
    }
  }, [households]);

  useEffect(() => {
    if (!user) return;
    queueMicrotask(() => {
      void loadHouseholds();
    });
  }, [user, loadHouseholds]);

  useEffect(() => {
    if (gid) queueMicrotask(() => { void loadGroupData(gid); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- gid 变化时重拉
  }, [gid]);

  const refreshAll = useCallback(async () => {
    await loadHouseholds();
    if (gid) await loadGroupData(gid);
  }, [loadHouseholds, loadGroupData, gid]);

  const act = async (key: string, fn: () => Promise<{ ok: boolean; msg?: string }>) => {
    setBusy(key);
    setNote("");
    try {
      const res = await fn();
      setNote(res.msg ?? (res.ok ? "操作成功。" : "操作失败，请稍后再试。"));
      if (res.ok) await refreshAll();
    } catch {
      setNote("操作失败，请检查网络后重试。");
    } finally {
      setBusy("");
    }
  };

  if (loading) return null;
  if (!user) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <p className="rounded-2xl bg-white p-5 text-base text-[var(--color-duo-eel)] shadow-sm">请先登录后进入家庭空间。</p>
      </div>
    );
  }

  const pendingPay = orders.filter((d) => d.demander_id !== user.id && ["OPEN", "BOOKED", "ASSIGNED"].includes(d.status));

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-8" data-testid="family-page">
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--color-duo-eel)]">
          <House className="size-6 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 家庭空间
        </h1>
        <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
          一家人共用常备信息与严选师傅，长辈发单后户主可一键代付；全家最多 5 人，个人发单不受影响。
        </p>

        {households.length > 1 && (
          <div className="mt-3">
            <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="family-select">选择家庭</label>
            <select id="family-select" data-testid="family-select" className={inputCls} value={gid} onChange={(e) => setGroupId(e.target.value)}>
              {households.map((h) => (
                <option key={h.group.id} value={h.group.id}>
                  {h.group.name?.trim() || "我的家庭"}（{h.memberCount}/5 人）
                </option>
              ))}
            </select>
          </div>
        )}

        {!current && (
          <div className="mt-4 space-y-3" data-testid="family-empty">
            <p className="rounded-2xl bg-[var(--color-duo-polar)] px-4 py-3 text-sm leading-6 text-[var(--color-duo-wolf)]">
              你还没有加入任何家庭。创建一个家庭当户主，或用邀请码/手机号加入家人组。
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="family-create-name">家庭名称</label>
                <input id="family-create-name" data-testid="family-create-name" className={inputCls} value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="如：幸福一家" />
              </div>
              <button
                type="button"
                data-testid="family-create-btn"
                disabled={busy === "create"}
                onClick={() => {
                  void act("create", async () => {
                    const { ok, body } = await apiJson<{ error?: string }>("/api/household", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ name: createName.trim() }),
                    });
                    return { ok, msg: ok ? "家庭创建成功，可用下方邀请码邀请家人加入。" : body?.error || "创建失败，请稍后再试。" };
                  });
                }}
                className={`${btnCls} bg-[var(--color-duo-green)] text-neutral-900`}
              >
                创建家庭
              </button>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="family-join-code">邀请码加入</label>
            <input id="family-join-code" data-testid="family-join-code" className={inputCls} value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="输入家人给你的邀请码" autoComplete="off" />
          </div>
          <button
            type="button"
            data-testid="family-join-btn"
            disabled={busy === "join"}
            onClick={() => {
              void act("join", async () => {
                const { ok, body } = await apiJson<{ error?: string }>("/api/household/join", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ inviteCode: joinCode.trim(), role: "elder_member" }),
                });
                return { ok, msg: ok ? "已加入家庭，在下方家庭订单中可同步查看。" : body?.error || "加入失败，请核对邀请码。" };
              });
            }}
            className={`${btnCls} border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]`}
          >
            加入
          </button>
        </div>

        {current && (
          <>
            <p className="mt-3 rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm leading-6 text-[var(--color-duo-blue-ink)]" data-testid="family-invite-code-box">
              {current.group.name?.trim() ? `家庭「${current.group.name}」` : "我的家庭"} · 已有 {current.memberCount}/5 人
              {" · "}邀请码 <b data-testid="family-invite-code">{current.group.invite_code ?? "—"}</b>（家人可用此码加入，上限 5 人）
            </p>

            {isAdmin && (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="family-invite-phone">按手机号邀请家人</label>
                  <input id="family-invite-phone" data-testid="family-invite-phone" className={inputCls} value={invitePhone} onChange={(e) => setInvitePhone(e.target.value)} placeholder="受邀家人注册手机号" inputMode="tel" autoComplete="off" />
                </div>
                <button
                  type="button"
                  data-testid="family-invite-phone-btn"
                  disabled={busy === "invite"}
                  onClick={() => {
                    void act("invite", async () => {
                      const { ok, body } = await apiJson<{ error?: string }>("/api/household/invite", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ accountGroupId: gid, phone: invitePhone.trim(), role: "elder_member" }),
                      });
                      return { ok, msg: ok ? "已邀请家人加入家庭。" : body?.error || "邀请失败，该手机号可能未注册或家庭已满员。" };
                    });
                  }}
                  className={`${btnCls} border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]`}
                >
                  邀请入组
                </button>
              </div>
            )}
          </>
        )}
        {note && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status" data-testid="family-note">{note}</p>}
      </section>

      {current && (
        <>
          <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="family-members-card">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
              <Users className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 家庭成员
            </h2>
            <ul className="mt-3 space-y-2">
              {members.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm text-[var(--color-duo-eel)]" data-testid={`family-member-${m.user_id}`}>
                  <span className="font-medium">{names[m.user_id] || m.user_id.slice(0, 8)}</span>
                  <span className="rounded-full bg-white px-2 py-0.5 text-xs text-[var(--color-duo-wolf)]">{ROLE_LABELS[m.member_role] ?? m.member_role}</span>
                  {isAdmin && current.group.owner_user_id !== m.user_id && (
                    <>
                      <select
                        aria-label="调整角色"
                        data-testid={`member-role-select-${m.user_id}`}
                        className="min-h-[44px] rounded-xl border border-[var(--color-duo-swan)] bg-white px-2 text-sm"
                        value={m.member_role}
                        onChange={(e) => {
                          const role = e.target.value;
                          void act(`role-${m.user_id}`, async () => {
                            const { ok, body } = await apiJson<{ error?: string }>("/api/household/members", {
                              method: "POST",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({ accountGroupId: gid, action: "role", targetUserId: m.user_id, role }),
                            });
                            return { ok, msg: ok ? "成员角色已更新。" : body?.error || "角色调整失败。" };
                          });
                        }}
                      >
                        <option value="payer_admin">户主代付</option>
                        <option value="elder_member">长辈成员</option>
                        <option value="co_manager">协同人</option>
                      </select>
                      <button
                        type="button"
                        data-testid={`member-remove-${m.user_id}`}
                        disabled={busy === `remove-${m.user_id}`}
                        onClick={() => {
                          void act(`remove-${m.user_id}`, async () => {
                            const { ok, body } = await apiJson<{ error?: string }>("/api/household/members", {
                              method: "POST",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({ accountGroupId: gid, action: "remove", targetUserId: m.user_id }),
                            });
                            return { ok, msg: ok ? "成员已移除。" : body?.error || "移除失败。" };
                          });
                        }}
                        className="inline-flex min-h-[44px] items-center rounded-full border border-red-200 bg-white px-3 text-xs font-bold text-red-600"
                      >
                        移除
                      </button>
                    </>
                  )}
                  {m.user_id === user.id && current.group.owner_user_id !== user.id && (
                    <button
                      type="button"
                      data-testid="family-leave-btn"
                      disabled={busy === "leave"}
                      onClick={() => {
                        void act("leave", async () => {
                          const { ok, body } = await apiJson<{ error?: string }>("/api/household/members", {
                            method: "POST",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ accountGroupId: gid, action: "leave" }),
                          });
                          return { ok, msg: ok ? "已退出家庭。" : body?.error || "退出失败。" };
                        });
                      }}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-wolf)]"
                    >
                      退出家庭
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="family-pending-card">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
              <ShieldCheck className="size-5 text-[var(--color-duo-green-ink)]" aria-hidden="true" /> 长辈待代付与家庭订单
            </h2>
            {pendingPay.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {pendingPay.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid={`family-pending-${d.id}`}>
                    <span className="font-bold">待代付</span>
                    <span className="min-w-0 flex-1 truncate">{d.title}</span>
                    {(d.price ?? d.budget) != null && <span>¥{d.price ?? d.budget}</span>}
                    {contractByDemand[d.id] ? (
                      <Link href={`/workspace/contracts/${contractByDemand[d.id]}`} className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-neutral-900" data-testid={`family-pay-link-${d.id}`}>
                        一键帮家人完成付款
                      </Link>
                    ) : (
                      <Link href="/" className="inline-flex min-h-[44px] items-center rounded-full bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
                        查看需求
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="family-pending-empty">暂无家人待代付的单子。长辈以家庭名义发单后，会出现在这里提醒户主。</p>
            )}
            {orders.length > 0 && (
              <ul className="mt-3 space-y-2" data-testid="family-orders">
                {orders.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm text-[var(--color-duo-eel)]" data-testid={`family-order-${d.id}`}>
                    <span className="min-w-0 flex-1 truncate">{d.title}</span>
                    <span className="text-sm text-[var(--color-duo-wolf)]">{d.status}</span>
                    {d.timeslot_start && <span className="text-sm text-[var(--color-duo-wolf)]">约定 {new Date(d.timeslot_start).toLocaleString("zh-CN", { hour12: false })}</span>}
                    {contractByDemand[d.id] && (
                      <Link href={`/workspace/contracts/${contractByDemand[d.id]}`} className="inline-flex min-h-[44px] items-center rounded-full bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]">查看合同与保障</Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="family-shared-card">
            <h2 className="text-base font-bold text-[var(--color-duo-eel)]">家庭共享常备信息</h2>
            <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">发单时自动注入对话背景，帮助师傅提前了解；证件、卡号、密码类信息不会保存。</p>
            <div className="mt-3 space-y-2">
              {SHARED_ASSET_KEYS.map((k) => (
                <div key={k}>
                  <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor={`shared-${k}`}>{SHARED_LABELS[k]}</label>
                  <input id={`shared-${k}`} data-testid={`shared-${k}`} className={inputCls} value={shared[k] ?? ""} onChange={(e) => setShared((s) => ({ ...s, [k]: e.target.value }))} placeholder="填写后保存" autoComplete="off" />
                </div>
              ))}
            </div>
            <button
              type="button"
              data-testid="family-shared-save-btn"
              disabled={busy === "shared"}
              onClick={() => {
                void act("shared", async () => {
                  const { ok, body } = await apiJson<{ error?: string }>("/api/household/shared", {
                    method: "PUT",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ accountGroupId: gid, sharedAssets: shared }),
                  });
                  return { ok, msg: ok ? "共享信息已保存，发单时将自动带入背景。" : body?.error || "保存失败。" };
                });
              }}
              className={`${btnCls} mt-3 bg-[var(--color-duo-green)] text-neutral-900`}
            >
              保存共享信息
            </button>
          </section>

          <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="family-fixed-card">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
              <Star className="size-5 text-amber-500" aria-hidden="true" /> 家庭严选固定师傅
            </h2>
            {fixed.length === 0 ? (
              <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="family-fixed-empty">尚未添加固定师傅。把信得过的师傅用户 ID 加进来，家庭发单可优先锁档。</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {fixed.map((f) => (
                  <li key={f.provider_id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm text-[var(--color-duo-eel)]" data-testid={`fixed-provider-${f.provider_id}`}>
                    <span className="min-w-0 flex-1 truncate">{f.is_priority ? "★ 优先锁档 · " : ""}{f.note?.trim() || `师傅 ${f.provider_id.slice(0, 8)}`}</span>
                    <Link
                      href={`/?b20Group=${encodeURIComponent(gid)}&b20Fixed=${encodeURIComponent(f.provider_id)}`}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-3 text-xs font-bold text-neutral-900"
                      data-testid={`fixed-publish-${f.provider_id}`}
                    >
                      一键为其发单
                    </Link>
                    <button
                      type="button"
                      data-testid={`fixed-remove-${f.provider_id}`}
                      disabled={busy === `fixedrm-${f.provider_id}`}
                      onClick={() => {
                        void act(`fixedrm-${f.provider_id}`, async () => {
                          const { ok, body } = await apiJson<{ error?: string }>("/api/household/fixed-providers", {
                            method: "DELETE",
                            headers: { "content-type": "application/json" },
                            body: JSON.stringify({ accountGroupId: gid, providerId: f.provider_id }),
                          });
                          return { ok, msg: ok ? "固定师傅已移除。" : body?.error || "移除失败。" };
                        });
                      }}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-red-200 bg-white px-3 text-xs font-bold text-red-600"
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="fixed-provider-id">师傅用户 ID 或手机号</label>
                <input id="fixed-provider-id" data-testid="fixed-provider-id" className={inputCls} value={fixedProviderId} onChange={(e) => setFixedProviderId(e.target.value)} placeholder="粘贴师傅的用户 ID" autoComplete="off" />
              </div>
              <div className="min-w-0 flex-1">
                <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="fixed-note">备注称呼（可选）</label>
                <input id="fixed-note" data-testid="fixed-note" className={inputCls} value={fixedNote} onChange={(e) => setFixedNote(e.target.value)} placeholder="如：张师傅（水电）" autoComplete="off" />
              </div>
              <button
                type="button"
                data-testid="family-fixed-add-btn"
                disabled={busy === "fixedadd"}
                onClick={() => {
                  void act("fixedadd", async () => {
                    const { ok, body } = await apiJson<{ error?: string }>("/api/household/fixed-providers", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ accountGroupId: gid, providerId: fixedProviderId.trim(), note: fixedNote.trim(), isPriority: true }),
                    });
                    return { ok, msg: ok ? "固定师傅已添加，家庭发单可优先选择。" : body?.error || "添加失败，请核对师傅 ID。" };
                  });
                }}
                className={`${btnCls} bg-[var(--color-duo-green)] text-neutral-900`}
              >
                添加固定师傅
              </button>
            </div>
          </section>

          <section className="rounded-3xl border border-amber-200 bg-amber-50 p-5 shadow-sm" data-testid="family-membership-card">
            <h2 className="flex items-center gap-2 text-base font-bold text-amber-900">
              <Gem className="size-5 text-amber-600" aria-hidden="true" /> 家庭安心护航会员
            </h2>
            <p className="mt-1 text-sm leading-6 text-amber-900/80">
              一人开通、最多 5 位家人自动继承；质保延长 +30 天，双倍保障升级，含 4 张突发改期/违约豁免卡与按订单比例减免服务费券。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="family-membership-activate-btn"
                disabled={busy === "membership"}
                onClick={() => {
                  void act("membership", async () => {
                    const { ok, body } = await apiJson<{ error?: string; rescheduleCardsGranted?: number }>("/api/household/membership", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ accountGroupId: gid }),
                    });
                    return { ok, msg: ok ? `家庭护航会员已开通，本次发放豁免卡 ${body?.rescheduleCardsGranted ?? 0} 张，全家同步生效。` : body?.error || "开通失败，请稍后再试。" };
                  });
                }}
                className={`${btnCls} bg-amber-400 text-neutral-900`}
              >
                {busy === "membership" ? "开通中…" : "开通家庭护航会员"}
              </button>
              <Link href="/workspace/membership" className={`${btnCls} border border-amber-300 bg-white text-amber-900`}>
                查看护航权益
              </Link>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
