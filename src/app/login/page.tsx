import { redirect } from "next/navigation"
import { sanitizeAuthNext } from "@/lib/auth-next"

/**
 * 老版全页登录已迁入 /dp/login（协议管理专区），前台统一经 AuthSheet
 * （/?auth=open 唤起）。本路由仅作服务端重定向兜底，保证旧链接/外部书签
 * 及未登录守卫（proxy.ts 指向 /login）100% 整页落地到前台登录抽屉。
 * 4A：透传 ?next= 回跳目标，登录成功后 AuthSheet 精准回原页（深链不丢）。
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const next = sanitizeAuthNext((await searchParams).next)
  redirect(next ? `/?auth=open&next=${encodeURIComponent(next)}` : "/?auth=open")
}
