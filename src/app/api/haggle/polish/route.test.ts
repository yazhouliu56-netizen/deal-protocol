// @vitest-environment node
/** 6 批 polish 路由考卷：结构化模式回 structured、普通模式向后兼容、失败 503、非法输入 400。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { completeTextMock } = vi.hoisted(() => ({
  completeTextMock: vi.fn(async () => ({
    ok: true,
    status: 200,
    content: "润色正文",
    provider: "test-provider",
    detail: undefined,
  })),
}));

vi.mock("@/adapters/ai/gateway/engine", () => ({ completeText: completeTextMock }));
vi.mock("@/lib/ai-public-guard", () => ({ aiIpGuard: () => null }));

import { POST } from "./route";

function req(body: unknown): Request {
  return new Request("http://localhost/api/haggle/polish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  completeTextMock.mockReset();
  completeTextMock.mockResolvedValue({
    ok: true,
    status: 200,
    content: "润色正文",
    provider: "test-provider",
    detail: undefined,
  });
});

describe("POST /api/haggle/polish", () => {
  it("普通模式：只回 polished/source（向后兼容，无 structured 键）", async () => {
    const res = await POST(req({ draft: "便宜点" }));
    expect(res.status).toBe(200);
    const j = (await res.json()) as Record<string, unknown>;
    expect(j.polished).toBe("润色正文");
    expect("structured" in j).toBe(false);
  });

  it("结构化模式：解析金额/分期/时间说法并回 structured", async () => {
    completeTextMock.mockResolvedValue({
      ok: true,
      status: 200,
      content: JSON.stringify({
        polished: "明天下午四点到场，分两期验收。",
        amountYuan: 250,
        startsAtISO: null,
        timeText: "明天下午四点",
        stages: [
          { title: "到场", weightPct: 50, acceptance: "打卡" },
          { title: "完工", weightPct: 50, acceptance: "照片确认" },
        ],
        notes: "明天下午四点到场，分两期验收。",
        reason: "按期施工",
      }),
      provider: "test-provider",
      detail: undefined,
    });
    const res = await POST(req({ draft: "明天下午四点到、加50材料费、分两期", structuredDraft: true }));
    expect(res.status).toBe(200);
    const j = (await res.json()) as {
      polished: string;
      structured: { amountYuan?: number; timeText?: string; stages?: unknown[] } | null;
    };
    expect(j.structured?.amountYuan).toBe(250);
    expect(j.structured?.timeText).toBe("明天下午四点");
    expect(j.structured?.stages).toHaveLength(2);
  });

  it("结构化解析失败：回纯文本 polished 且 structured 为 null（不阻断）", async () => {
    completeTextMock.mockResolvedValue({
      ok: true,
      status: 200,
      content: "不是JSON的润色文本",
      provider: "test-provider",
      detail: undefined,
    });
    const res = await POST(req({ draft: "改时间", structuredDraft: true }));
    expect(res.status).toBe(200);
    const j = (await res.json()) as { polished: string; structured: unknown };
    expect(j.polished).toContain("不是JSON");
    expect(j.structured).toBeNull();
  });

  it("LLM 失败 503；非法输入 400", async () => {
    completeTextMock.mockResolvedValue({
      ok: false,
      status: 503,
      content: "",
      provider: undefined,
      detail: "all providers down",
    } as never);
    const fail = await POST(req({ draft: "改时间" }));
    expect(fail.status).toBe(503);

    const bad = await POST(req({ draft: "   " }));
    expect(bad.status).toBe(400);
  });
});
