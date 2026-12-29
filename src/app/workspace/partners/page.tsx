"use client";

/**
 * 批20 热插拔合作生态页：自助建组织（选型+能力勾选）、专属推广码二维码海报、
 * 团队长设内部分配比例（≤15% 前端实时拦截）、队员扫码入队电子确认、随时退出恢复单体。
 */
import { useCallback, useEffect, useState } from "react";
import { Handshake, LogOut, QrCode, Users } from "lucide-react";
import { useSession } from "@/components/SessionProvider";
import ShareQrPoster from "@/components/shared/ShareQrPoster";

interface OrgRow {
  id: string;
  name: string;
  org_type: string;
  owner_user_id: string;
  capabilities?: string[];
  promo_code: string;
  status: string;
  cultivation_days?: number;
  cultivation_max_orders?: number;
  promo_fee_pct?: number;
}
interface MyOrg {
  org: OrgRow;
  myRole: string;
  agreedSplitPct: number | null;
}
interface MemberRow {
  id: string;
  user_id: string;
  role: string;
  agreed_split_pct: number | null;
  agreed_at?: string | null;
}

const ORG_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "community_hub", label: "社区合作点" },
  { value: "service_team", label: "服务协作团队" },
  { value: "online_creator", label: "线上内容达人" },
  { value: "licensed_partner", label: "合规挂靠机构" },
  { value: "other", label: "其他" },
];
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

