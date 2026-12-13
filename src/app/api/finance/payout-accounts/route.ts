import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";

/**
 * 13A 收款账号管理（provider_payout_accounts）：仅本人读写（service 层二次校验 provider_id）。
 * 完整账号永不下发前端：列表只回脱敏尾号；写入时服务端校验渠道与合规（hard 红线拦截）。
 */
const CHANNELS = new Set(["ALIPAY", "WECHAT", "BANK"]);

interface AccountRow {
  id: string;
  channel: string;
  holder_name: string;
  account_no: string;
  bank_name: string | null;
  is_default: boolean;
  created_at: string;
}

function maskAccount(acc: string): string {
  const s = String(acc ?? "");
  if (s.length <= 4) return "****";
  return `**** **** **** ${s.slice(-4)}`;
}

function toPublic(r: AccountRow) {
  return {
    id: r.id,
    channel: r.channel,
    holderName: r.holder_name,
    maskedAccount: maskAccount(r.account_no),
    bankName: r.bank_name,
    isDefault: r.is_default,
    createdAt: r.created_at,
  };
}

function bad(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

export const GET = withAuth(async (_req: Request, user) => {
  const svc = getServiceClient();
  const { data, error } = await svc
    .from("provider_payout_accounts")
    .select("*")
    .eq("provider_id", user.id)
    .order("created_at", { ascending: true });
  if (error) return bad(error.message, 500);
  return NextResponse.json({ accounts: ((data ?? []) as AccountRow[]).map(toPublic) });
});

export const POST = withAuth(async (req: Request, user) => {
  const body = (await req.json().catch(() => ({}))) as {
    channel?: unknown; holderName?: unknown; accountNo?: unknown; bankName?: unknown; isDefault?: unknown;
  };
  const channel = typeof body.channel === "string" ? body.channel.toUpperCase() : "";
  const holderName = typeof body.holderName === "string" ? body.holderName.trim() : "";
  const accountNo = typeof body.accountNo === "string" ? body.accountNo.trim().replace(/\s/g, "") : "";
  const bankName = typeof body.bankName === "string" && body.bankName.trim() ? body.bankName.trim().slice(0, 40) : null;
  if (!CHANNELS.has(channel)) return bad("收款渠道非法（ALIPAY/WECHAT/BANK）");
  if (!holderName || holderName.length > 30) return bad("收款人姓名必填且不超过 30 字");
  if (!accountNo || accountNo.length < 6 || accountNo.length > 40) return bad("收款账号格式非法（6–40 位）");
  if (channel === "BANK" && !bankName) return bad("银行卡提现需填写开户行");
  const comp = checkContentCompliance(`${holderName} ${bankName ?? ""}`, await loadComplianceContext());
  if (comp.tier === "hard") return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });

  const svc = getServiceClient();
  // 模块7 防重复绑定：同服务方 + 同渠道 + 同账号规范值不可重复（先查后插 + DB 唯一索引兜底）
  const { data: dup } = await svc
    .from("provider_payout_accounts")
    .select("id")
    .eq("provider_id", user.id)
    .eq("channel", channel)
    .eq("account_no", accountNo)
    .maybeSingle();
  if (dup) return bad("该收款账号已绑定，请勿重复添加", 409);
  const { count } = await svc
    .from("provider_payout_accounts")
    .select("id", { count: "exact", head: true })
    .eq("provider_id", user.id);
  const makeDefault = body.isDefault === true || (count ?? 0) === 0;
  if (makeDefault) {
    await svc.from("provider_payout_accounts").update({ is_default: false }).eq("provider_id", user.id);
  }
  const { data, error } = await svc
    .from("provider_payout_accounts")
    .insert({
      provider_id: user.id,
      channel,
      holder_name: holderName,
      account_no: accountNo,
      bank_name: bankName,
      is_default: makeDefault,
    })
    .select("*")
    .single();
  if (error) {
    if (String((error as { code?: string }).code) === "23505") return bad("该收款账号已绑定，请勿重复添加", 409);
    return bad(error.message, 500);
  }
  return NextResponse.json({ account: toPublic(data as AccountRow) }, { status: 201 });
});

export const PATCH = withAuth(async (req: Request, user) => {
  const body = (await req.json().catch(() => ({}))) as {
    id?: unknown; isDefault?: unknown; holderName?: unknown;
  };
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return bad("缺少账号 id");
  const svc = getServiceClient();
  const { data: existing } = await svc
    .from("provider_payout_accounts")
    .select("id")
    .eq("id", id)
    .eq("provider_id", user.id)
    .maybeSingle();
  if (!existing) return bad("收款账号不存在", 404);

  if (body.isDefault === true) {
    await svc.from("provider_payout_accounts").update({ is_default: false }).eq("provider_id", user.id);
    const { data, error } = await svc
      .from("provider_payout_accounts")
      .update({ is_default: true })
      .eq("id", id)
      .select("*")
      .single();
    if (error) return bad(error.message, 500);
    return NextResponse.json({ account: toPublic(data as AccountRow) });
  }
  if (typeof body.holderName === "string" && body.holderName.trim()) {
    const holderName = body.holderName.trim().slice(0, 30);
    if (checkContentCompliance(holderName, await loadComplianceContext()).tier === "hard") {
      return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
    }
    const { data, error } = await svc
      .from("provider_payout_accounts")
      .update({ holder_name: holderName })
      .eq("id", id)
      .select("*")
      .single();
    if (error) return bad(error.message, 500);
    return NextResponse.json({ account: toPublic(data as AccountRow) });
  }
  return bad("无可更新字段");
});

export const DELETE = withAuth(async (req: Request, user) => {
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  if (!id) return bad("缺少账号 id");
  const svc = getServiceClient();
  const { data: existing } = await svc
    .from("provider_payout_accounts")
    .select("id, is_default")
    .eq("id", id)
    .eq("provider_id", user.id)
    .maybeSingle();
  if (!existing) return bad("收款账号不存在", 404);
  const { error } = await svc
    .from("provider_payout_accounts")
    .delete()
    .eq("id", id)
    .eq("provider_id", user.id);
  if (error) return bad(error.message, 500);
  // 若删的是默认账号，自动把最早一条提为默认（保持恒有默认选择）。
  if ((existing as { is_default?: boolean }).is_default) {
    const { data: rest } = await svc
      .from("provider_payout_accounts")
      .select("id")
      .eq("provider_id", user.id)
      .order("created_at", { ascending: true })
      .limit(1);
    const first = ((rest ?? []) as Array<{ id: string }>)[0];
    if (first) {
      await svc.from("provider_payout_accounts").update({ is_default: true }).eq("id", first.id);
    }
  }
  return NextResponse.json({ success: true });
});
