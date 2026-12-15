import { describe, expect, it } from "vitest";
import {
  capsulePriceMapFromEntries,
  findDirectoryCity,
  loadServiceEntries,
  resolveCity,
  startPriceYuan,
} from "./catalog";

type Row = Record<string, unknown>;

/** 极简 PostgREST 链 fake：支持 select/eq/in/ilike/gte/order/limit + thenable。 */
function fakeSvc(tables: Record<string, Row[]>) {
  const svc = {
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const ins: Array<[string, unknown[]]> = [];
      const ilikes: Array<[string, string]> = [];
      const gtes: Array<[string, string]> = [];
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
        in: (c: string, v: unknown[]) => { ins.push([c, v]); return b; },
        ilike: (c: string, v: string) => { ilikes.push([c, v]); return b; },
        gte: (c: string, v: string) => { gtes.push([c, v]); return b; },
        order: () => b,
        limit: (n: number) => { limitN = n; return b; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          let rows = [...(tables[table] ?? [])];
          for (const [c, v] of eqs) rows = rows.filter((r) => r[c] === v);
          for (const [c, vs] of ins) rows = rows.filter((r) => vs.includes(r[c] as never));
          for (const [c, v] of ilikes) {
            const needle = v.replace(/%/g, "").toLowerCase();
            rows = rows.filter((r) => String(r[c] ?? "").toLowerCase().includes(needle));
          }
          for (const [c, v] of gtes) rows = rows.filter((r) => String(r[c] ?? "") >= v);
          if (limitN != null) rows = rows.slice(0, limitN);
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      let limitN: number | null = null;
      return b;
    },
  };
  return svc as never;
}

const TEMPLATE_ROWS: Row[] = [
  {
    ammo_id: "errand-v1", category: "同城跑腿", value_type: "functional", lifecycle_status: "official",
    pricing_config: { minYuan: 30, maxYuan: 80, recYuan: 45, floorYuan: 15 },
    guide_questions: [{ key: "itemInfo", question: "是什么物品？", required: true, widget: "chips" }],
    aliases: ["跑腿", "代买"], enabled: true,
  },
  {
    ammo_id: "massage-v1", category: "上门按摩", value_type: "experiential", lifecycle_status: "official",
    pricing_config: { minYuan: 120, maxYuan: 240, recYuan: 160, floorYuan: 60 },
    guide_questions: [], aliases: ["按摩"], enabled: true,
  },
  {
    ammo_id: "noprice-v1", category: "无价模板", value_type: "functional", lifecycle_status: "trial",
    pricing_config: {}, guide_questions: [], aliases: [], enabled: true,
  },
];

describe("批17A 服务目录数据层", () => {
  it("只收有合法价格区间的已启用模板并带起价", async () => {
    const svc = fakeSvc({ ammo_templates: TEMPLATE_ROWS, contracts: [] });
    const entries = await loadServiceEntries(svc);
    expect(entries.map((e) => e.ammoId)).toEqual(["errand-v1", "massage-v1"]);
    expect(startPriceYuan(entries[0])).toBe(30);
    expect(entries[0].guideQuestions).toEqual([{ question: "是什么物品？", required: true }]);
  });

  it("近90天成交按类目/别名归集计数", async () => {
    const svc = fakeSvc({
      ammo_templates: TEMPLATE_ROWS,
      contracts: [
        { terms: { category: "同城跑腿" }, settled_at: "2026-12-10T00:00:00.000Z", fund_status: "SETTLED" },
        { terms: JSON.stringify({ category: "跑腿" }), settled_at: "2026-12-11T00:00:00.000Z", fund_status: "SETTLED" },
        { terms: { category: "上门按摩" }, settled_at: "2026-06-01T00:00:00.000Z", fund_status: "SETTLED" },
      ],
    });
    const entries = await loadServiceEntries(svc);
    const errand = entries.find((e) => e.ammoId === "errand-v1");
    const massage = entries.find((e) => e.ammoId === "massage-v1");
    // 90 天窗由 gte 过滤（fake 按时间串比较）：6 月那条被窗口剔除
    expect(errand?.settled90d).toBe(2);
    expect(massage?.settled90d).toBe(0);
  });

  it("种子城市直放行、荒城市无信号拦截（404 护栏）", async () => {
    const svc = fakeSvc({ demands: [{ id: "d1", location: "火星城·一号坑" }] });
    expect(findDirectoryCity("BEIJING")?.name).toBe("北京");
    expect((await resolveCity(svc, "beijing"))?.name).toBe("北京");
    expect((await resolveCity(svc, "火星城"))?.seedOpen).toBe(false);
    expect(await resolveCity(svc, "nowhere-city")).toBeNull();
  });

  it("胶囊起价映射含类目与别名、先到先得", () => {
    const map = capsulePriceMapFromEntries([
      { category: "同城跑腿", aliases: ["跑腿"], base: { min: 30, max: 80, rec: 45, label: "x" } },
      { category: "跑腿", aliases: [], base: { min: 99, max: 99, rec: 99, label: "y" } },
    ]);
    expect(map["同城跑腿"]).toBe(30);
    expect(map["跑腿"]).toBe(30);
  });

  it("目录项零 PII 字段（仅模板聚合字段）", async () => {
    const svc = fakeSvc({ ammo_templates: TEMPLATE_ROWS, contracts: [] });
    const [first] = await loadServiceEntries(svc);
    const keys = Object.keys(first).sort();
    expect(keys).toEqual(["ammoId", "base", "category", "guideQuestions", "settled90d", "valueType"]);
    expect(JSON.stringify(first)).not.toMatch(/phone|email|@oto|1300000/i);
  });
});
