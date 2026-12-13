import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getRouteClient } from "@/lib/supabase-route-client";

// R9 码随表（用户裁决 2026-09-18）：旧 withdrawals 表不存在且 profiles 余额模型
// 已被 M14 provider_wallets 取代；本路由改调 SECURITY DEFINER 函数
// submit_withdrawal_request（余额校验＋冻结＋pending 单＋wallet_logs 一体，原子），
// 成功即进入管理员审核流（admin/withdraw/review）。Modal 只读 ok/error，零改动。
// 必须走 getRouteClient（用户 JWT）：函数内 auth.uid() 落 provider_id，service
// 上下文 uid 为空必回 Unauthorized。
/** 模块7 风控：最低提现 ¥10、单笔上限 ¥50,000（防 1 分钱刷流水与异常大额）。 */
const MIN_WITHDRAW_YUAN = 10;
const MAX_WITHDRAW_YUAN = 50000;

export const POST = withAuth(async (request: Request, user) => {
  try {
    const body = await request.json();
    const { amount } = body as { amount?: number };
    let payoutMethod = "";
    let accountInfo = "";
    const payoutAccountId = (body as { payoutAccountId?: unknown }).payoutAccountId;

    if (!amount || amount <= 0) {
      return NextResponse.json({ error: "提现金额必须大于 0" }, { status: 400 });
    }
    if (Number(amount) < MIN_WITHDRAW_YUAN) {
      return NextResponse.json({ error: `提现金额最低 ¥${MIN_WITHDRAW_YUAN}，请调整金额` }, { status: 400 });
    }
    if (Number(amount) > MAX_WITHDRAW_YUAN) {
      return NextResponse.json({ error: `单笔提现上限 ¥${MAX_WITHDRAW_YUAN}，请分笔或联系客服` }, { status: 400 });
    }

    // 模块7 收紧：只允许按已绑定且归属校验过的收款账号提现；删除旧式任意自填 accountInfo 回落
    // （完整账号仅服务端可见，杜绝未绑字符串绕过账号簿校验通道）。
    if (typeof payoutAccountId === "string" && payoutAccountId) {
      const { getServiceClient } = await import("@/lib/supabase-client");
      const svc = getServiceClient();
      const { data: acc } = await svc
        .from("provider_payout_accounts")
        .select("channel, account_no")
        .eq("id", payoutAccountId)
        .eq("provider_id", user.id)
        .maybeSingle();
      if (!acc) {
        return NextResponse.json({ error: "所选收款账号不存在或不属于你" }, { status: 400 });
      }
      payoutMethod = (acc as { channel: string }).channel;
      accountInfo = (acc as { account_no: string }).account_no;
    }

    if (!payoutMethod || !accountInfo) {
      return NextResponse.json({ error: "请先绑定收款账号并选择后再提现" }, { status: 400 });
    }

    const supabase = await getRouteClient();
    const { data, error } = await supabase.rpc("submit_withdrawal_request", {
      p_amount: amount,
      p_channel: payoutMethod,
      p_account_info: accountInfo,
    });

    if (error) {
      return NextResponse.json({ error: error.message || "提现请求提交失败" }, { status: 400 });
    }

    const result = data as { success: boolean; error?: string; request_id?: string } | null;
    if (!result?.success) {
      const msg = result?.error === "Insufficient balance" ? "余额不足" : (result?.error || "提现请求提交失败");
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    return NextResponse.json({ success: true, requestId: result.request_id });
  } catch (err) {
    return NextResponse.json({ error: (err instanceof Error ? err.message : String(err)) || "提现请求提交失败" }, { status: 500 });
  }
});
