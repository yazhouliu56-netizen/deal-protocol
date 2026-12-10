import { NextResponse } from "next/server";

/**
 * 3B Task4：escrow 直付后门已废除（410）。
 *
 * 历史上本接口可仅凭 demand_id 把需求置 paid_escrow（不建合同、不收款、
 * 状态值不在状态机内）——绕开合同全款托管的后门，连同其语义一并封死。
 * 唯一合法付款路径：POST /api/payment/create（合同锁定 + DB 金额全款托管）。
 */
export async function POST() {
  return NextResponse.json(
    {
      error: "ESCROW_VIA_CONTRACT_ONLY",
      message: "该接口已废除：请通过合同托管支付 /api/payment/create（全款以合同金额为准）",
    },
    { status: 410 },
  );
}
