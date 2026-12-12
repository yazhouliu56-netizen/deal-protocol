// @vitest-environment node
/** 8A 整单放款兜底考卷：无分期行合同补建整单行并放款；非需求方 403；未完工/已有行 409。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const rowsMock = vi.hoisted(() => ({
  releaseStageRow: vi.fn(async () => ({ released: true, amountYuan: 200 })),
  settleContractIfComplete: vi.fn(async () => ({ settled: true, contractId: "c-1" })),
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => unknown) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));
vi.mock("@/lib/milestone/rows", () => ({
  MilestoneRowError: class MilestoneRowError extends Error {
    status: number;
    constructor(message: string, status = 500) {
      super(message);
      this.status = status;
    }
  },
  releaseStageRow: rowsMock.releaseStageRow,
  settleContractIfComplete: rowsMock.settleContractIfComplete,
}));

interface Row { [k: string]: unknown }
let contractRow: Row | null;
let demandStatus = "COMPLETED";
let existingRows: Row[] = [];
let insertedRow: Row | null = null;

const svcFrom = vi.fn((table: string) => {
  if (table === "contracts") {
    return { select: () => ({ eq: () => ({ single: async () => ({ data: contractRow, error: null }) }) }) };
  }
  if (table === "milestone_schedules") {
    return {
      select: () => ({ eq: () => ({ limit: async () => ({ data: existingRows, error: null }) }) }),
      insert: (row: Row) => {
        insertedRow = row;
        return { select: () => ({ single: async () => ({ data: { id: "row-single-1" }, error: null }) }) };
      },
    };
  }
  if (table === "demands") {
    return {
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { status: demandStatus }, error: null }) }),
      }),
    };
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => ({ from: svcFrom }) }));

import { POST } from "./route";

const handler = POST as unknown as (
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;

function call(userId: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (userId) headers["x-test-user"] = userId;
  return handler(
    new Request("http://localhost/api/contracts/c-1/release-single", { method: "POST", headers, body: "{}" }),
    { params: Promise.resolve({ id: "c-1" }) },
  );
}

beforeEach(() => {
  rowsMock.releaseStageRow.mockClear();
  rowsMock.settleContractIfComplete.mockClear();
  contractRow = {
    id: "c-1",
    customer_id: "cust-1",
    provider_id: "prov-1",
    fund_status: "HELD",
    amount: 200,
    demand_id: "d-1",
  };
  demandStatus = "COMPLETED";
  existingRows = [];
  insertedRow = null;
});

describe("POST /api/contracts/[id]/release-single", () => {
  it("无分期行整单：补建行 → 放款 → 结算闭环", async () => {
    const res = await call("cust-1");
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.contractSettled).toBe(true);
    expect(insertedRow?.title).toBe("整单一次交付");
    expect(insertedRow?.amount).toBe(200);
    expect(insertedRow?.status).toBe("SUBMITTED");
    expect(rowsMock.releaseStageRow).toHaveBeenCalledTimes(1);
  });

  it("非需求方 403 且不建行", async () => {
    const res = await call("prov-1");
    expect(res.status).toBe(403);
    expect(insertedRow).toBeNull();
  });

  it("未完工 409；已有分期行 409（走分期放款）", async () => {
    demandStatus = "STARTED";
    const notDone = await call("cust-1");
    expect(notDone.status).toBe(409);

    demandStatus = "COMPLETED";
    existingRows = [{ id: "row-1" }];
    const hasRows = await call("cust-1");
    expect(hasRows.status).toBe(409);
    expect(rowsMock.releaseStageRow).not.toHaveBeenCalled();
  });
});
