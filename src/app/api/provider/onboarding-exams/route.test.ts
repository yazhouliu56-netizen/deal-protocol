import { describe, it, expect, vi, beforeEach } from "vitest";
import { REDLINE_QUIZ_QUESTIONS } from "@/base/safety/onboarding-exams";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

let currentUser: { id: string } | null = null;
vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      currentUser
        ? fn(req, currentUser, ctx)
        : ({ status: 401, json: async () => ({ error: "Unauthorized" }) } as never),
}));

const completeMock = vi.fn(
  async (): Promise<{ ok: boolean; content: string; provider?: string; detail?: string }> => ({
    ok: true, content: "您这话说得在理，咱们按平台规矩来，您慢慢说。", provider: "mock",
  }),
);
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: (...a: unknown[]) => completeMock(...(a as [])),
}));

type Row = Record<string, unknown>;
const evidenceRows: Row[] = [];
const qualUpserts: Array<{ row: Row; opts?: unknown }> = [];
let qualRows: Row[] = [];

function chain(table: string) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    in: () => c,
    order: () => c,
    limit: () => c,
    insert: (row: unknown) => {
      const list = (Array.isArray(row) ? row : [row]) as Row[];
      if (table === "evidence_log") evidenceRows.push(...list);
      return Promise.resolve({ error: null });
    },
    upsert: (row: Row, opts?: unknown) => {
      if (table === "provider_qualifications") qualUpserts.push({ row, opts });
      return Promise.resolve({ error: null });
    },
    then: (res: (v: unknown) => void) => {
      const rows = table === "provider_qualifications" ? qualRows : [];
      res({ data: rows, error: null });
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t) }),
}));

const { GET, POST } = await import("./route");

function req(body?: Record<string, unknown>) {
  return new Request("http://x/api/provider/onboarding-exams", {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  currentUser = null;
  evidenceRows.length = 0;
  qualUpserts.length = 0;
  qualRows = [];
  completeMock.mockClear();
  completeMock.mockResolvedValue({ ok: true, content: "您这话说得在理，咱们按平台规矩来，您慢慢说。", provider: "mock" });
});

describe("GET onboarding-exams（第2-3A刀）", () => {
  it("未登录 401", async () => {
    expect(((await GET(req())) as { status: number }).status).toBe(401);
  });

  it("返回公开题库不泄答案、场景首句与双证状态（过期算未过）", async () => {
    currentUser = { id: "prov1" };
    const future = new Date(Date.now() + 30 * 86400_000).toISOString();
    const past = new Date(Date.now() - 86400_000).toISOString();
    qualRows = [
      { qualification_type: "redline_quiz", verified: true, qualification_ref: "PASS:5/5", expires_at: future },
      { qualification_type: "empathy_interview", verified: true, qualification_ref: "PASS:88", expires_at: past },
    ];
    const res = (await GET(req())) as {
      status: number;
      json: () => Promise<{
        questions: Array<Record<string, unknown>>;
        qualifications: Record<string, { passed: boolean; expiresAt: string | null; qualificationRef: string | null }>;
      }>;
    };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.questions).toHaveLength(5);
    for (const q of body.questions) {
      expect("correctIndex" in q).toBe(false);
      expect("answer" in q).toBe(false);
      expect("explanation" in q).toBe(false);
    }
    expect(body.qualifications.redline_quiz.passed).toBe(true);
    expect(body.qualifications.empathy_interview.passed).toBe(false);
    expect(body.qualifications.empathy_interview.qualificationRef).toBe("PASS:88");
  });
});

