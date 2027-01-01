/** 全站重整第 6 批自 ContractWorkspace 抽出的数据加载（loadAll + 实时联动 + 画廊/券预读/倒计时 effects）。 */
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import type { ContractRow, FeeWaiverPreviewState, MilestoneRow, ReviewInfo, SplitRow } from "./contract-workspace-shared";
import type { FamilyViewData } from "./FamilyContractSafeView";

export interface ContractDataInput {
  contractId: string;
  contract: ContractRow | null;
  milestones: MilestoneRow[];
  setContract: Dispatch<SetStateAction<ContractRow | null>>;
  setDemandStatus: Dispatch<SetStateAction<string | null>>;
  setDemandTitle: Dispatch<SetStateAction<string>>;
  setDemandProtocolId: Dispatch<SetStateAction<string | null>>;
  setErr: Dispatch<SetStateAction<string>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setMilestones: Dispatch<SetStateAction<MilestoneRow[]>>;
  setNames: Dispatch<SetStateAction<Record<string, string>>>;
  setReviewInfo: Dispatch<SetStateAction<ReviewInfo>>;
  setSplits: Dispatch<SetStateAction<SplitRow[]>>;
  setExactAddressShow: Dispatch<SetStateAction<string | null>>;
  setPublicAreaShow: Dispatch<SetStateAction<string | null>>;
  setAddressHidden: Dispatch<SetStateAction<boolean>>;
  setBlockedIds: Dispatch<SetStateAction<string[]>>;
  setOnlineOnlyShow: Dispatch<SetStateAction<boolean>>;
  setEscrowReceipt: Dispatch<SetStateAction<{ channel: string | null; amount: number | null; provider_payment_id: string | null; created_at: string } | null>>;
  setArrivalConfirmedAt: Dispatch<SetStateAction<string | null>>;
  setArrivalCodeShow: Dispatch<SetStateAction<string | null>>;
  setArrivalDistanceM: Dispatch<SetStateAction<number | null>>;
  setMyReviewState: Dispatch<SetStateAction<"none" | "blind" | "done">>;
  setReviewUnlockAt: Dispatch<SetStateAction<string | null>>;
  setReviewCooldown: Dispatch<SetStateAction<boolean>>;
  setProofGallery: Dispatch<SetStateAction<Record<string, { images: string[]; description: string }>>>;
  setFeeWaiverPreview: Dispatch<SetStateAction<FeeWaiverPreviewState | null>>;
  setNowMs: Dispatch<SetStateAction<number>>;
}

