"use client";

/**
 * 批13 拆分：对话舱两条状态横幅（合规申诉入口 / AI 修改建议条）。
 * 纯结构搬移：文案、data-testid、请求口径逐字不变；状态仍由 AiDemandCabin 持有。
 */
import { Lightbulb } from "lucide-react";

/** 模块10 合规申诉入口（被拦截后可一键提交复核）。 */
export function ComplianceAppealBanner(props: {
  appealText: string | null;
  onAppealSuccess: () => void;
  onDismiss: () => void;
}) {
  const { appealText, onAppealSuccess, onDismiss } = props;
  if (!appealText) return null;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900" data-testid="compliance-appeal" role="status">
      <span>如果是正常行业用语被误拦，可以提交复核：</span>
      <button
        type="button"
        data-testid="compliance-appeal-btn"
        onClick={() => {
          void (async () => {
            try {
              const r = await fetch("/api/compliance/appeal", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ text: appealText }),
              });
              if (r.ok) onAppealSuccess();
            } catch {
              /* 网络异常静默，保留入口可再点 */
            }
          })();
        }}
        className="inline-flex min-h-[32px] items-center rounded-full bg-amber-600 px-3 font-bold text-white"
      >
        提交申诉复核
      </button>
      <button
        type="button"
        aria-label="关闭申诉入口"
        onClick={onDismiss}
        className="inline-flex min-h-[32px] items-center rounded-full px-2 font-bold text-amber-700 underline"
      >
        不用了
      </button>
    </div>
  );
}

/** 模块8 AI 修改建议条（手改锁挡下时展示，可一键采纳）。 */
export function PatchSuggestionBanner(props: {
  suggestion: { label: string; valueText: string } | null;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const { suggestion, onApply, onDismiss } = props;
  if (!suggestion) return null;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900" data-testid="patch-suggestion" role="status">
      <span>
        <Lightbulb className="mr-1 inline size-4" aria-hidden="true" />AI 建议把{suggestion.label}改为「{suggestion.valueText}」，已保留您的手改。
      </span>
      <button
        type="button"
        data-testid="patch-suggestion-apply"
        onClick={onApply}
        className="inline-flex min-h-[32px] items-center rounded-full bg-amber-600 px-3 font-bold text-white"
      >
        采纳
      </button>
      <button
        type="button"
        aria-label="忽略建议"
        onClick={onDismiss}
        className="inline-flex min-h-[32px] items-center rounded-full px-2 font-bold text-amber-700 underline"
      >
        保留我的
      </button>
    </div>
  );
}
