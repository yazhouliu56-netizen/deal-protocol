import { describe, expect, it } from "vitest";
import { recordEldercareArrivalHealth } from "./arrival-health";
import type { getServiceClient } from "@/lib/supabase-client";

type Svc = ReturnType<typeof getServiceClient>;

function fakeSvc(termsRaw: string) {
  const updates: Array<Record<string, unknown>> = [];
  const inserts: Array<Record<string, unknown>> = [];
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    update: (row: Record<string, unknown>) => {
      updates.push(row);
      return chain;
    },
    maybeSingle: async () => ({ data: { terms: termsRaw } }),
    then: (res: (v: unknown) => void) => res({ data: [{ id: "c1" }], error: null }),
  };
  const svc = {
    from: (table: string) => {
      if (table === "contracts") return chain;
      if (table === "evidence_log") {
        return {
          insert: async (row: Record<string, unknown>) => {
            inserts.push(row);
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected ${table}`);
    },
  } as unknown as Svc;
  return { svc, updates, inserts };
}

describe("初态互认留痕（terms 合并 + evidence 审计锚）", () => {
  it("互认记录合并写入 terms 且不丢既有字段；现场照 URL 同步落 evidence payload", async () => {
    const f = fakeSvc(JSON.stringify({ title: "陪诊", revisionsUsed: 1 }));
    const r = await recordEldercareArrivalHealth(f.svc, {
      contractId: "c1",
      demandId: "d1",
      providerId: "p1",
      photoUrl: "https://cdn.example.com/site.jpg",
      nowIso: "2026-12-28T09:00:00.000Z",
    });
    expect(r).toEqual({ termsRecorded: true, anchored: true });
    const merged = JSON.parse(String(f.updates[0].terms)) as Record<string, unknown>;
    expect(merged.title).toBe("陪诊");
    expect(merged.revisionsUsed).toBe(1);
    expect(merged.eldercareArrivalHealth).toMatchObject({
      confirmed: true,
      confirmedAt: "2026-12-28T09:00:00.000Z",
      photoUrl: "https://cdn.example.com/site.jpg",
    });
    expect(f.inserts).toHaveLength(1);
    expect(f.inserts[0].event_type).toBe("ELDERCARE_ARRIVAL_HEALTH");
    expect(f.inserts[0].payload).toMatchObject({ photoUrl: "https://cdn.example.com/site.jpg", by: "p1" });
  });

  it("非法照片 URL（data 流）只留互认记录、照片置 null", async () => {
    const f = fakeSvc("{}");
    const r = await recordEldercareArrivalHealth(f.svc, {
      contractId: "c1",
      demandId: "d1",
      providerId: "p1",
      photoUrl: "data:image/png;base64,xxxx",
      nowIso: "2026-12-28T09:00:00.000Z",
    });
    expect(r.termsRecorded).toBe(true);
    const merged = JSON.parse(String(f.updates[0].terms)) as { eldercareArrivalHealth: { photoUrl: unknown } };
    expect(merged.eldercareArrivalHealth.photoUrl).toBeNull();
  });
});
