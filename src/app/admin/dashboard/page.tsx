import DashboardClient from "./DashboardClient"
import ConversationalBiView from "@/components/admin/ConversationalBiView"
import ResilienceControlPanel from "@/components/admin/ResilienceControlPanel"
import AiActionSummary from "@/components/admin/AiActionSummary"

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