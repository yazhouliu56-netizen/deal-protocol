import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/chat/system-event", () => ({ writeSystemEvent: async () => {} }));

import { openDisputeForContract } from "./open-dispute";

function fakeSvc() {
  const inserts: Record<string, Record<string, unknown>[]> = {};
  const svc = {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        (inserts[table] ??= []).push(row);
        return Promise.resolve({ error: null });
      },
    }),
  };
  return { svc: svc as never, inserts };
}

describe("批13 正规争议开案（openDisputeForContract）", () => {
  it("P0 回归：对方通知写 content 列且带合同深链（不再误写 body 静默丢）", async () => {
    const { svc, inserts } = fakeSvc();
    const res = await openDisputeForContract(svc, {
      contract: {
        id: "123e4567-e89b-12d3-a456-426614174000",
        customer_id: "cust-1",
        provider_id: "prov-1",
        protocol_id: "protocol_housekeeping",
        amount: 200,
      },
      userId: "cust-1",
      reason: "服务未按约定完成",
    });
    expect(res.ok).toBe(true);
    const notes = inserts.notifications ?? [];
    expect(notes).toHaveLength(1);
    expect(String(notes[0].content)).toContain("发起了纠纷");
    expect(notes[0].link_url).toBe("/workspace/contracts/123e4567-e89b-12d3-a456-426614174000");
    expect((notes[0].metadata as { contractId?: string }).contractId).toBe("123e4567-e89b-12d3-a456-426614174000");
    expect(notes[0].user_id).toBe("prov-1");
    expect("body" in notes[0]).toBe(false);
  });

  it("disputes 建单含通道分级 + AI 参考比例字段，updates 清自动完成时钟", async () => {
    const { svc, inserts } = fakeSvc();
    const res = await openDisputeForContract(svc, {
      contract: { id: "c2", customer_id: "a", provider_id: "b", protocol_id: "protocol_housekeeping", amount: 200 },
      userId: "b",
      reason: "对方未到场",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const rows = inserts.disputes ?? [];
    expect(rows).toHaveLength(1);
    expect(["green", "yellow", "red"]).toContain(rows[0].channel);
    expect(rows[0].initiator_id).toBe("b");
    expect(res.updates).toEqual({ dispute_status: "OPEN", auto_complete_at: null });
  });
});
