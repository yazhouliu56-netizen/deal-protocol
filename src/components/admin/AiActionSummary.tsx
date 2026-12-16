import { getServiceClient } from "@/lib/supabase-client";
import { loadAiActionSummary } from "@/lib/ai/action-log";

/** 批19A AI 动作留痕汇总（近 7 天）：动作计数 / 平均耗时 / 采纳率（管理员可见，数据口径 ai_action_logs）。 */
const ACTION_LABELS: Record<string, string> = {
  interpret: "意图解读",
  pricing_estimate: "价格估算",
  cert_ai_check: "证照初审",
  compliance_ai_review: "合规二审",
  dispute_mediation: "争议调解",
  skills_audit: "技能预审",
  vision_inspect: "图片初检",
};

export default async function AiActionSummary() {
  let rows: Awaited<ReturnType<typeof loadAiActionSummary>> = [];
  try {
    rows = await loadAiActionSummary(getServiceClient(), 7);
  } catch {
    rows = [];
  }
  return (
    <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="ai-action-summary">
      <h2 className="text-base font-bold text-[var(--color-duo-eel)]">🤖 AI 动作留痕（近 7 天）</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="ai-action-empty">
          暂无留痕记录——解读/估价/初审/二审/调解动作发生后会自动汇总到这里。
        </p>
      ) : (
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--color-duo-swan)] text-left text-xs text-[var(--color-duo-wolf)]">
              <th className="py-2 pr-2 font-medium">AI 动作</th>
              <th className="py-2 pr-2 font-medium">次数</th>
              <th className="py-2 pr-2 font-medium">平均耗时</th>
              <th className="py-2 font-medium">采纳率</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.actionType} className="border-b border-[var(--color-duo-swan)]/60" data-testid={`ai-action-row-${r.actionType}`}>
                <td className="py-2 pr-2 font-medium text-[var(--color-duo-eel)]">{ACTION_LABELS[r.actionType] ?? r.actionType}</td>
                <td className="py-2 pr-2 text-[var(--color-duo-eel)]">{r.count}</td>
                <td className="py-2 pr-2 text-[var(--color-duo-wolf)]">{r.avgDurationMs != null ? `${r.avgDurationMs} ms` : "—"}</td>
                <td className="py-2 text-[var(--color-duo-wolf)]">{r.adoptionRate != null ? `${r.adoptionRate}%` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