export default function PartnersPage() {
  const { user, loading } = useSession();
  const [orgs, setOrgs] = useState<MyOrg[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [orgName, setOrgName] = useState("");
  const [orgType, setOrgType] = useState("community_hub");
  const [capPromotion, setCapPromotion] = useState(true);
  const [capTeam, setCapTeam] = useState(true);
  const [joinCode, setJoinCode] = useState("");
  const [splitPct, setSplitPct] = useState("10");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    queueMicrotask(() => setOrigin(window.location.origin));
  }, []);

  const loadOrgs = useCallback(async () => {
    const { ok, body } = await apiJson<{ orgs?: MyOrg[] }>("/api/partners");
    if (ok && Array.isArray(body?.orgs)) {
      setOrgs(body.orgs);
      if (!selectedId && body.orgs[0]) setSelectedId(body.orgs[0].org.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅首次加载
  }, []);

  const loadMembers = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const { ok, body } = await apiJson<{ members?: MemberRow[] }>(`/api/partners/members?orgId=${encodeURIComponent(orgId)}`);
    if (ok && Array.isArray(body?.members)) setMembers(body.members);
  }, []);

  useEffect(() => {
    if (!user) return;
    queueMicrotask(() => {
      void loadOrgs();
    });
  }, [user, loadOrgs]);

  useEffect(() => {
    if (selectedId) queueMicrotask(() => { void loadMembers(selectedId); });
  }, [selectedId, loadMembers]);

  const refreshAll = useCallback(async () => {
    await loadOrgs();
    if (selectedId) await loadMembers(selectedId);
  }, [loadOrgs, loadMembers, selectedId]);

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
        <p className="rounded-2xl bg-white p-5 text-base text-[var(--color-duo-eel)] shadow-sm">请先登录后进入合作生态。</p>
      </div>
    );
  }

  const current = orgs.find((o) => o.org.id === selectedId) ?? orgs[0];
  const splitNum = Number(splitPct);
  const splitExceeded = splitPct.trim() !== "" && (Number.isNaN(splitNum) || splitNum < 0 || splitNum > 15);
  const capabilities: string[] = [];
  if (capPromotion) capabilities.push("promotion");
  if (capTeam) capabilities.push("team_management");

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-8" data-testid="partners-page">
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--color-duo-eel)]">
          <Handshake className="size-6 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 合作生态
        </h1>
        <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
          任何人可自助创建合作组织、随时进退；平台只收低佣平台暂存存证费，组织内部如何分润由团队长与队员电子签约 ≤15% 确认。
        </p>
        {note && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]" role="status" data-testid="partners-note">{note}</p>}
      </section>

      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="partner-create-card">
        <h2 className="text-base font-bold text-[var(--color-duo-eel)]">创建我的合作组织</h2>
        <div className="mt-3 space-y-2">
          <div>
            <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="partner-name">组织名称</label>
            <input id="partner-name" data-testid="partner-name" className={inputCls} value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="如：幸福驿站 / 张师傅服务队" autoComplete="off" />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="partner-type">组织类型</label>
            <select id="partner-type" data-testid="partner-type" className={inputCls} value={orgType} onChange={(e) => setOrgType(e.target.value)}>
              {ORG_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
          <fieldset>
            <legend className="mb-1 text-sm font-medium text-[var(--color-duo-wolf)]">开启能力模块（至少一项）</legend>
            <div className="flex flex-wrap gap-3">
              <label className="flex min-h-[44px] items-center gap-2 text-sm text-[var(--color-duo-eel)]">
                <input type="checkbox" data-testid="partner-cap-promotion" className="size-5 accent-[var(--color-duo-blue)]" checked={capPromotion} onChange={(e) => setCapPromotion(e.target.checked)} />
                获客推广
              </label>
              <label className="flex min-h-[44px] items-center gap-2 text-sm text-[var(--color-duo-eel)]">
                <input type="checkbox" data-testid="partner-cap-team" className="size-5 accent-[var(--color-duo-blue)]" checked={capTeam} onChange={(e) => setCapTeam(e.target.checked)} />
                供给团队管理
              </label>
            </div>
          </fieldset>
          <button
            type="button"
            data-testid="partner-create-btn"
            disabled={busy === "create" || capabilities.length === 0}
            onClick={() => {
              void act("create", async () => {
                const { ok, body } = await apiJson<{ error?: string }>("/api/partners", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ name: orgName.trim(), orgType, capabilities }),
                });
                return { ok, msg: ok ? "组织创建成功，已生成专属推广码，可在下方查看。" : body?.error || "创建失败，请填写名称并至少勾选一项能力。" };
              });
            }}
            className={`${btnCls} bg-[var(--color-duo-green)] text-neutral-900`}
          >
            创建组织
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-[var(--color-duo-swan)] pt-4">
          <div className="min-w-0 flex-1">
            <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="partner-join-code">扫推广码入队</label>
            <input id="partner-join-code" data-testid="partner-join-code" className={inputCls} value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="输入组织专属推广码" autoComplete="off" />
          </div>
          <button
            type="button"
            data-testid="partner-join-btn"
            disabled={busy === "join"}
            onClick={() => {
              void act("join", async () => {
                const { ok, body } = await apiJson<{ error?: string }>("/api/partners/join", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ promoCode: joinCode.trim() }),
                });
                return { ok, msg: ok ? "已加入组织，请在下方确认内部分配比例完成电子签约。" : body?.error || "入队失败，请核对推广码。" };
              });
            }}
            className={`${btnCls} border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]`}
          >
            加入组织
          </button>
        </div>
      </section>

      {orgs.length > 0 && (
        <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="partner-detail-card">
          {orgs.length > 1 && (
            <div className="mb-3">
              <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="partner-select">选择组织</label>
              <select id="partner-select" data-testid="partner-select" className={inputCls} value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
                {orgs.map((o) => (
                  <option key={o.org.id} value={o.org.id}>{o.org.name}（{o.myRole === "leader" ? "团队长" : "队员"}）</option>
                ))}
              </select>
            </div>
          )}

          {current && (
            <>
              <h2 className="text-base font-bold text-[var(--color-duo-eel)]" data-testid="partner-current-name">{current.org.name}</h2>
              <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {ORG_TYPE_OPTIONS.find((o) => o.value === current.org.org_type)?.label ?? current.org.org_type}
                {" · "}{current.myRole === "leader" ? "我是团队长" : "我是队员"}
                {current.org.capabilities?.length ? ` · 能力：${current.org.capabilities.map((c) => (c === "promotion" ? "获客推广" : "供给团队管理")).join("、")}` : ""}
              </p>
              <p className="mt-1 text-xs leading-5 text-[var(--color-duo-hare)]">
                培育期：组织创建起 {current.org.cultivation_days ?? 90} 天内且前 {current.org.cultivation_max_orders ?? 10} 单推广订单有效（可配）。新人扫码注册享非现金安心升级礼（首单保障升级/优先卡），不发可套现券。
              </p>

              <div className="mt-3 rounded-2xl bg-[var(--color-duo-polar)] px-4 py-3" data-testid="partner-promo-box">
                <p className="text-sm text-[var(--color-duo-eel)]">
                  专属推广码 <b data-testid="partner-promo-code">{current.org.promo_code}</b>
                </p>
                <p className="mt-1 break-all text-xs text-[var(--color-duo-wolf)]">
                  分享链接：{origin}/?partner_promo={current.org.promo_code}
                </p>
                <div className="mt-2">
                  <ShareQrPoster
                    url={`${origin}/?partner_promo=${current.org.promo_code}`}
                    title={`${current.org.name} · 合作组织`}
                    subtitle="扫码注册加入享非现金安心升级礼（首单保障升级/优先卡）"
                    buttonLabel="推广海报"
                    testId="partner-share-qr-btn"
                  />
                </div>
              </div>

              <div className="mt-4 rounded-2xl border border-[var(--color-duo-swan)] p-4">
                <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]">
                  <Users className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 内部分配比例电子签约
                </h3>
                <p className="mt-1 text-xs leading-5 text-[var(--color-duo-hare)]">
                  平台建议 5%~15%（参考 10%），上限 15% 硬拦截；结算时从队员净得中按已签比例拆给团队长，队员可随时退出恢复单体。
                </p>
                {current.myRole !== "leader" && (
                  <p className="mt-1 text-sm text-[var(--color-duo-wolf)]" data-testid="partner-my-agreed">
                    {current.agreedSplitPct == null ? "尚未确认比例，请在下方输入后电子确认。" : `已确认比例：${current.agreedSplitPct}%`}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <label className="mb-1 block text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="partner-split-pct">团队长分润比例 %（≤15）</label>
                    <input
                      id="partner-split-pct"
                      data-testid="partner-split-pct"
                      className={inputCls}
                      value={splitPct}
                      onChange={(e) => setSplitPct(e.target.value)}
                      inputMode="decimal"
                      aria-invalid={splitExceeded}
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="partner-agree-btn"
                    disabled={busy === "agree" || splitExceeded || current.myRole === "leader"}
                    onClick={() => {
                      void act("agree", async () => {
                        const { ok, body } = await apiJson<{ error?: string }>("/api/partners/members", {
                          method: "POST",
                          headers: { "content-type": "application/json" },
                          body: JSON.stringify({ orgId: current.org.id, action: "agree", pct: splitNum }),
                        });
                        return { ok, msg: ok ? `已电子确认 ${splitNum}% 分润比例，并留同意时间戳。` : body?.error || "确认失败。" };
                      });
                    }}
                    className={`${btnCls} bg-[var(--color-duo-green)] text-neutral-900`}
                  >
                    电子确认签署
                  </button>
                </div>
                {splitExceeded && (
                  <p className="mt-1 text-sm font-medium text-red-600" role="alert" data-testid="partner-split-error">
                    分润比例须在 0–15% 之间，超过上限无法签署。
                  </p>
                )}
                {current.myRole === "leader" && (
                  <p className="mt-1 text-xs leading-5 text-[var(--color-duo-hare)]">团队长无需确认自身比例，等待队员在各自账号确认。</p>
                )}
              </div>

              <h3 className="mt-4 flex items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]">
                <QrCode className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 团队成员
              </h3>
              {members.length === 0 ? (
                <p className="mt-1 text-sm text-[var(--color-duo-wolf)]" data-testid="partner-members-empty">暂无其他成员，把推广码分享给师傅扫码入队。</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {members.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm text-[var(--color-duo-eel)]" data-testid={`partner-member-${m.user_id}`}>
                      <span className="font-medium">{m.user_id.slice(0, 8)}</span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-xs text-[var(--color-duo-wolf)]">{m.role === "leader" ? "团队长" : "队员"}</span>
                      <span className="text-xs text-[var(--color-duo-wolf)]">
                        {m.agreed_split_pct == null ? "比例待确认" : `已签 ${m.agreed_split_pct}%`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {current.myRole !== "leader" && (
                <button
                  type="button"
                  data-testid="partner-leave-btn"
                  disabled={busy === "leave"}
                  onClick={() => {
                    void act("leave", async () => {
                      const { ok, body } = await apiJson<{ error?: string }>("/api/partners/members", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ orgId: current.org.id, action: "leave" }),
                      });
                      return { ok, msg: ok ? "已退出团队，恢复单体接单；后续结算不再拆账。" : body?.error || "退出失败。" };
                    });
                  }}
                  className={`${btnCls} mt-3 border border-red-200 bg-white text-red-600`}
                >
                  <LogOut className="mr-1 size-4" aria-hidden="true" /> 退出团队恢复单体接单
                </button>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
