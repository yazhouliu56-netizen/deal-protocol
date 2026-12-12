/**
 * 8B E2E-1 · AI 对话舱全交互确定性考卷（mock interpret，真实浏览器点击）。
 * 用法：node scripts/e2e-user-cabin.mjs（需 :3000 服务在跑）
 * 覆盖：微件渲染 / 连续点芯片乐观确认不丢失 / 追问绝不连播重复 / text 真输入聚焦回车 /
 *       草案卡手改不被 AI 覆盖 / 切视角+刷新暂存保留 / 发布门禁与真实发单落库。
 * 可选：E2E_REAL_LLM=1 末尾追加一条非阻断真实大模型冒烟（仅记录，不计失败）。
 * 清理：finally 按标题+创建时间删本次发布的单与协议（服务角色客户端，凭据不回显）。
 */
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "node:fs";
import { getE2eBaseUrl, getDefaultLaunchOptions } from "./lib/e2e-channel.mjs";
import { attachErrorCollectors, errorViolations, scanPage, scanPage375 } from "./lib/dom-guard.mjs";

const BASE = getE2eBaseUrl();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function step(name, cond, extra = "") {
  if (cond) { pass++; console.log(`PASS ${name} ${extra}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}

function loadEnv(p) {
  const m = {};
  if (!existsSync(p)) return m;
  for (const l of readFileSync(p, "utf8").split("\n")) {
    const x = l.match(/^([A-Z_]+)=(.*)$/);
    if (x) m[x[1]] = x[2].trim();
  }
  return m;
}
const env = { ...loadEnv(".env"), ...loadEnv(".env.local") };
const svc = env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;

const TIME_Q = "希望什么时候上门？比如：明天上午 10 点";
const AREA_Q = "服务地址在哪里？比如：幸福家园小区";

function guided(vals = {}) {
  return [
    { key: "itemInfo", question: "是什么物品？", options: ["普通物品", "贵重物品", "其他"], required: true, value: vals.itemInfo ?? "", widget: "chips" },
    { key: "weight", question: "物品多重？", options: ["1kg以内", "5kg以内", "5kg以上"], required: true, value: vals.weight ?? "", widget: "chips" },
    { key: "fragileConfirm", question: "易碎吗？", options: ["不易碎", "易碎品"], required: false, value: vals.fragile ?? "", widget: "toggle" },
    { key: "pickupAddress", question: "从哪里取件？", options: [], required: true, value: vals.pickup ?? "", widget: "text" },
  ];
}
const STAGES = [{ title: "取送交接", weightPct: 100, acceptance: "双端核销拍照" }];
const PREVIEW = {
  title: "同城跑腿服务协议",
  responsibilities: ["按时取送并双端核销"],
  acceptanceRules: ["取送交接（100%）：双端核销拍照"],
  breachNotes: ["超时未送达按约定赔付"],
};
function mockBody(text) {
  const base = { category: "同城跑腿", time: "", area: "", budgetYuan: 40, note: "文件比较贵重" };
  const scrambled = { category: "同城跑腿", time: "今天上午10点", area: "别处", budgetYuan: 999, note: "" };
  const common = {
    photoFacts: [],
    source: "llm",
    domainProfile: { scene: "同城跑腿", focusTags: ["取送双址核销", "贵重物品保价"] },
    suggestedStages: STAGES,
    liveProtocolPreview: PREVIEW,
  };
  if (text.includes("5kg以内")) {
    return { ...common, draft: { ...scrambled, area: "幸福家园小区" }, missing: [], question: AREA_Q, guidedFields: guided() };
  }
  if (text.includes("其他")) {
    // 模拟服务端复读同一句（客户端必须靠去重+队列轮换不连播）
    return { ...common, draft: scrambled, missing: [], question: TIME_Q, guidedFields: guided() };
  }
  if (text.includes("公司前台")) {
    return { ...common, draft: scrambled, missing: [], question: "易碎吗？请确认一下", guidedFields: guided() };
  }
  if (text.includes("易碎品")) {
    return {
      ...common,
      draft: scrambled,
      missing: [],
      question: null,
      guidedFields: guided({ itemInfo: "其他", weight: "5kg以内", fragile: "易碎品", pickup: "公司前台" }),
    };
  }
  return { ...common, draft: base, missing: ["time", "area"], question: TIME_Q, guidedFields: guided() };
}

const startedAt = new Date().toISOString();
const browser = await chromium.launch(getDefaultLaunchOptions());
const page = await (await browser.newContext()).newPage();
const bag = [];
attachErrorCollectors(page, bag);
let publishedDemandId = null;

async function bodyText() { return page.evaluate(() => document.body.innerText).catch(() => ""); }
async function waitFor(fn, label, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await fn()) return true; } catch { /* 页面跳转中 */ }
    await sleep(400);
  }
  console.log(`WAIT_TIMEOUT ${label}`);
  return false;
}
async function bubbleCount(exact) {
  return page.evaluate((t) => {
    const box = document.querySelector("[data-testid='chat-scroll']");
    if (!box) return 0;
    return [...box.querySelectorAll(":scope > div")].filter((d) => (d.textContent || "").trim() === t).length;
  }, exact).catch(() => -1);
}

try {
  // 登录 A（开发快捷登录）
  await page.goto(BASE + "/", { waitUntil: "networkidle", timeout: 90000 });
  await page.waitForTimeout(1500);
  await page.getByText(/一键登录.*A/).first().click();
  await page.waitForTimeout(3500);

  // 安装确定性 mock（只拦 interpret，发布走真实接口）
  await page.route("**/api/publish/interpret", async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(mockBody(String(body?.text ?? ""))),
    });
  });

  // 1) 示例胶囊 → 微件渲染（chips + toggle + 真文本输入框）
  await page.getByText("同城急件跑腿").first().click();
  const r1 = await waitFor(async () => (await bodyText()).includes("是什么物品？"), "R1 guided");
  step("R1 引导渲染", r1);
  const chips = await page.locator("[data-testid='guided-fields'] button").allInnerTexts().catch(() => []);
  step("R1 chips 含 其他/5kg以内", chips.some((t) => t.trim() === "其他") && chips.some((t) => t.trim() === "5kg以内"), JSON.stringify(chips.slice(0, 8)));
  const textInput = page.locator("[data-widget='text'] input").first();
  step("R1 text 题渲染真实输入框", (await textInput.count().catch(() => 0)) > 0);
  const toggleBtns = await page.locator("[data-widget='toggle'] button").count().catch(() => 0);
  step("R1 toggle 渲染", toggleBtns >= 2, `count=${toggleBtns}`);

  // 发布门禁：未齐时禁用且缺项清单可见（含时间与必填引导）
  let t = await bodyText();
  const confirmBtn = page.getByRole("button", { name: /确认协议草案并发布匹配/ }).first();
  step("R1 发布禁用+缺项清单", (await confirmBtn.isDisabled().catch(() => true)) && t.includes("什么物品") && t.includes("期望时间"));

  // 2) 草案卡手改三件（此时先于芯片，防止被 AI 覆盖的证据链完整）
  await page.getByRole("button", { name: "修改期望时间" }).click();
  await page.waitForTimeout(400);
  await page.getByLabel("修改期望时间").fill("明天下午三点");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "修改服务地点" }).click();
  await page.waitForTimeout(400);
  await page.getByLabel("修改服务地点").fill("国贸A座");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "修改预算" }).click();
  await page.waitForTimeout(400);
  await page.getByLabel("预算金额").fill("55");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  t = await bodyText();
  step("手改 时间/地点/预算 生效", t.includes("明天下午三点") && t.includes("国贸A座") && t.includes("¥55"));

  // 3) 连点两个芯片：乐观确认不丢失 + 追问不复读 + 手改不被覆盖
  await page.getByRole("button", { name: "其他", exact: true }).click();
  const c1 = await waitFor(async () => (await bodyText()).includes("已确认：其他"), "其他乐观确认");
  step("点「其他」乐观确认不丢失", c1);
  t = await bodyText();
  step("R2 复读被压制（TIME_Q 气泡仅 1 条）", (await bubbleCount(TIME_Q)) === 1, `count=${await bubbleCount(TIME_Q)}`);
  step("R2 后手改仍在（时间/地点/预算）", t.includes("明天下午三点") && t.includes("国贸A座") && t.includes("¥55"));

  await page.getByRole("button", { name: "5kg以内", exact: true }).click();
  const c2 = await waitFor(async () => (await bodyText()).includes("已确认：5kg以内"), "5kg乐观确认");
  step("点「5kg以内」乐观确认不丢失", c2);
  t = await bodyText();
  step("双芯片并存（其他仍在）", t.includes("已确认：其他") && t.includes("已确认：5kg以内"));
  step("R3 追问轮换（AREA_Q 已出现且 TIME_Q 不重复）", t.includes(AREA_Q) && (await bubbleCount(TIME_Q)) === 1);

  // 4) text 题真实聚焦打字回车
  await textInput.click();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("placeholder")?.includes("直接回答") ?? false).catch(() => false);
  step("text 输入框真聚焦", focused);
  await textInput.fill("公司前台");
  await page.keyboard.press("Enter");
  const c3 = await waitFor(async () => (await bodyText()).includes("已确认：公司前台"), "text 题确认");
  step("text 题回车写入草案", c3);

  // 5) toggle 点选
  await page.getByRole("button", { name: "易碎品", exact: true }).click();
  const c4 = await waitFor(async () => (await bodyText()).includes("已确认：易碎品"), "toggle 确认");
  step("toggle 确认", c4);
  t = await bodyText();
  step("全程手改未被覆盖", t.includes("明天下午三点") && t.includes("国贸A座") && t.includes("¥55"));

  // 6) 切视角 + 刷新暂存保留
  await page.getByText("我是服务方").first().click();
  await page.waitForTimeout(1500);
  await page.getByText("我是需求方").first().click();
  await page.waitForTimeout(2500);
  t = await bodyText();
  step("切视角草稿保留", t.includes("明天下午三点") && t.includes("已确认：其他"));
  await page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(3000);
  t = await bodyText();
  step("刷新后草稿保留（sessionStorage）", t.includes("明天下午三点") && t.includes("已确认：5kg以内"));

  // 7) DOM 守卫（首页登录态）
  const v1 = await scanPage(page, "cabin-home");
  step("DOM 守卫 首页零违规", v1.length === 0, v1.join(" | ").slice(0, 400));

  // 8) 发布按钮此刻应可用并真实发单
  await page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(2500);
  const enabled = !(await page.getByRole("button", { name: /确认协议草案并发布匹配/ }).first().isDisabled().catch(() => true));
  step("补齐后发布按钮启用", enabled);
  await page.getByRole("button", { name: /确认协议草案并发布匹配/ }).first().click();
  const pub = await waitFor(async () => (await bodyText()).includes("发布成功"), "发布成功", 30000);
  step("真实发布落库成功", pub);
  if (svc) {
    const { data } = await svc.from("demands").select("id").eq("title", "同城跑腿").gte("created_at", startedAt).order("created_at", { ascending: false }).limit(1);
    publishedDemandId = data?.[0]?.id ?? null;
    step("DB 可查本次单", !!publishedDemandId, String(publishedDemandId));
  }

  // 375px 首页
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(2500);
  const v375 = await scanPage375(page, "cabin-home-375");
  step("375px 首页无溢出", v375.length === 0, v375.join("|"));
  await page.setViewportSize({ width: 1280, height: 900 });

  // 可选真实大模型冒烟（非阻断）
  if (process.env.E2E_REAL_LLM === "1") {
    try {
      await page.unroute("**/api/publish/interpret");
      await page.reload({ waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(2500);
      await page.getByText("医院陪护看护").first().click().catch(() => {});
      await waitFor(async () => (await bodyText()).includes("陪") , "real llm", 60000);
      console.log("REAL_LLM_SMOKE=done(non-blocking)");
    } catch (e) {
      console.log("REAL_LLM_SMOKE warn: " + String(e).slice(0, 160));
    }
  }
} catch (e) {
  fail++;
  console.log("FATAL " + String(e?.stack ?? e).slice(0, 600));
} finally {
  const errs = errorViolations(bag, "cabin");
  for (const v of errs) { fail++; console.log("FAIL " + v); }
  if (svc && publishedDemandId) {
    try {
      const { data: crow } = await svc.from("contracts").select("id").eq("demand_id", publishedDemandId).maybeSingle();
      if (crow?.id) {
        for (const [t, col] of [["milestone_schedules", "contract_id"], ["contracts", "id"]]) {
          await svc.from(t).delete().eq(col, crow.id).then(() => {}, () => {});
        }
      }
      const { data: drow } = await svc.from("demands").select("protocol_id").eq("id", publishedDemandId).maybeSingle();
      await svc.from("demands").delete().eq("id", publishedDemandId).then(() => {}, () => {});
      if (drow?.protocol_id) await svc.from("protocols").delete().eq("id", drow.protocol_id).then(() => {}, () => {});
      console.log("CLEANUP published demand removed");
    } catch (e) {
      console.log("CLEANUP warn: " + String(e).slice(0, 160));
    }
  }
  await browser.close().catch(() => {});
}
console.log(`E2E_USER_CABIN pass=${pass} fail=${fail}`);
process.exit(fail > 0 ? 1 : 0);