export function useContractData(input: ContractDataInput) {
  const { contractId, contract, milestones, setContract, setDemandStatus, setDemandTitle, setDemandProtocolId, setErr, setLoading, setMilestones, setNames, setReviewInfo, setSplits, setExactAddressShow, setPublicAreaShow, setAddressHidden, setBlockedIds, setOnlineOnlyShow, setEscrowReceipt, setArrivalConfirmedAt, setArrivalCodeShow, setArrivalDistanceM, setMyReviewState, setReviewUnlockAt, setReviewCooldown, setProofGallery, setFeeWaiverPreview, setNowMs } = input;
  // 13B 合同级实时联动：对方操作后无需手动刷新（contracts/分期行/争议变更 → 本页增量重拉，含切后台补拉基线）。
  const loadAllRef = useRef<() => Promise<void>>(async () => {});
  // 第2-1A刀：浏览器直查被 RLS 拦下的家属视图数据（命中时父级改渲染 FamilyContractSafeView）。
  const [familyView, setFamilyView] = useState<FamilyViewData | null>(null);
  useRealtimeSync({
    channelName: `contract-page:${contractId ?? "none"}`,
    subscriptions: [
      { table: "contracts", filter: contractId ? `id=eq.${contractId}` : undefined },
      { table: "milestone_schedules", filter: contractId ? `contract_id=eq.${contractId}` : undefined },
      { table: "disputes", filter: contractId ? `contract_id=eq.${contractId}` : undefined },
    ].filter((s) => !!contractId && !!s.filter) as Array<{ table: string; filter: string }>,
    onChange: () => {
      void loadAllRef.current();
    },
    enabled: !!contractId,
  });

  const loadAll = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !contractId) return;
    const { data: c } = await sb.from("contracts").select("*").eq("id", contractId).maybeSingle();
    if (!c) {
      // 第2-1A刀：直查为空时自动尝试一次家属安全读口（同家庭户主/代付人）——200 则由父级渲染安心视图。
      try {
        const r = await fetch(`/api/contracts/${contractId}/family-view`);
        if (r.ok) {
          const j = (await r.json().catch(() => null)) as { view?: FamilyViewData } | null;
          if (j?.view) {
            setFamilyView(j.view);
            setLoading(false);
            return;
          }
        }
      } catch {
        /* 家属读口不可用回落原无权提示 */
      }
      setErr("合同不存在或无权查看。");
      setLoading(false);
      return;
    }
    setFamilyView(null);
    const crow = c as ContractRow;
    setContract(crow);
    // 批15 服务地址受控读口：结案满 24h / 拉黑后服务端永久脱敏（前端不再直查协议行）
    try {
      const ar = await fetch(`/api/contracts/${contractId}/fulfill-address`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null) as { hidden?: boolean; onlineOnly?: boolean; exactAddress?: string | null; publicArea?: string | null } | null;
      if (ar) {
        setExactAddressShow(ar.hidden ? null : (ar.exactAddress ?? null));
        setPublicAreaShow(ar.publicArea ?? null);
        setAddressHidden(ar.hidden === true);
        setOnlineOnlyShow(ar.onlineOnly === true);
      }
    } catch {
      /* 地址读取失败不阻断合同页 */
    }

    // 批15 黑名单（我拉黑的人）：驱动门牌即时隐藏与聊天锁死
    void fetch("/api/blocks")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { blocks?: Array<{ blockedId: string }> } | null) => {
        if (j?.blocks) setBlockedIds(j.blocks.map((b) => b.blockedId));
      })
      .catch(() => {});
    // 模块4 平台暂存凭证：已付款到平台暂存后拉支付状态读口取首笔成功流水
    if (crow.fund_status && crow.fund_status !== "PENDING_HELD" && crow.fund_status !== "PENDING") {
      try {
        const rr = await fetch(`/api/payment/status/${contractId}`);
        if (rr.ok) {
          const jj = (await rr.json().catch(() => null)) as { payments?: Array<{ channel: string | null; amount: number | null; status: string; provider_payment_id: string | null; created_at: string }> } | null;
          const okRow = (jj?.payments ?? []).find((p) => p.status === "SUCCEEDED");
          setEscrowReceipt(okRow ?? null);
        }
      } catch {
        /* 凭证读取失败不阻断合同页 */
      }
    }
    if (crow.demand_id) {
      const { data: d } = await sb
        .from("demands")
        .select("status, title, protocol_id, arrival_confirmed_at, arrival_code, arrival_distance_m")
        .eq("id", crow.demand_id)
        .maybeSingle();
      if (d) {
        const dd = d as { status: string; title: string; protocol_id?: string | null; arrival_confirmed_at?: string | null; arrival_code?: string | null; arrival_distance_m?: number | null };
        setDemandStatus(dd.status); setDemandTitle(dd.title); setDemandProtocolId(dd.protocol_id ?? null);
        setArrivalConfirmedAt(dd.arrival_confirmed_at ?? null); setArrivalCodeShow(dd.arrival_code ?? null); setArrivalDistanceM(dd.arrival_distance_m ?? null);
      }
    }
    // 模块7 评价统一读口：走服务端双盲接口（批15 起只回本人回执，对方内容永不下发本页）
    const revFetch = fetch(`/api/contracts/${contractId}/review`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null) as Promise<{ myState?: string; myRating?: number | null; peerSubmitted?: boolean; onWall?: boolean; peerReplyOnMine?: string | null; reviewUnlockAt?: string | null } | null>;
    const [{ data: ms }, revJson, { data: sp }] = await Promise.all([
      sb.from("milestone_schedules").select("id, title, amount, step_number, status, auto_confirm_at, submitted_at, revision_count, revision_comment").eq("contract_id", contractId).order("step_number", { ascending: true }),
      revFetch,
      sb.from("split_records").select("id, receiver_type, split_amount, status").eq("order_no", contractId),
    ]);
    if (revJson) {
      setMyReviewState((revJson.myState as "none" | "blind" | "done") ?? "none");
      setReviewInfo({
        myRating: revJson.myRating ?? null,
        peerSubmitted: revJson.peerSubmitted === true,
        onWall: revJson.onWall === true,
        peerReplyOnMine: revJson.peerReplyOnMine ?? null,
      });
      setReviewUnlockAt(revJson.reviewUnlockAt ?? null);
      setReviewCooldown(
        !!revJson.reviewUnlockAt && Number.isFinite(Date.parse(revJson.reviewUnlockAt)) && Date.parse(revJson.reviewUnlockAt) > Date.now(),
      );
    }
    if (ms) setMilestones(ms as MilestoneRow[]);
    if (sp) setSplits(sp as SplitRow[]);
    const pids = [crow.customer_id, crow.provider_id, crow.modified_by]
      .filter(Boolean) as string[];
    if (pids.length > 0) {
      // 模块1：对方名字改走公开信任名片 DTO（浏览器直查他人 profiles 受 RLS 锁死恒空）。
      const uniq = [...new Set(pids)];
      const entries = await Promise.all(
        uniq.map(async (pid) => {
          try {
            const r = await fetch(`/api/users/${pid}/trust-profile`);
            if (!r.ok) return null;
            const j = (await r.json().catch(() => null)) as { trustProfile?: { displayName?: string } } | null;
            return j?.trustProfile?.displayName ? ([pid, j.trustProfile.displayName] as const) : null;
          } catch {
            return null;
          }
        }),
      );
      const map: Record<string, string> = {};
      for (const e of entries) if (e) map[e[0]] = e[1];
      setNames(map);
    }
    setLoading(false);
    // setter 均为 useState 稳定引用，列全以满足 React Compiler 手工记忆校验（值不变）。
  }, [contractId, setContract, setDemandStatus, setDemandTitle, setDemandProtocolId, setErr, setLoading, setMilestones, setNames, setReviewInfo, setSplits, setExactAddressShow, setPublicAreaShow, setAddressHidden, setBlockedIds, setOnlineOnlyShow, setEscrowReceipt, setArrivalConfirmedAt, setArrivalCodeShow, setArrivalDistanceM, setMyReviewState, setReviewUnlockAt, setReviewCooldown]);

  // 模块5 原图画廊：已交验期拉存证真图与说明（买家核对凭证第一现场）
  useEffect(() => {
    const submitted = milestones.filter((m) => m.status === "SUBMITTED" || m.status === "RELEASED");
    if (submitted.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const m of submitted) {
        if (m.id.startsWith("__")) continue;
        try {
          const r = await fetch(`/api/contracts/${contractId}/inspect-proof?milestoneId=${encodeURIComponent(m.id)}`);
          if (!r.ok) continue;
          const j = (await r.json().catch(() => null)) as { images?: string[]; description?: string } | null;
          if (!cancelled && j?.images?.length) {
            setProofGallery((prev) => ({ ...prev, [m.id]: { images: j.images ?? [], description: j.description ?? "" } }));
          }
        } catch {
          /* 画廊读取失败不阻断验收主链 */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [milestones, contractId]);

  useEffect(() => {
    loadAllRef.current = loadAll;
    let cancelled = false;
    void (async () => {
      await loadAll();
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  // 批20 D：免服务费券/豁免卡预读（独立 effect，不侵入 loadAll memoization；失败按无券静默）
  useEffect(() => {
    if (!contractId) return;
    let cancelled = false;
    queueMicrotask(() => {
      void fetch(`/api/contracts/${contractId}/fee-waiver-preview`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!cancelled && j && typeof j.available === "boolean") setFeeWaiverPreview(j);
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [contractId]);

  // 付款倒计时每秒跳动
  useEffect(() => {
    if (!contract || contract.fund_status !== "PENDING_HELD" || !contract.payment_deadline) return;
    const raf = requestAnimationFrame(() => setNowMs(Date.now()));
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(t);
    };
  }, [contract?.fund_status, contract?.payment_deadline, contract]);
  return { loadAll, familyView };
}
