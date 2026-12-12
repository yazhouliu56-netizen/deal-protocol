import { redirect } from "next/navigation"

/**
 * 根路由重定向（12 批旧宇宙退休）：/provider/incoming → 工作台服务方视角。
 * 旧 /dp 协议专区与 SwipeableCard 滑动接单已退场，本页保留重定向不断链。
 */
export default function IncomingPage() {
  redirect("/workspace?view=provider")
}