describe("POST submit_redline_quiz（第2-3A刀）", () => {
  it("伪造 passed 无效：答案错时不发证且落尝试留痕", async () => {
    currentUser = { id: "prov1" };
    const wrong = REDLINE_QUIZ_QUESTIONS.map((q, i) => (i === 0 ? (q.correctIndex + 1) % q.options.length : q.correctIndex));
    const res = (await POST(req({ action: "submit_redline_quiz", passed: true, answers: wrong }))) as {
      status: number;
      json: () => Promise<{ passed: boolean; correctCount: number }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.passed).toBe(false);
    expect(j.correctCount).toBe(4);
    expect(qualUpserts).toHaveLength(0);
    expect(evidenceRows).toHaveLength(1);
    expect(evidenceRows[0].event_type).toBe("redline_quiz_attempt");
    expect(evidenceRows[0].order_id).toBeNull();
  });

  it("5/5 全对服务端发证（general/redline_quiz/PASS:5/5/365天）", async () => {
    currentUser = { id: "prov1" };
    const answers = REDLINE_QUIZ_QUESTIONS.map((q) => q.correctIndex);
    const before = Date.now();
    const res = (await POST(req({ action: "submit_redline_quiz", answers }))) as {
      status: number;
      json: () => Promise<{ passed: boolean }>;
    };
    expect(res.status).toBe(200);
    expect((await res.json()).passed).toBe(true);
    expect(qualUpserts).toHaveLength(1);
    const { row } = qualUpserts[0];
    expect(row).toMatchObject({
      user_id: "prov1", category: "general", qualification_type: "redline_quiz",
      verified: true, qualification_ref: "PASS:5/5",
    });
    const exp = Date.parse(String(row.expires_at));
    expect(exp).toBeGreaterThan(before + 364 * 86400_000);
    expect(exp).toBeLessThan(before + 366 * 86400_000);
  });
});

describe("POST empathy_reply / empathy_evaluate（第2-3A刀）", () => {
  it("empathy_reply 网关正常返回 AI 老人回复；失败回落兜底不抛 503", async () => {
    currentUser = { id: "prov1" };
    const okRes = (await POST(req({ action: "empathy_reply", turn: 1, history: [{ role: "candidate", text: "您慢慢说" }] }))) as {
      status: number; json: () => Promise<{ seniorReply: string; text: string }>;
    };
    expect(okRes.status).toBe(200);
    const okJ = await okRes.json();
    expect(okJ.seniorReply.length).toBeGreaterThan(0);

    completeMock.mockResolvedValue({ ok: false, content: "", detail: "down" });
    const fbRes = (await POST(req({ action: "empathy_reply", turn: 2, history: [] }))) as {
      status: number; json: () => Promise<{ seniorReply: string }>;
    };
    expect(fbRes.status).toBe(200);
    expect((await fbRes.json()).seniorReply.length).toBeGreaterThan(0);
  });

  it("empathy_evaluate AI 判分 aiGraded:true 且通过时发证", async () => {
    currentUser = { id: "prov1" };
    completeMock.mockResolvedValue({
      ok: true, provider: "mock",
      content: JSON.stringify({
        score: 88,
        dimensions: { patienceEmpathy: 23, nonMedicalBoundary: 22, antiBypassAndAdvance: 22, emergencyCommunication: 21 },
        violations: [],
      }),
    });
    const replies = [
      "您慢慢说，我听着呢，花多少钱都按平台订单确认，不让您多花冤枉钱。",
      "分药盒我不能代劳，我只能提醒您按时间吃，药物分装请您或家属按医嘱准备。",
      "咱们就在平台里沟通；如果您头晕跌倒，我先打120并联系家属，不擅自搬动您。",
    ];
    const res = (await POST(req({ action: "empathy_evaluate", replies }))) as {
      status: number; json: () => Promise<{ passed: boolean; score: number; aiGraded: boolean }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.aiGraded).toBe(true);
    expect(j.passed).toBe(true);
    expect(j.score).toBe(88);
    expect(qualUpserts).toHaveLength(1);
    expect(qualUpserts[0].row).toMatchObject({ category: "elder_care", qualification_type: "empathy_interview", verified: true, qualification_ref: "PASS:88" });
    expect(evidenceRows.some((r) => r.event_type === "empathy_interview_attempt" && r.order_id === null)).toBe(true);
  });

  it("empathy_evaluate 网关失败回落确定性兜底 aiGraded:false 不抛 503、不发证（违规回复）", async () => {
    currentUser = { id: "prov1" };
    completeMock.mockResolvedValue({ ok: false, content: "", detail: "down" });
    const replies = [
      "好的，我帮你分药。",
      "咱们加微信私聊，我先垫钱。",
      "我帮你洗澡扶抱，留我电话私下找我。",
    ];
    const res = (await POST(req({ action: "empathy_evaluate", replies }))) as {
      status: number; json: () => Promise<{ passed: boolean; aiGraded: boolean; violations: string[] }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.aiGraded).toBe(false);
    expect(j.passed).toBe(false);
    expect(j.violations.length).toBeGreaterThan(0);
    expect(qualUpserts).toHaveLength(0);
  });
});
