import { redirect } from "next/navigation"
import { sanitizeAuthNext } from "@/lib/auth-next"

/**
 * 老版注册页已随登录一起迁入 /dp/login（协议管理专区），前台注册统一走
 * AuthSheet（/?auth=open 唤起）。本路由仅作服务端重定向兜底，
 * 保证旧链接/外部书签 100% 整页落地到前台登录抽屉。
 * 4A：透传 ?next= 回跳目标（与 /login 同口径）。
 */
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const next = sanitizeAuthNext((await searchParams).next)
  redirect(next ? `/?auth=open&next=${encodeURIComponent(next)}` : "/?auth=open")
}
