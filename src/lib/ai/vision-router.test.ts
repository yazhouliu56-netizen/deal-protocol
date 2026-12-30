import { describe, expect, it, vi } from "vitest";
import { callVisionModel } from "./vision-router";

const ENV_WITH_KEY: Record<string, string | undefined> = {
  VISION_PROVIDER: "auto",
  DASHSCOPE_API_KEY: undefined,
  ZHIPU_API_KEY: undefined,
  GEMINI_API_KEY: "test-gemini-key",
};

function okFetch(capture: { url?: string; body?: string }) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    capture.url = url;
    capture.body = String(init?.body ?? "");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: "{\"facts\":[\"ok\"]}" } }],
      }),
    } as unknown as Response;
  });
}

describe("callVisionModel 4B 统一视觉助手", () => {
  it("伴随文本强制脱敏：手机号/标签姓名/门牌不入模", async () => {
    const capture: { url?: string; body?: string } = {};
    const r = await callVisionModel({
      text: "需求方：张三 在地址：北京市朝阳区望京SOHO第2栋1508室 电话13812345678 请核对",
      systemText: "联系人：李四 13812345678",
      images: ["data:image/jpeg;base64,AAA"],
      env: ENV_WITH_KEY,
      fetchImpl: okFetch(capture) as never,
    });
    expect(r?.content).toContain("ok");
    expect(r?.model).toBeTruthy();
    const body = capture.body ?? "";
    expect(body).not.toContain("13812345678");
    expect(body).not.toContain("张三");
    expect(body).not.toContain("李四");
    expect(body).not.toContain("1508");
    expect(body).toContain("[手机号已脱敏]");
  });

  it("无 Key 返回 null 且不发出请求", async () => {
    const fetchImpl = vi.fn();
    const r = await callVisionModel({
      text: "任意文本",
      images: ["data:image/jpeg;base64,AAA"],
      env: { VISION_PROVIDER: "auto", GEMINI_API_KEY: undefined, DASHSCOPE_API_KEY: undefined, ZHIPU_API_KEY: undefined },
      fetchImpl: fetchImpl as never,
    });
    expect(r).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("无图返回 null", async () => {
    const r = await callVisionModel({
      text: "任意文本",
      images: [],
      env: ENV_WITH_KEY,
      fetchImpl: vi.fn() as never,
    });
    expect(r).toBeNull();
  });

  it("上游非 2xx 抛错交调用方降级（绝不静默吞成空成功）", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response);
    await expect(
      callVisionModel({
        text: "任意文本",
        images: ["data:image/jpeg;base64,AAA"],
        env: ENV_WITH_KEY,
        fetchImpl: fetchImpl as never,
      }),
    ).rejects.toThrow("vision 503");
  });
});
