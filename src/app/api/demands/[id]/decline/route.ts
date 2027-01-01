import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import {
  dispatchMatchedWaves,
  loadFamiliarProviderIds,
  maybeAdvanceWave2,
  recordDispatchDecline,
} from "@/lib/dispatch/wave-dispatch";
import { isTargetProtected } from "@/lib/demand/targeted";

/**
 * 服务方拒单（第 5 批）：记录对当前波次需求的拒单信号；仅 wave1 候选计入联动——
 * Top3 全拒或全离线时经 CAS 立即提前推送第二波。非波次候选/无波次行幂等返回不误报。
 * POST /api/demands/[id]/decline {} → { ok, recorded, wave2Advanced }
 *
 * 第2-2A刀定向释放分支：保护期内由定向目标方拒单时，同步清空定向锁定（等效 make-public）
 * 并触发常规波次派单 + 大白话通知需求方与同家庭代付人，破除定向单死锁。
 */
export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const demandId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  try {
    // 定向保护期内由目标方拒单 → 立即释放转公开（best-effort 全程吞错回落普通拒单记录）。
    try {
      const { data: dRow } = await svc
        .from("demands")
        .select("id, demander_id, customer_id, account_group_id, target_provider_id, created_at, protocol_id")
        .eq("id", demandId)
        .maybeSingle();
      const d = dRow as {
        demander_id?: string | null; customer_id?: string | null; account_group_id?: string | null;
        target_provider_id?: string | null; created_at?: string | null; protocol_id?: string | null;
      } | null;
      let bizTarget: string | null = null;
      let protoCategoryFields: Record<string, unknown> = {};
      let protoCoreFields: Record<string, unknown> = {};
      if (d?.protocol_id) {
        const { data: proto } = await svc
          .from("protocols")
          .select("category_fields, core_fields")
          .eq("id", d.protocol_id)
          .maybeSingle();
        const p = proto as { category_fields?: Record<string, unknown>; core_fields?: Record<string, unknown> } | null;
        protoCategoryFields = p?.category_fields ?? {};
        protoCoreFields = p?.core_fields ?? {};
        const bt = ((protoCategoryFields.bizParams ?? {}) as Record<string, unknown>).targetProviderId;
        bizTarget = typeof bt === "string" ? bt : null;
      }
      const targetId = d?.target_provider_id ?? bizTarget;
      if (d && targetId && targetId === user.id && isTargetProtected(d.created_at ?? null, Date.now())) {
        await recordDispatchDecline(svc, demandId, user.id).catch(() => null);
        await svc.from("demands").update({ target_provider_id: null }).eq("id", demandId).eq("target_provider_id", targetId);
        if (d.protocol_id) {
          const biz = { ...(((protoCategoryFields.bizParams ?? {}) as Record<string, unknown>) ?? {}) };
          delete biz.targetProviderId;
          await svc
            .from("protocols")
            .update({ category_fields: { ...protoCategoryFields, bizParams: biz } })
            .eq("id", d.protocol_id)
            .then(() => {}, () => {});
        }
        // 常规波次派单：重新走匹配路由（排除刚拒单的目标方与发单人），与发单 autoMatch 同口径。
        let familiarHit = false;
        try {
          const { routeProtocol } = await import("@/modules/m06-matching-routing/matcher");
          const lat = typeof protoCategoryFields.latitude === "number" ? protoCategoryFields.latitude : null;
          const lng = typeof protoCategoryFields.longitude === "number" ? protoCategoryFields.longitude : null;
          const category = typeof protoCategoryFields.category === "string" ? protoCategoryFields.category : null;
          const matched = await routeProtocol({ protocolId: d.protocol_id ?? "", latitude: lat ?? 0, longitude: lng ?? 0, category: category ?? "" });
          const buyerId = d.customer_id ?? d.demander_id ?? null;
          const infos = (matched?.candidates ?? []).filter(
            (c: { providerId: string }) => c.providerId !== user.id && c.providerId !== buyerId,
          );
          if (buyerId && infos.length > 0) {
            const { fixed, favorites } = await loadFamiliarProviderIds(svc, buyerId, d.account_group_id ?? null);
            familiarHit = infos.some((c: { providerId: string }) => fixed.has(c.providerId) || favorites.has(c.providerId));
          }
          const bizParams = (protoCategoryFields.bizParams ?? {}) as Record<string, unknown>;
          const title = typeof protoCoreFields.title === "string" ? protoCoreFields.title : "新需求";
          await dispatchMatchedWaves(svc, {
            demandId,
            protocolId: d.protocol_id ?? "",
            title,
            isMultiQuote: bizParams.quoteMode === "B",
            infos,
          });
        } catch {
          /* 派单重算失败不回滚已释放的定向锁定，大厅仍可见该单 */
        }
        // 大白话通知需求方与同家庭代付人（去重、排除拒单方）。
        try {
          const targets = new Set<string>();
          const buyerId = d.customer_id ?? d.demander_id ?? null;
          if (buyerId) targets.add(buyerId);
          if (d.account_group_id) {
            const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
              svc.from("group_members").select("user_id, member_role").eq("group_id", d.account_group_id),
              svc.from("account_groups").select("owner_user_id").eq("id", d.account_group_id).maybeSingle(),
            ]);
            const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
            if (ownerId) targets.add(ownerId);
            for (const m of (memberRows ?? []) as Array<{ user_id: string; member_role: string }>) {
              if (m.member_role === "payer_admin") targets.add(m.user_id);
            }
          }
          targets.delete(user.id);
          if (targets.size > 0) {
            await svc.from("notifications").insert(
              [...targets].map((uid) => ({
                user_id: uid,
                title: "定向邀约已转公开",
                content:
                  "您指定的服务者暂不便接单，已自动为您转推公开大厅，并优先唤醒同小区其他合适人选。" +
                  (familiarHit ? "已优先通知备选熟人。" : ""),
                type: "demand_match",
                link_url: "/?view=provider",
                metadata: { category: "order", demandId, targetedReleased: true },
              })),
            );
          }
        } catch {
          /* 释放通知失败不回滚释放与派单 */
        }
        return NextResponse.json({ ok: true, recorded: true, targetReleased: true, wave2Advanced: false });
      }
    } catch {
      /* 定向释放预检失败回落普通拒单记录 */
    }

    const rec = await recordDispatchDecline(svc, demandId, user.id);
    if (!rec.recorded && rec.reason !== "already_declined") {
      return NextResponse.json({ ok: true, recorded: false, reason: rec.reason, wave2Advanced: false });
    }
    const advanced = rec.reason === "already_declined" ? false : await maybeAdvanceWave2(svc, demandId);
    return NextResponse.json({ ok: true, recorded: true, wave2Advanced: advanced });
  } catch (e) {
    const message = e instanceof Error ? e.message : "decline failed";
    return NextResponse.json({ ok: false, error: message, code: "DECLINE_FAILED" }, { status: 500 });
  }
});
