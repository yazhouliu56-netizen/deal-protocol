import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { detectBypassRisk, ANTI_BYPASS_NOTICE } from "@/lib/chat/anti-bypass";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { isAdminProfile } from "@/lib/role";
import { autoFlag } from "@/base/risk/moderation";
import { isBlockedEither } from "@/lib/safety/blocks";
import { isChatLocked } from "@/lib/safety/policy";

/**
 * 13B 合同 IM：GET 增量拉取（?after= 游标）/ POST 发送（文本三级合规 + 防逃单打标 + 图片 SHA-256）。
 * 仅限合同当事双方或管理员；系统事件由服务端助手写入（sender_role=system）。
 */

interface ContractParty {
  customer_id: string;
  provider_id: string;
}

async function loadParty(svc: ReturnType<typeof getServiceClient>, contractId: string) {
  const { data } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, amount, fund_status, dispute_status, settled_at, updated_at")
    .eq("id", contractId)
    .maybeSingle();
  return (data ?? null) as ({ id: string } & ContractParty & {
    fund_status?: string | null; dispute_status?: string | null; settled_at?: string | null; updated_at?: string | null;
  }) | null;
}

async function callerSide(svc: ReturnType<typeof getServiceClient>, userId: string, c: ContractParty): Promise<"customer" | "provider" | "admin" | null> {
  if (userId === c.customer_id) return "customer";
  if (userId === c.provider_id) return "provider";
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", userId).maybeSingle();
  if (isAdminProfile(profile as { role?: string; roles?: unknown } | null)) return "admin";
  return null;
}

const RULE_SEND = { windowMs: 60_000, maxRequests: 30 };
const MAX_IMAGE_CHARS = 700_000;

