import DashboardClient from "./DashboardClient"
import ConversationalBiView from "@/components/admin/ConversationalBiView"
import ResilienceControlPanel from "@/components/admin/ResilienceControlPanel"
import AiActionSummary from "@/components/admin/AiActionSummary"

// AI 留痕汇总须实时读库：禁止静态预渲染（构建时定格会让汇总永远停在空态/旧数据）
export const dynamic = "force-dynamic";

export default async function AdminDashboardPage() {
  return (
    <div className="space-y-8">
      <DashboardClient />
      <AiActionSummary />
      <ConversationalBiView />
      <ResilienceControlPanel />
    </div>
  )
}