import { redirect } from "next/navigation"

interface PageProps {
  params: Promise<{ id: string }>
}

/**
 * 根路由重定向（12 批旧宇宙退休）：/provider/grab/[id] → 工作台服务方视角。
 * 旧 GrabConsole 竞抢页已退场，本页保留重定向不断链（id 供工作台后续承接）。
 */
export default async function GrabPage({ params }: PageProps) {
  await params
  redirect("/workspace?view=provider")
}