export const GET = withAuth(async (req: Request, user, ...rest: unknown[]) => {
  const { id: contractId } = await (rest[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const contract = await loadParty(svc, contractId);
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const side = await callerSide(svc, user.id, contract);
  if (!side) return NextResponse.json({ error: "仅合同当事双方可查看沟通室" }, { status: 403 });

  const sp = new URL(req.url).searchParams;
  const after = sp.get("after");
  const before = sp.get("before");
  const afterDate = after ? new Date(after) : null;
  const beforeDate = before ? new Date(before) : null;
  if (after !== null && (!afterDate || Number.isNaN(afterDate.getTime()))) {
    return NextResponse.json({ error: "after 须为 ISO 时间戳" }, { status: 400 });
  }
  if (before !== null && (!beforeDate || Number.isNaN(beforeDate.getTime()))) {
    return NextResponse.json({ error: "before 须为 ISO 时间戳" }, { status: 400 });
  }

  // 模块6 游标口径：
  // - 首屏（无游标）：取最新 100 条后正序返回（不再是最初 100 条颠倒）；
  // - ?before=：取 before 之前最新 100 条后正序返回，供向上翻历史；
  // - ?after=：用 >= 增量（前端按 id 去重），消除同毫秒消息被严格 > 漏掉的边界。
  let rawRows: Array<Record<string, unknown>> = [];
  if (beforeDate) {
    const { data, error } = await svc
      .from("contract_messages")
      .select("*")
      .eq("contract_id", contractId)
      .lt("created_at", beforeDate.toISOString())
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rawRows = [...((data ?? []) as Array<Record<string, unknown>>)].reverse();
  } else if (afterDate) {
    const { data, error } = await svc
      .from("contract_messages")
      .select("*")
      .eq("contract_id", contractId)
      .gte("created_at", afterDate.toISOString())
      .order("created_at", { ascending: true })
      .limit(200);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rawRows = (data ?? []) as Array<Record<string, unknown>>;
  } else {
    const { data, error } = await svc
      .from("contract_messages")
      .select("*")
      .eq("contract_id", contractId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rawRows = [...((data ?? []) as Array<Record<string, unknown>>)].reverse();
  }
  const messages = rawRows;
  const readCol = side === "provider" ? "read_by_provider_at" : "read_by_customer_at";
  let unread = 0;
  if (side !== "admin") {
    const { count } = await svc
      .from("contract_messages")
      .select("id", { count: "exact", head: true })
      .eq("contract_id", contractId)
      .neq("sender_id", user.id)
      .in("msg_type", ["text", "image"])
      .is(readCol, null);
    unread = count ?? 0;
  }

  return NextResponse.json({
    messages,
    unreadCount: unread,
    side,
    serverNow: new Date().toISOString(),
  });
});

export const POST = withAuth(async (req: Request, user, ...rest: unknown[]) => {
  const lim = checkRateLimit(`contract-messages:send:${user.id}`, RULE_SEND);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);

  const { id: contractId } = await (rest[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const contract = await loadParty(svc, contractId);
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const side = await callerSide(svc, user.id, contract);
  if (!side || side === "admin") {
    return NextResponse.json({ error: "仅合同当事双方可发送消息" }, { status: 403 });
  }

  // 批15 结案锁聊 + 拉黑锁死：SETTLED/CANCELLED 满 48h（无人决争议）或拉黑任一方 → 403 只读存档
  const otherPartyId = side === "customer" ? contract.provider_id : contract.customer_id;
  const blockedEither = await isBlockedEither(svc, user.id, otherPartyId).catch(() => false);
  if (blockedEither) {
    return NextResponse.json({ error: "你们已互相拉黑，沟通室已关闭", code: "BLOCKED_PAIR" }, { status: 403 });
  }
  if (isChatLocked({
    fundStatus: contract.fund_status ?? null,
    settledAt: contract.settled_at ?? contract.updated_at ?? null,
    disputeStatus: contract.dispute_status ?? null,
  })) {
    return NextResponse.json({ error: "合同已结案，沟通室转为只读存档", code: "CHAT_CLOSED" }, { status: 403 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    content?: unknown; msgType?: unknown; imageDataUrl?: unknown;
  };
  const msgType = body.msgType === "image" ? "image" : "text";
  const content = typeof body.content === "string" ? body.content.trim().slice(0, 2000) : "";
  const imageDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl : "";

  if (msgType === "text" && !content) {
    return NextResponse.json({ error: "消息内容不能为空" }, { status: 400 });
  }
  if (msgType === "image") {
    if (!imageDataUrl.startsWith("data:image/")) {
      return NextResponse.json({ error: "图片格式不合法" }, { status: 400 });
    }
    if (imageDataUrl.length > MAX_IMAGE_CHARS) {
      return NextResponse.json({ error: "图片过大，请压缩后重发" }, { status: 400 });
    }
  }

  // 三级合规：违法红线拦截（文本与图片说明都查）；场景偏好仅记录审计不阻断。
  const comp = checkContentCompliance(content, { ...(await loadComplianceContext()), category: "合同沟通" });
  if (comp.tier !== "ok") {
    await logComplianceHit({ userId: user.id, source: "contract_im", tier: comp.tier, reasons: comp.reasons, text: content, categoryKey: contractId });
  }
  if (comp.tier === "hard") {
    return NextResponse.json(
      { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
      { status: 400 },
    );
  }

  // 防逃单温柔检测：只打标不阻断（正常留电话/门牌不在打击面）。
  const bypass = msgType === "text" ? detectBypassRisk(content) : { flagged: false, reasons: [] as string[] };

  // 第3B刀软提示：命中违规推销/借贷词只审计+回防骗提示，消息照常落库（单发联系方式不打标口径不变）。
  const promoFlag = msgType === "text" ? autoFlag(content) : null;
  const antiFraudNotice =
    promoFlag === "违规推销或借贷"
      ? "提示：平台严禁推销保健品、理财或私下借钱，如遇异常请使用投诉举报"
      : undefined;
  if (antiFraudNotice) {
    await logComplianceHit({ userId: user.id, source: "contract_im.promo_soft", tier: "soft", reasons: [promoFlag as string], text: content, categoryKey: contractId });
  }

  const attachmentMeta =
    msgType === "image"
      ? {
          sha256: createHash("sha256").update(imageDataUrl).digest("hex"),
          dataUrl: imageDataUrl,
          bytes: imageDataUrl.length,
        }
      : null;

  const { data: inserted, error } = await svc
    .from("contract_messages")
    .insert({
      contract_id: contractId,
      sender_id: user.id,
      sender_role: side,
      msg_type: msgType,
      content,
      attachment_meta: attachmentMeta,
      compliance_flag: bypass.flagged ? "anti_bypass" : null,
    })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const otherId = side === "customer" ? contract.provider_id : contract.customer_id;
  await svc
    .from("notifications")
    .insert({
      user_id: otherId,
      title: "合同新消息",
      content: msgType === "image" ? "对方发来一张图片，请在合同沟通室查看。" : content.slice(0, 60),
      type: "order",
      // 模块6 深链：铃铛点击直达该合同聊天室；category=chat 供分类筛选与正盯屏抑制判断
      link_url: `/workspace/contracts/${contractId}?chat=open`,
      metadata: { contractId, category: "chat" },
    })
    .then(() => {}, () => {});

  return NextResponse.json(
    {
      message: inserted,
      antiBypass: bypass.flagged ? { flagged: true, reasons: bypass.reasons, notice: ANTI_BYPASS_NOTICE } : null,
      ...(antiFraudNotice ? { antiFraudNotice } : {}),
    },
    { status: 201 },
  );
});
