import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getPaymentRegistry } from "@/adapters/payment/registry";

/**
 * 模块4 可用通道探测：只返回当前服务端真实可用通道（是否配齐密钥），绝不泄漏任何密钥信息。
 * mock 为本地测试通道恒可用；stripe 看密钥存在性；alipay/wechat 看适配器 isConfigured。
 */
export const GET = withAuth(async () => {
  const registry = getPaymentRegistry();
  const sandbox = process.env.PAYMENT_SANDBOX === "true";
  const channels: Array<{ channel: string; label: string; available: boolean }> = [
    { channel: "mock", label: "本地测试通道（模拟托管）", available: true },
    { channel: "stripe", label: "Stripe", available: !!process.env.STRIPE_SECRET_KEY },
    { channel: "alipay", label: "支付宝", available: safeConfigured("alipay", sandbox ? "sandbox" : undefined) },
    { channel: "wechat", label: "微信支付", available: safeConfigured("wechat", sandbox ? "sandbox" : undefined) },
  ];
  function safeConfigured(channel: string, variant?: string): boolean {
    try {
      return registry.get(channel, variant).isConfigured();
    } catch {
      return false;
    }
  }
  return NextResponse.json({ channels: channels.filter((c) => c.available), sandbox });
});
