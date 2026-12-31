import { NextResponse } from "next/server";
import { triggerSOS } from "@/modules/m10-sos/sos-service";
import { withAuth } from "@/lib/api-auth";
// P0-2 收编：危机链路经 base 确定性引擎（src/base/safe/crisis-tracker.ts）——
// 触发即初始化升级链（TRIGGERED + EPA 通知载荷）+ 位置面包屑入审计轨迹。
import {
  triggerCrisisEscalation,
  type ISosForensicSnapshot,
} from "@/base/safe/crisis-tracker";
// P1-3：权威存证哈希 SSOT（批次 3b「A 写 B 验」——客户端预指纹不可信，服务端重算固化）。
import { computeEvidenceHash } from "@/base/safe/evidence-chain";
import { getServiceClient } from "@/lib/supabase-client";

const VALID_LEVELS = [0, 1, 2, 3];

export const POST = withAuth(async (request: Request, user) => {
  try {
    const body = await request.json();
    const { protocolId, latitude, longitude, note, waveId, snapshot } =
      body as {
        userId?: string;
        protocolId?: string;
        latitude?: number;
        longitude?: number;
        note?: string;
        waveId?: string | null;
        snapshot?: ISosForensicSnapshot | null;
      };

    // Phase0 F-02：触发人身份只认登录会话。body 自报 userId 与会话不一致 → 403；
    // 后续冻结/扣信用的作用对象恒为会话用户本人，杜绝任意路人替他人拉 SOS。
    const bodyUserId = (body as { userId?: string }).userId;
    if (bodyUserId && bodyUserId !== user.id) {
      return NextResponse.json({ error: "forbidden-user-mismatch" }, { status: 403 });
    }
    const userId = user.id;

    // 有单场景再验当事方：协议行 demander 或需求行 matched_provider 与会话不一致 → 403。
    // 注：protocols.provider_id 现行建约不写（恒空），服务方身份以需求行 matched_provider_id 为准；
    // 查询异常不阻断报警本身（宪法 #10）。第1A刀：同次读取捕获真实接单人透传 triggerSOS 停单。
    let matchedProviderId: string | null = null;
    if (protocolId) {
      try {
        const svc0 = getServiceClient();
        const { data: proto } = await svc0
          .from("protocols")
          .select("demander_id, provider_id")
          .eq("id", protocolId)
          .maybeSingle();
        const p = proto as { demander_id?: string | null; provider_id?: string | null } | null;
        const { data: dem } = await svc0
          .from("demands")
          .select("demander_id, matched_provider_id")
          .eq("protocol_id", protocolId)
          .maybeSingle();
        const d = dem as { demander_id?: string | null; matched_provider_id?: string | null } | null;
        matchedProviderId = d?.matched_provider_id ?? null;
        const parties = [p?.demander_id, p?.provider_id, d?.demander_id, d?.matched_provider_id].filter(Boolean);
        if (parties.length > 0 && !parties.includes(user.id)) {
          return NextResponse.json({ error: "forbidden-not-party" }, { status: 403 });
        }
      } catch {
        /* 当事方核验不可用时继续走触发链（报警优先） */
      }
    }

    const lat = Number.isFinite(latitude) ? Number(latitude) : 0;
    const lng = Number.isFinite(longitude) ? Number(longitude) : 0;
    const rawLevel = Number((body as { level?: unknown }).level);
    const level = (VALID_LEVELS.includes(rawLevel) ? rawLevel : 3) as 0 | 1 | 2 | 3;

    // 有单场景（协议键）：M10 五步链——冻结订单 + 平台值班/紧急联系人/暂停接单。
    let frozenAt: string | null = null;
    let contactNotice: { contactsFound: number; smsDelivered: boolean; cardText: string } | null = null;
    const silent = (body as { silent?: unknown }).silent === true;
    if (protocolId) {
      const result = await triggerSOS({
        userId, protocolId, latitude: lat, longitude: lng, silent,
        ...(matchedProviderId ? { providerId: matchedProviderId } : {}),
      });
      frozenAt = result.frozenAt;
      // 批15：未真实递达亲友时回标准求助短信卡片（前端一键复制手动发出）
      if (!result.smsDelivered) {
        contactNotice = {
          contactsFound: result.contactsFound,
          smsDelivered: false,
          cardText: `【SOS紧急求助】我触发了安全求助，最后位置 ${lat},${lng}（地图 https://maps.google.com/?q=${lat},${lng}）${result.sharePath ? `，行程守护 ${result.sharePath}` : ""}，时间 ${new Date().toLocaleString("zh-CN", { hour12: false })}。请立即电话联系我确认安全。`,
        };
      } else {
        contactNotice = { contactsFound: result.contactsFound, smsDelivered: true, cardText: "" };
      }
    }

    // 权威存证哈希重算（evidence-chain SSOT 规范公式，64 位 hex 防篡改）。
    const eventType = "CRISIS_SOS_TRIGGERED";
    const timestamp = new Date().toISOString();
    const chainKey = waveId ?? protocolId ?? undefined;
    const payloadForHash = snapshot ?? { latitude: lat, longitude: lng, note: note ?? "" };
    const authoritativeHash = computeEvidenceHash(
      chainKey,
      eventType,
      payloadForHash,
      "GENESIS",
      timestamp
    );

    // 危机升级链初始化（TRIGGERED 阶段 + EPA 分诊通知载荷）
    // + 触发点位置面包屑（FIFO 轨迹，非法坐标由 base 拒绝）。
    const nowMs = Date.now();
    const escalation = triggerCrisisEscalation(
      String(snapshot?.crisisId ?? `sos-${userId}-${nowMs}`),
      nowMs,
      level,
    );

    // 有单场景 best-effort 锚点落盘 order_state_logs（hook_payload JSONB 承载快照与权威哈希；
    // 服务端 service client 权威写绕过 anon RLS——审计链由服务端固化；本地沙盒无 orders 行 /
    // 表缺失时静默降级，绝不阻断报警——宪法 #10）。
    let persisted = false;
    if (waveId) {
      try {
        const { error } = await getServiceClient()
          .from("order_state_logs")
          .insert({
            order_no: waveId,
            from_state: "SOS",
            to_state: "SOS",
            version_at_trans: 0,
            operator_type: "SYSTEM",
            operator_id: String(userId),
            hook_name: eventType,
            hook_payload: { authoritativeHash, timestamp, snapshot: snapshot ?? null },
            transition_reason: "SOS_FORENSIC_ANCHOR",
            idempotency_key: `sos:${snapshot?.snapshotId ?? `${userId}:${nowMs}`}`,
          });
        persisted = !error;
      } catch {
        persisted = false;
      }
    }

    return NextResponse.json({
      success: true,
      silent,
      contactNotice,
      frozenAt: frozenAt ?? new Date(nowMs).toISOString(),
      crisis: {
        escalationPhase: escalation.state.phase,
        escalationLevel: escalation.state.level,
        notification: escalation.notification,
      },
      forensic: {
        eventType,
        chainKey: chainKey ?? null,
        authoritativeHash,
        timestamp,
        persisted,
        trajectoryPoints: snapshot?.trajectoryPayload.pointCount ?? 0,
        audioChunks: snapshot?.audioEvidenceSummary.chunkCount ?? 0,
      },
    });
  } catch (err) {
    console.error("SOS trigger error:", err);
    return NextResponse.json({ error: "SOS 触发失败" }, { status: 500 });
  }
});
