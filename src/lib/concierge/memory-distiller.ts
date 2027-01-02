/**
 * 自动记忆蒸馏与长对话折叠服务（第 5 切片，仅服务端）：
 * 从主线对话提炼非敏感习惯备忘并写入 concierge_workspaces，
 * 超窗历史折叠为结构化摘要——原消息行全保留，折叠只作用于喂给 AI 的上下文。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";
import { loadComplianceContext } from "@/lib/compliance/context";
import { checkTextsCompliance } from "@/base/safe/content-compliance";
import {
  buildCompactionWindow,
  DISTILLED_MEMORY_LIMIT,
  extractDistilledMemoryCandidates,
  type DistilledMemoryItem,
  type HarnessMessage,
} from "@/base/concierge/harness";

type Svc = SupabaseClient;
function svcOf(svc?: Svc): Svc { return svc ?? getServiceClient(); }

/** 解析工作台行里的蒸馏备忘数组（容错：坏行丢弃，只留结构完整项）。 */
export function parseDistilledMemory(raw: unknown): DistilledMemoryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DistilledMemoryItem[] = [];
  for (const item of raw) {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r !== "object") continue;
    const summary = typeof r.summary === "string" ? r.summary.trim() : "";
    if (!summary) continue;
    out.push({
      id: typeof r.id === "string" && r.id ? r.id : `distilled-manual-${out.length}`,
      key: typeof r.key === "string" ? r.key : "note",
      category: typeof r.category === "string" ? r.category : "习惯备忘",
      summary: summary.slice(0, 120),
      source: typeof r.source === "string" ? r.source : "手动添加",
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
    });
    if (out.length >= DISTILLED_MEMORY_LIMIT) break;
  }
  return out;
}

export interface MemoryContext {
  distilledMemory: DistilledMemoryItem[];
  compactedSummary: string | null;
  compactedUntilAt: string | null;
}

export async function loadMemoryContext(userId: string, svc?: Svc): Promise<MemoryContext> {
  const client = svcOf(svc);
  const { data } = await client.from("concierge_workspaces")
    .select("distilled_memory, compacted_summary, compacted_until_at")
    .eq("user_id", userId).maybeSingle();
  const row = data as { distilled_memory?: unknown; compacted_summary?: string | null; compacted_until_at?: string | null } | null;
  if (!row) return { distilledMemory: [], compactedSummary: null, compactedUntilAt: null };
  return {
    distilledMemory: parseDistilledMemory(row.distilled_memory),
    compactedSummary: typeof row.compacted_summary === "string" && row.compacted_summary.trim() ? row.compacted_summary : null,
    compactedUntilAt: typeof row.compacted_until_at === "string" ? row.compacted_until_at : null,
  };
}

async function loadMainThreadMessages(client: Svc, userId: string): Promise<HarnessMessage[]> {
  const { data: threadRows } = await client.from("concierge_threads")
    .select("id, kind").eq("user_id", userId).eq("kind", "main")
    .order("created_at", { ascending: true }).limit(5);
  const mainId = ((threadRows ?? []) as Array<Record<string, unknown>>)[0]?.id;
  if (!mainId) return [];
  const { data: msgRows } = await client.from("concierge_messages")
    .select("role, content, created_at").eq("thread_id", String(mainId))
    .order("created_at", { ascending: true }).limit(500);
  return ((msgRows ?? []) as Array<Record<string, unknown>>).map((m) => ({
    role: m.role === "user" || m.role === "assistant" ? String(m.role) : "system",
    content: String(m.content ?? ""),
    createdAt: typeof m.created_at === "string" ? m.created_at : null,
  }));
}

export interface DistillResult {
  distilledAdded: number;
  compacted: boolean;
  written: boolean;
}

/**
 * 一轮蒸馏+折叠：提炼候选先过合规检查再与既有备忘合并写入（上限 20）；
 * 超 30 条时折叠更早历史为摘要写入 compacted_summary（原消息不动）。
 * extraMessages 为当前请求刚发的用户句（客户端落库可能晚于本轮，合并去重）。
 */
export async function distillAndCompactWorkspace(
  userId: string,
  svc?: Svc,
  opts?: { extraMessages?: HarnessMessage[] },
): Promise<DistillResult> {
  const client = svcOf(svc);
  const ctx = await loadMemoryContext(userId, client);
  const dbMessages = await loadMainThreadMessages(client, userId).catch(() => [] as HarnessMessage[]);
  const candidates = extractDistilledMemoryCandidates(
    [...dbMessages, ...(opts?.extraMessages ?? [])],
    ctx.distilledMemory,
  );
  const compaction = buildCompactionWindow(dbMessages, ctx.compactedSummary);

  const textsToCheck = [
    ...candidates.map((c) => c.summary),
    ...(compaction.compacted && compaction.summary ? [compaction.summary] : []),
  ];
  if (textsToCheck.length) {
    const comp = checkTextsCompliance(textsToCheck, { ...(await loadComplianceContext()), category: null });
    if (comp.tier === "hard") return { distilledAdded: 0, compacted: false, written: false };
  }
  if (!candidates.length && !compaction.compacted) {
    return { distilledAdded: 0, compacted: false, written: false };
  }

  const merged = [...ctx.distilledMemory, ...candidates].slice(0, DISTILLED_MEMORY_LIMIT);
  const { error } = await client.from("concierge_workspaces").upsert(
    {
      user_id: userId,
      distilled_memory: merged,
      compacted_summary: compaction.compacted ? compaction.summary : ctx.compactedSummary,
      compacted_until_at: compaction.compacted ? compaction.compactedUntilAt : ctx.compactedUntilAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) return { distilledAdded: 0, compacted: false, written: false };
  return { distilledAdded: candidates.length, compacted: compaction.compacted, written: true };
}

/** 写入整份蒸馏备忘（手动增删/重置摘要共用）：先过合规，截断上限 20。 */
export async function saveMemoryBank(
  userId: string,
  patch: { distilledMemory?: DistilledMemoryItem[]; compactedSummary?: string | null; compactedUntilAt?: string | null; resetSummary?: boolean },
  svc?: Svc,
): Promise<boolean> {
  const client = svcOf(svc);
  const row: Record<string, unknown> = { user_id: userId, updated_at: new Date().toISOString() };
  if (patch.distilledMemory) row.distilled_memory = patch.distilledMemory.slice(0, DISTILLED_MEMORY_LIMIT);
  if (patch.resetSummary) {
    row.compacted_summary = null;
    row.compacted_until_at = null;
  } else {
    if (patch.compactedSummary !== undefined) row.compacted_summary = patch.compactedSummary;
    if (patch.compactedUntilAt !== undefined) row.compacted_until_at = patch.compactedUntilAt;
  }
  const { error } = await client.from("concierge_workspaces").upsert(row, { onConflict: "user_id" });
  return !error;
}
