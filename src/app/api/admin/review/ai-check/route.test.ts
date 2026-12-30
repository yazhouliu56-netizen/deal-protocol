import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) =>
    (req: Request) => fn(req, { id: "admin-1" }),
}));

vi.mock("@/lib/ai/action-log", () => ({ logAiAction: vi.fn(async () => {}) }));
vi.mock("@/lib/provider/supply-sync", () => ({
  syncProviderCategoriesForUser: vi.fn(async () => {}),
}));

const state = vi.hoisted(() => ({
  target: null as Record<string, unknown> | null,
  updates: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<Record<string, unknown>>,
  fetchBody: "",
  modelPayload: {} as Record<string, unknown>,
}));

function builder(table: string) {
  if (table === "profiles") {
    let cols = "";
    const b: Record<string, unknown> = {
      select: (c: string) => { cols = c; return b; },
      eq: () => b,
      maybeSingle: async () =>
        cols.includes("verification_real_name")
          ? { data: state.target, error: null }
          : { data: { role: "admin", roles: null }, error: null },
      update: (row: Record<string, unknown>) => { state.updates.push(row); return b; },
      insert: (row: Record<string, unknown>) => { state.inserts.push(row); return b; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(res, rej),
    };
    return b;
  }
  if (table === "notifications") {
    const b: Record<string, unknown> = {
      insert: (row: Record<string, unknown>) => { state.inserts.push(row); return b; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(res, rej),
    };
    return b;
  }
  throw new Error(`unexpected table ${table}`);
}

vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => ({ from: builder }) }));

const { POST } = await import("./route");

const savedEnv: Record<string, string | undefined> = {
  DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
  ZHIPU_API_KEY: process.env.ZHIPU_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  VISION_PROVIDER: process.env.VISION_PROVIDER,
};

function setEnv() {
  delete process.env.DASHSCOPE_API_KEY;
  delete process.env.ZHIPU_API_KEY;
  delete process.env.VISION_PROVIDER;
  process.env.GEMINI_API_KEY = "test-gemini-key";
}

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/admin/review/ai-check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  state.updates = [];
  state.inserts = [];
  state.fetchBody = "";
  setEnv();
  state.target = {
    id: "target-1",
    skills: ["家政保洁"],
    skills_risk_tier: "MEDIUM",
    verification_certificates: ["data:image/jpeg;base64,CERT"],
    verification_real_name: "张三",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      state.fetchBody = String(init?.body ?? "");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify(state.modelPayload) } }],
        }),
      } as unknown as Response;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("POST /api/admin/review/ai-check 4B 深度核验", () => {
  it("姓名与档案不一致：拒绝自动通过，advice 不泄真名/提取名，档案真名不入模", async () => {
    state.modelPayload = {
      clear: true, consistent: true, extractedName: "李四", certType: "家政服务证",
      expiryDate: "2099-01-01", isExpired: false, advice: "李四技能达标可放行",
    };
    const res = await POST(makeReq({ profileId: "target-1", autoApprove: true }));
    const j = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(j.nameMatches).toBe(false);
    expect(j.autoApproved).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(String(j.advice)).not.toContain("李四");
    expect(String(j.advice)).not.toContain("张三");
    expect(String(j.advice)).toContain("不一致");
    expect(state.fetchBody).not.toContain("张三");
  });

  it("证件已过期：拒绝自动通过并给过期理由", async () => {
    state.modelPayload = {
      clear: true, consistent: true, extractedName: "张三", certType: "家政服务证",
      expiryDate: "2020-01-01", isExpired: true, advice: "张三证书看起来还行",
    };
    const res = await POST(makeReq({ profileId: "target-1", autoApprove: true }));
    const j = (await res.json()) as Record<string, unknown>;
    expect(j.nameMatches).toBe(true);
    expect(j.isExpired).toBe(true);
    expect(j.autoApproved).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(String(j.advice)).toContain("已过期");
    expect(String(j.advice)).not.toContain("张三");
  });

  it("姓名比对+有效期+清晰一致全过：允许自动通过", async () => {
    state.modelPayload = {
      clear: true, consistent: true, extractedName: "张三", certType: "家政服务证",
      expiryDate: "2099-01-01", isExpired: false, advice: "证书清晰工种一致",
    };
    const res = await POST(makeReq({ profileId: "target-1", autoApprove: true }));
    const j = (await res.json()) as Record<string, unknown>;
    expect(j.nameMatches).toBe(true);
    expect(j.isExpired).toBe(false);
    expect(j.certType).toBe("家政服务证");
    expect(j.autoApproved).toBe(true);
    expect(state.updates).toHaveLength(1);
  });
});
