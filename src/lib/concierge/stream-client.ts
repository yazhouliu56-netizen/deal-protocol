/**
 * 管家 SSE 客户端：POST /api/concierge/chat 并逐帧分发 status/delta/action/done。
 * 供主对话与旁支小窗共用同一流式阅读器；中止由调用方 AbortController 控制，
 * 已收到的增量保留在调用方消息态里，不因中止丢失。
 */
import type { ConciergeActionPayload, ConciergeChatRequest, ToolTraceStep } from "./types";

export interface ConciergeStreamHandlers {
  onDelta?: (text: string) => void;
  onAction?: (payload: ConciergeActionPayload) => void;
  onStatus?: (step: string, label: string, toolTrace?: ToolTraceStep[]) => void;
  onDone?: (meta: { guestRemaining?: number }) => void;
}

export interface ConciergeStreamResult {
  ok: boolean;
  aborted?: boolean;
  error?: string;
  guestRemaining?: number;
}

interface SseFrame {
  event: string;
  data: unknown;
}

function parseFrame(block: string): SseFrame | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) as unknown };
  } catch {
    return null;
  }
}

export async function streamConciergeChat(
  payload: ConciergeChatRequest,
  handlers: ConciergeStreamHandlers,
  signal?: AbortSignal,
): Promise<ConciergeStreamResult> {
  let res: Response;
  try {
    res = await fetch("/api/concierge/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, aborted: true };
    return { ok: false, error: "网络连接不太顺畅，请稍后再试。" };
  }

  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    return { ok: false, error: body.error || body.message || "管家暂时没回应，请稍后再试。" };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let guestRemaining: number | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep = buffer.indexOf("\n\n");
      while (sep >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const frame = parseFrame(block);
        if (frame) {
          const data = frame.data as Record<string, unknown>;
          if (frame.event === "delta" && typeof data.text === "string") handlers.onDelta?.(data.text);
          else if (frame.event === "action") handlers.onAction?.(frame.data as ConciergeActionPayload);
          else if (frame.event === "status") {
            handlers.onStatus?.(
              typeof data.step === "string" ? data.step : "",
              typeof data.label === "string" ? data.label : "",
              Array.isArray(data.toolTrace) ? (data.toolTrace as ToolTraceStep[]) : undefined,
            );
          } else if (frame.event === "done") {
            if (typeof data.guestRemaining === "number") guestRemaining = data.guestRemaining;
            handlers.onDone?.({ guestRemaining });
          }
        }
        sep = buffer.indexOf("\n\n");
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, aborted: true, guestRemaining };
    return { ok: false, error: "回复中断了，已收到的内容会保留，您可以继续补充。", guestRemaining };
  }
  return { ok: true, guestRemaining };
}
