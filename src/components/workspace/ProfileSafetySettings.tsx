"use client";

/**
 * 批15 个人中心安全设置：紧急联系人（SOS 亲友通知源头，最多 3 位）+ 黑名单管理。
 * 数据走 /api/profile/emergency-contacts 与 /api/blocks，严格本人行校验。
 */
import { useCallback, useEffect, useState } from "react";
import { ShieldCheck, Siren } from "lucide-react";

interface EmergencyContact {
  id: string;
  name: string;
  phone: string;
  relation: string | null;
  auto_share: boolean;
}

interface BlockRow {
  blockedId: string;
  blockedName: string;
  creditScore: number | null;
}

const inputCls =
  "min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]";

export default function ProfileSafetySettings() {
  const [contacts, setContacts] = useState<EmergencyContact[]>([]);
  const [blocks, setBlocks] = useState<BlockRow[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [relation, setRelation] = useState("");
  const [autoShare, setAutoShare] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const [cRes, bRes] = await Promise.all([
        fetch("/api/profile/emergency-contacts"),
        fetch("/api/blocks"),
      ]);
      const cj = (await cRes.json().catch(() => null)) as { contacts?: EmergencyContact[] } | null;
      if (cRes.ok && cj?.contacts) setContacts(cj.contacts);
      const bj = (await bRes.json().catch(() => null)) as { blocks?: BlockRow[] } | null;
      if (bRes.ok && bj?.blocks) setBlocks(bj.blocks);
    } catch {
      /* 安全设置加载失败静默（表单仍可重试） */
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const addContact = async () => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await fetch("/api/profile/emergency-contacts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), phone: phone.trim(), relation: relation.trim() || undefined, autoShare }),
      });
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setMsg(j?.error ?? "添加失败，请稍后重试");
        return;
      }
      setName("");
      setPhone("");
      setRelation("");
      setMsg("紧急联系人已保存，SOS 触发时将第一时间通知 TA。");
      await load();
    } catch {
      setMsg("网络异常，添加失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  const removeContact = async (id: string) => {
    await fetch(`/api/profile/emergency-contacts?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    await load();
  };

  const unblock = async (blockedId: string) => {
    await fetch(`/api/blocks?blockedId=${encodeURIComponent(blockedId)}`, { method: "DELETE" }).catch(() => {});
    await load();
  };

  return (
    <>
      <section id="emergency-contacts" className="rounded-2xl border-2 border-[var(--color-duo-swan)] bg-white p-5" data-testid="emergency-contacts-section">
        <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-eel)]">
          <Siren className="size-5 text-red-600" aria-hidden="true" />
          紧急联系人（SOS 亲友通知）
        </h2>
        <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
          触发 SOS 后将第一时间给以下亲友发求助短信（含行程守护链接）；上门单可自动共享行程。最多 3 位，仅本人可见。
        </p>
        {contacts.length === 0 ? (
          <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="emergency-contacts-empty">
            还未设置紧急联系人——遇到危险时平台只能通知值班，亲友无法第一时间收到求助。
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {contacts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm" data-testid={`ec-item-${c.id}`}>
                <span className="font-bold text-[var(--color-duo-eel)]">{c.name}</span>
                {c.relation && <span className="text-[var(--color-duo-wolf)]">（{c.relation}）</span>}
                <span className="font-mono text-[var(--color-duo-wolf)]">{c.phone}</span>
                {c.auto_share && <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]">上门单自动共享行程</span>}
                <button
                  type="button"
                  data-testid={`ec-delete-${c.id}`}
                  onClick={() => void removeContact(c.id)}
                  className="ml-auto inline-flex min-h-[36px] items-center rounded-full border border-red-300 bg-white px-3 text-xs font-bold text-red-700 active:scale-[0.98]"
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <input aria-label="紧急联系人姓名" data-testid="ec-name-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="姓名（如：妈妈）" className={inputCls} />
          <input aria-label="紧急联系人手机号" data-testid="ec-phone-input" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))} placeholder="11 位手机号" inputMode="tel" className={inputCls} />
          <input aria-label="与联系人关系" data-testid="ec-relation-input" value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="关系（可选）" className={inputCls} />
        </div>
        <label className="mt-2 inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]">
          <input type="checkbox" data-testid="ec-autoshare-toggle" checked={autoShare} onChange={(e) => setAutoShare(e.target.checked)} className="size-4" />
          上门单自动共享行程给亲友
        </label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="ec-add-btn"
            title="请先填写姓名与 11 位手机号"
            disabled={busy || !name.trim() || phone.trim().length < 11}
            onClick={() => void addContact()}
            className="inline-flex min-h-[44px] items-center rounded-full bg-red-600 px-5 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
          >
            {busy ? "保存中…" : "添加紧急联系人"}
          </button>
          {msg && <span className="text-sm text-[var(--color-duo-blue-ink)]" role="status">{msg}</span>}
        </div>
      </section>

      <section className="rounded-2xl border-2 border-[var(--color-duo-swan)] bg-white p-5" data-testid="blocks-section">
        <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-eel)]">
          <ShieldCheck className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
          黑名单（不再与 TA 匹配）
        </h2>
        <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
          拉黑后立即互屏：不再互相推送/接单/报价，历史门牌隐藏、历史聊天锁死。在对方名片或已结算合同页可拉黑。
        </p>
        {blocks.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--color-duo-wolf)]" data-testid="blocks-empty">黑名单是空的，一切正常。</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {blocks.map((b) => (
              <li key={b.blockedId} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm" data-testid={`block-row-${b.blockedId}`}>
                <span className="font-bold text-[var(--color-duo-eel)]">{b.blockedName}</span>
                {b.creditScore != null && <span className="text-[var(--color-duo-wolf)]">信用 {b.creditScore}</span>}
                <button
                  type="button"
                  data-testid={`unblock-${b.blockedId}`}
                  onClick={() => void unblock(b.blockedId)}
                  className="ml-auto inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] active:scale-[0.98]"
                >
                  解除拉黑
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
