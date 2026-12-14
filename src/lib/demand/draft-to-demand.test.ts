/** 5A 发射桥考卷：草案映射完整性 + 动态模板衔接（注入依赖，不打网络）。 */
import { describe, it, expect, vi } from "vitest";
import type { TalkDraft } from "@/base/order/publish-draft";
import {
  buildDemandBodyFromDraft,
  draftToDemandBody,
  ensureTemplateAmmoId,
} from "./draft-to-demand";

const draft: TalkDraft = {
  category: "装修刷墙",
  time: "下周",
  area: "海淀区某小区",
  budgetYuan: 3000,
  note: "需要包工包料，涉及高压电工",
};

describe("draftToDemandBody 纯映射", () => {
  it("五项草案 + 增项完整映射（bizParams.domainFocus 携带引导值）", () => {
    const body = draftToDemandBody(draft, {
      startsAt: "2026-12-20T09:00:00.000Z",
      extras: {
        domainProfile: { scene: "装修维修", focusTags: ["包工包料确认", "质保尾款"] },
        guidedFields: [
          { key: "materials", question: "包工包料还是只人工？", options: ["包工包料"], required: true, value: "包工包料" },
          { key: "warranty", question: "质保？", options: [], required: false, value: "" },
        ],
        suggestedStages: [
          { title: "隐蔽验收", weightPct: 40, acceptance: "拍照验收" },
          { title: "质保尾款", weightPct: 60, acceptance: "质保期满支付" },
        ],
      },
    });
    expect(body.title).toBe("装修刷墙");
    expect(body.category).toBe("装修刷墙");
    expect(body.budget).toBe(3000);
    expect(body.startsAt).toBe("2026-12-20T09:00:00.000Z");
    const biz = body.bizParams as Record<string, unknown>;
    // 模块2 隐私分层：area 永远存脱敏商圈，原始地址只进 exactAddress（履约链路）
    expect(biz.area).toBe("海淀区某小区附近");
    expect(biz.exactAddress).toBe("海淀区某小区");
    expect(biz.notes).toEqual(["需要包工包料，涉及高压电工"]);
    const focus = biz.domainFocus as Record<string, unknown>;
    expect(focus.scene).toBe("装修维修");
    expect((focus.guided as Record<string, string>).materials).toBe("包工包料");
    expect(body.stages).toHaveLength(2);
  });

  it("预算缺失时省略 budget（由发单侧门禁统一提示，不伪造）", () => {
    const body = draftToDemandBody({ ...draft, budgetYuan: 0 });
    expect("budget" in body).toBe(false);
  });

  it("阶段权重不合 100 时丢弃（不发半成品分期）", () => {
    const body = draftToDemandBody(draft, {
      extras: { suggestedStages: [{ title: "x", weightPct: 30, acceptance: "y" }] },
    });
    expect("stages" in body).toBe(false);
  });
});

describe("动态模板衔接", () => {
  it("库内命中时免生成", async () => {
    const generate = vi.fn(async () => "should-not-call");
    const id = await ensureTemplateAmmoId("装修刷墙", "装修刷墙句子", {
      findByCategory: async () => "renovation-v1",
      generate,
    });
    expect(id).toBe("renovation-v1");
    expect(generate).not.toHaveBeenCalled();
  });

  it("未命中时一句话生成落库并返回新 ammoId", async () => {
    const generate = vi.fn(async (s: string) => (s.includes("跑腿") ? "errand-v1" : null));
    const id = await ensureTemplateAmmoId("同城跑腿", "同城跑腿送文件预算30", {
      findByCategory: async () => null,
      generate,
    });
    expect(id).toBe("errand-v1");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("全桥：草案 → 带真实 ammoId 的请求体；生成失败不阻断（ammoId 缺省）", async () => {
    const ok = await buildDemandBodyFromDraft(draft, {}, {
      findByCategory: async () => null,
      generate: async () => "renovation-v1",
    });
    expect(ok.ammoId).toBe("renovation-v1");

    const degraded = await buildDemandBodyFromDraft(draft, {}, {
      findByCategory: async () => null,
      generate: async () => null,
    });
    expect("ammoId" in degraded).toBe(false);
    expect(degraded.category).toBe("装修刷墙");
  });
});

describe("6 拍照事实进发单体", () => {
  it("photoFacts 落 bizParams.domainFocus.photoFacts（截断收口）", () => {
    const body = draftToDemandBody(draft, {
      extras: {
        photoFacts: ["卫生间漏水墙面霉斑", "  ", "水管锈蚀", "x".repeat(90), "第四条应被截"],
      },
      ammoId: "renovation-v1",
    });
    const biz = body.bizParams as Record<string, unknown>;
    const focus = biz.domainFocus as Record<string, unknown>;
    const facts = focus.photoFacts as string[];
    expect(facts[0]).toBe("卫生间漏水墙面霉斑");
    expect(facts.length).toBe(3);
    expect(facts[1].length).toBeLessThanOrEqual(60);
  });

  it("无照片时不写 photoFacts 键", () => {
    const body = draftToDemandBody(draft, { extras: { photoFacts: [] } });
    const biz = (body.bizParams ?? {}) as Record<string, unknown>;
    const focus = (biz.domainFocus ?? {}) as Record<string, unknown>;
    expect("photoFacts" in focus).toBe(false);
  });

  it("批12：预授权/周期/定向复约映射到顶层与 bizParams", () => {
    const body = draftToDemandBody(draft, {
      extras: {
        quoteMode: "A1",
        preAuthorized: true,
        recurring: { frequency: "biweekly", totalCycles: 6 },
        targetProviderId: "123e4567-e89b-12d3-a456-426614174000",
        rebookFromContractId: "123e4567-e89b-12d3-a456-426614174001",
      },
    });
    expect(body.preAuthorized).toBe(true);
    expect(body.recurring).toEqual({ frequency: "biweekly", totalCycles: 6 });
    expect(body.targetProviderId).toBe("123e4567-e89b-12d3-a456-426614174000");
    expect(body.rebookFromContractId).toBe("123e4567-e89b-12d3-a456-426614174001");
    const biz = body.bizParams as Record<string, unknown>;
    expect(biz.preAuthorized).toBe(true);
    expect(biz.recurring).toEqual({ frequency: "biweekly", totalCycles: 6 });
    expect(biz.targetProviderId).toBe("123e4567-e89b-12d3-a456-426614174000");
  });
});
