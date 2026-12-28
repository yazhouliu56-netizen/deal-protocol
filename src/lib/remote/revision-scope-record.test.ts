import { describe, expect, it } from "vitest";
import { buildRevisionScopeSummary, recordRevisionScopeAdvice } from "./revision-scope-record";
import type { getServiceClient } from "@/lib/supabase-client";

type Svc = ReturnType<typeof getServiceClient>;

function fakeSvc(termsRaw: string, milestoneTitle: string) {
  const updates: Array<Record<string, unknown>> = [];
  const contractsChain: Record<string, unknown> = {
    select: () => contractsChain,
    eq: () => contractsChain,
    update: (row: Record<string, unknown>) => {
      updates.push(row);
      return contractsChain;
    },
    maybeSingle: async () => ({ data: { terms: termsRaw } }),
    then: (res: (v: unknown) => void) => res({ data: [{ id: "c1" }], error: null }),
  };
  const milestoneChain: Record<string, unknown> = {
    select: () => milestoneChain,
    eq: () => milestoneChain,
    maybeSingle: async () => ({ data: { title: milestoneTitle } }),
  };
  const svc = {
    from: (table: string) => {
      if (table === "contracts") return contractsChain;
      if (table === "milestone_schedules") return milestoneChain;
      throw new Error(`unexpected ${table}`);
    },
  } as unknown as Svc;
  return { svc, updates };
}

describe("范围摘要组装", () => {
  it("标题 + 里程碑 + 分期验收拼接且有界", () => {
    const s = buildRevisionScopeSummary(
      { title: "日常保洁", stages: [{ title: "全屋保洁", acceptance: "厨房无油污" }] },
      "第1期保洁",
    );
    expect(s).toContain("日常保洁");
    expect(s).toContain("厨房无油污");
    expect(s.length).toBeLessThanOrEqual(500);
  });
});

describe("第 2/3 次修改范围建议落痕（只留痕不阻断）", () => {
  it("退回说明指向原范围未修好 → in_scope 标记写入 terms，advice 返回供响应携带", async () => {
    const f = fakeSvc(JSON.stringify({ title: "水槽维修", revisionsUsed: 1 }), "水槽接口维修");
    const advice = await recordRevisionScopeAdvice(f.svc, {
      contractId: "c1",
      milestoneId: "m1",
      comment: "水槽下方还是渗水没修好，请重新缠生料带",
      round: 2,
      nowIso: "2026-12-28T10:00:00.000Z",
    });
    expect(advice.recommendation).toBe("in_scope");
    expect(f.updates.length).toBeGreaterThanOrEqual(1);
    const merged = JSON.parse(String(f.updates[f.updates.length - 1].terms)) as Record<string, unknown>;
    expect(merged.revisionScopeAdvice).toMatchObject({
      recommendation: "in_scope",
      round: 2,
      at: "2026-12-28T10:00:00.000Z",
    });
    expect(merged.title).toBe("水槽维修");
  });

  it("顺便加一间 → likely_out_of_scope 标记（仅建议，不拦截）", async () => {
    const f = fakeSvc(JSON.stringify({ title: "客厅保洁" }), "客厅保洁");
    const advice = await recordRevisionScopeAdvice(f.svc, {
      contractId: "c1",
      milestoneId: "m1",
      comment: "顺便再加一间主卧精细打扫，面积扩大到全屋",
      round: 3,
      nowIso: "2026-12-28T10:00:00.000Z",
    });
    expect(advice.recommendation).toBe("likely_out_of_scope");
    const merged = JSON.parse(String(f.updates[f.updates.length - 1].terms)) as Record<string, unknown>;
    expect(merged.revisionScopeAdvice).toMatchObject({ recommendation: "likely_out_of_scope", round: 3 });
  });
});
