import { describe, expect, it } from "vitest";
import { loadAiActionSummary, logAiAction } from "./action-log";

function fakeSvc(rows: Array<Record<string, unknown>>) {
  const inserted: Array<Record<string, unknown>> = [];
  const svc = {
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row);
        return Promise.resolve({ error: null });
      },
      select: () => ({
        gte: () => ({
          order: () => ({
            limit: async () => ({ data: rows, error: null }),
          }),
        }),
      }),
    }),
  } as never;
  return { svc, inserted };
}

describe("批19A AI 动作留痕", () => {
  it("写入映射结构化字段（不存原文）且读取汇总计数/耗时/采纳率", async () => {
    const { svc, inserted } = fakeSvc([
      { action_type: "interpret", duration_ms: 120, adopted: null },
      { action_type: "interpret", duration_ms: 180, adopted: true },
      { action_type: "cert_ai_check", duration_ms: 900, adopted: true },
      { action_type: "cert_ai_check", duration_ms: null, adopted: false },
    ]);
    await logAiAction(svc, {
      actionType: "interpret",
      actorUserId: "u1",
      durationMs: 123.6,
      metadata: { rounds: 4, photoCount: 1 },
    });
    expect(inserted[0]).toMatchObject({
      action_type: "interpret",
      actor_user_id: "u1",
      duration_ms: 124,
      adopted: null,
    });

    const summary = await loadAiActionSummary(svc, 7, Date.parse("2026-12-16T00:00:00.000Z"));
    expect(summary[0]).toMatchObject({ actionType: "interpret", count: 2, avgDurationMs: 150, adoptionRate: 100 });
    expect(summary[1]).toMatchObject({ actionType: "cert_ai_check", count: 2, avgDurationMs: 900, adoptionRate: 50 });
  });

  it("写入失败不抛（best-effort）", async () => {
    const svc = {
      from: () => ({
        insert: () => Promise.reject(new Error("db down")),
      }),
    } as never;
    await expect(logAiAction(svc, { actionType: "interpret" })).resolves.toBeUndefined();
  });
});
