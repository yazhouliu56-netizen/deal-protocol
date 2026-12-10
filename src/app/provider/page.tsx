import { redirect } from "next/navigation"

/**
 * 根路由重定向（4A 收敛）：/provider → 工作台服务方视角。
 * 旧目标 /dp/provider 无索引页必落 404，现直达真实大厅。
 */
export default function ProviderPage() {
  redirect("/workspace?view=provider")
}
