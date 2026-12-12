/**
 * 8B E2E-2 · 双角色完整业务闭环（真实库 + 真实测试双账号）。
 * 用法：node scripts/e2e-user-journey.mjs（需 :3000 服务在跑、本地 Supabase 已启动）
 * 覆盖：A 发单(多期+整单) → B 大厅(地点/预算/筛选/无脏单) → 接单确认页(无付款动词/退款两组)
 *   → 修改约定(保持原约还原) → 担保付款 → 单轨履约(凭证不足就地红字→传图交验)
 *   → AI 初检 → 逐期放款 → 整单合成放款(C2) → 双评信用变化 → 个人中心/技能页断言。
 * 清理（finally）：删本次全部单/合同/通知并还原 B 档案快照，DB 0 残留可断言。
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
  for (const l of readFileSync(p, "utf8").split(/\r?\n/)) {
    const x = l.match(/^([A-Z_]+)=(.*)$/);
    if (x) m[x[1]] = x[2].trim();
  }
  return m;
}
const env = { ...loadEnv(".env"), ...loadEnv(".env.local") };
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("e2e-user-journey SKIP（supabase env 缺席）");
  process.exit(0);
}
const svc = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);
const testStartIso = new Date().toISOString();
let profSnapshot = null;
let userAId = null, userBId = null; // 经 quick-login 后从 /api/profile 回查补填

const browser = await chromium.launch(getDefaultLaunchOptions());
const errorsA = [], errorsB = [];

async function newCtx(which, bag) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  attachErrorCollectors(page, bag);
  await page.goto(BASE + "/", { waitUntil: "networkidle", timeout: 90000 });
  await page.waitForTimeout(1500);
  await page.getByText(new RegExp("一键登录.*" + which)).first().click();
  await page.waitForTimeout(3500);
  const prof = await page.evaluate(async () => {
    const r = await fetch("/api/profile");
    const j = await r.json().catch(() => ({}));
    return j.user ?? null;
  }).catch(() => null);
  return { ctx, page, prof };
}
async function text(page) { return page.evaluate(() => document.body.innerText).catch(() => ""); }
async function waitText(page, needle, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if ((await text(page)).includes(needle)) return true;
    await sleep(600);
  }
  return false;
}
async function publishViaApi(page, payload) {
  return page.evaluate(async (p) => {
    const r = await fetch("/api/demands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, id: j.id ?? null };
  }, payload).catch(() => ({ status: 0, id: null }));
}
async function grabViaUi(page) {
  await page.getByRole("button", { name: /立即接单/ }).first().click();
  await page.waitForTimeout(6000);
}

try {
  const A = await newCtx("A", errorsA);
  const B = await newCtx("B", errorsB);
  userAId = A.prof?.id ?? null;
  userBId = B.prof?.id ?? null;
  step("双账号登录取档", !!(userAId && userBId));
  if (userBId) {
    const { data } = await svc.from("profiles").select("name, phone, bio, skills, service_areas, accepts_custom, credit_score").eq("id", userBId).maybeSingle();
    profSnapshot = data ?? null;
  }

  // ── A 发两单（API 直发，确定性载荷；后续全 UI 驱动）──
  const d1res = await publishViaApi(A.page, {
    title: "8B验收单-多期履约",
    budget: 200,
    category: "家电维修",
    ammoId: "appliance-repair-v1",
    bizParams: { area: "幸福家园", domainFocus: { scene: "家电维修", focusTags: ["完工对比照片"], photoFacts: ["现场漏水"] } },
    stages: [
      { title: "上门检测维修", weightPct: 40, acceptance: "维修完成试机；完工须提供现场对比照片" },
      { title: "完工交付", weightPct: 60, acceptance: "整体完工确认；完工须提供现场对比照片" },
    ],
  });
  const d2res = await publishViaApi(A.page, {
    title: "8B验收单-整单",
    budget: 120,
    category: "日常保洁",
    ammoId: "housekeeping-v1",
    bizParams: { area: "望京" },
    stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
  });
  step("A 发单两单落库", d1res.status === 201 && d2res.status === 201, `d1=${d1res.status} d2=${d2res.status}`);
  async function demandIdByTitle(title) {
    const { data } = await svc.from("demands").select("id").eq("title", title).order("created_at", { ascending: false }).limit(1).maybeSingle();
    return data?.id ?? null;
  }
  const demand1 = await demandIdByTitle("8B验收单-多期履约");
  const demand2 = await demandIdByTitle("8B验收单-整单");
  step("两单 DB 可查", !!(demand1 && demand2));

  // ── B 大厅：地点/预算/筛选/无脏单 ──
  await B.page.goto(BASE + "/?view=provider", { waitUntil: "networkidle", timeout: 90000 });
  await B.page.waitForTimeout(3500);
  let tb = await text(B.page);
  step("大厅见地点", tb.includes("地点：幸福家园") || tb.includes("幸福家园"));
  step("大厅单价标注需求方预算", tb.includes("需求方预算 ¥200"));
  step("大厅筛选控件存在", (await B.page.locator('[data-testid="hall-filters"]').count().catch(() => 0)) > 0);
  step("大厅无调试脏单", !tb.includes("调试匹配"));
  await B.page.getByPlaceholder(/搜标题/).fill("不存在的词xyz").catch(() => {});
  await B.page.waitForTimeout(1200);
  tb = await text(B.page);
  step("搜索无结果提示+清除筛选", tb.includes("没有符合筛选"));
  await B.page.getByText("清除筛选").click().catch(() => {});
  await B.page.waitForTimeout(1200);
  tb = await text(B.page);
  step("清除筛选恢复列表", tb.includes("8B验收单-多期履约"));
  const guardHall = await scanPage(B.page, "hall");
  step("DOM 守卫 大厅零违规", guardHall.length === 0, guardHall.join(" | ").slice(0, 300));

  // 按标题精准点卡内接单钮（祖先容器定位易抓错单——8B 实测教训）
  async function grabByTitle(page, title) {
    return page.evaluate((t) => {
      const btns = [...document.querySelectorAll("button")].filter((b) => (b.textContent || "").includes("立即接单"));
      for (const b of btns) {
        let n = b;
        for (let i = 0; i < 10 && n; i++) {
          const grabs = [...n.querySelectorAll("button")].filter((x) => (x.textContent || "").includes("立即接单"));
          if ((n.textContent || "").includes(t) && grabs.length === 1) { b.click(); return true; }
          n = n.parentElement;
        }
      }
      return false;
    }, title).catch(() => false);
  }
  const grabbed1 = await grabByTitle(B.page, "8B验收单-多期履约");
  if (!grabbed1) await grabViaUi(B.page);
  const onContract = await waitText(B.page, "接单确认与服务约定", 20000);
  step("接单落地确认页（源自要约）", onContract);
  tb = await text(B.page);
  const btnTexts = await B.page.evaluate(() => [...document.querySelectorAll("button")].map((b) => (b.textContent || "").trim())).catch(() => []);
  step("服务方页无付款动词按钮", !btnTexts.some((t) => t.includes("去付款托管") || t.includes("同意协议并模拟") || t.includes("全款担保托管支付")));
  const contract1Url = B.page.url();
  const contract1Id = contract1Url.split("/contracts/")[1]?.replace(/[^a-f0-9-]/g, "") || null;
  step("退款两组人话无阶段5", tb.includes("若需求方取消/违约") && tb.includes("若服务方爽约/违约") && !tb.includes("阶段 5") && !tb.includes("阶段5") && !tb.includes("客户全退"));

  // ── 修改约定三分支：B 发起改价 → A 保持原约 ──
  await B.page.getByText("发起修改约定").first().click().catch(() => {});
  await B.page.waitForTimeout(1200);
  await B.page.getByLabel("协议金额（元）").fill("180").catch(async () => {
    await B.page.locator('input[type="number"]').first().fill("180");
  });
  await B.page.getByRole("button", { name: /提交修改/ }).first().click();
  const negDone = await waitText(B.page, "等待对方确认修改约定", 20000);
  step("B 发起修改约定成功", negDone);

  await A.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "networkidle", timeout: 90000 });
  await A.page.waitForTimeout(3500);
  let ta = await text(A.page);
  step("A 见红绿对比(¥180)", ta.includes("修改约定变更对比") && ta.includes("¥180"));
  const keepBtn = A.page.getByRole("button", { name: /保持原约（按原条款锁定）/ }).first();
  // 以库状态为准轮询（dev 服务器首编译慢时 POST 可能迟到，DOM 文案断言易误判）
  let keptDb = false;
  for (let attempt = 0; attempt < 3 && !keptDb; attempt++) {
    await keepBtn.click().catch(() => {});
    for (let i = 0; i < 10 && contract1Id; i++) {
      await sleep(1000);
      const { data: dbg } = await svc.from("contracts").select("negotiation_status, amount").eq("id", contract1Id).maybeSingle();
      if (dbg?.negotiation_status === "LOCKED") { keptDb = true; break; }
    }
    if (!keptDb) console.log(`KEEP_ATTEMPT_${attempt + 1}_PENDING`);
  }
  if (keptDb) {
    await A.page.reload({ waitUntil: "networkidle" }).catch(() => {});
    await A.page.waitForTimeout(3000);
  }
  const kept = keptDb && (await waitText(A.page, "全款托管", 15000));
  ta = await text(A.page);
  const amtIdx = ta.indexOf("合同金额");
  console.log(`KEEP_DETAIL keptDb=${keptDb} kept=${kept} has200=${ta.includes("¥200")} hasAccept=${ta.includes("接受修改并锁定")} hasKeep=${ta.includes("保持原约")} amtSnippet=${JSON.stringify(ta.slice(Math.max(0, amtIdx), amtIdx + 40))}`);
  step("A 保持原约→锁定且金额还原¥200", kept && ta.includes("¥200") && !ta.includes("接受修改并锁定"));

  // ── A 付款托管（UI 确认弹窗）──
  const payBtns = await A.page.evaluate(() =>
    [...document.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).filter((t) => t.includes("托管") || t.includes("付款")),
  ).catch(() => []);
  console.log("PAY_BTNS=" + JSON.stringify(payBtns));
  await A.page.getByRole("button", { name: /模拟托管|全款担保托管支付/ }).first().click().catch(async () => {
    await A.page.getByText(/付款 ¥200|托管付款/).first().click();
  });
  await A.page.waitForTimeout(2000);
  const dialogBtns = await A.page.evaluate(() =>
    [...document.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).filter((t) => t.includes("确认") && (t.includes("托管") || t.includes("付款"))),
  ).catch(() => []);
  console.log("PAY_DIALOG_BTNS=" + JSON.stringify(dialogBtns));
  await A.page.locator("button", { hasText: /确认模拟托管付款|确认全款担保托管/ }).last().click().catch(() => {});
  const paid = await waitText(A.page, "履约进度与分期验收", 25000);
  step("A 担保付款进入履约", paid);

  // ── B 单轨履约 + 凭证不足就地红字 + 传图交验 ──
  await B.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "networkidle", timeout: 90000 });
  await B.page.waitForTimeout(3500);
  for (const label of ["我已出发", "我已到达现场", "开始服务"]) {
    const b = B.page.getByRole("button", { name: label });
    if (await b.count().catch(() => 0)) {
      await b.first().click();
      await B.page.waitForTimeout(3000);
    }
  }
  tb = await text(B.page);
  step("B 三步推进到位（服务进行中）", tb.includes("服务进行中"));
  // 只填说明（1 条）点交验 → 就地红字
  await B.page.locator('input[placeholder*="交付说明"]').first().fill("已修复漏水").catch(() => {});
  await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
  await B.page.waitForTimeout(1500);
  tb = await text(B.page);
  step("凭证不足就地红字提示", tb.includes("还差凭证"));
  // 补图再交验
  await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
  await B.page.waitForTimeout(2000);
  await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
  const sub1 = await waitText(B.page, "已交验（待放款）", 20000);
  step("第1期传图交验成功", sub1);

  // ── A 初检 + 第1期放款 ──
  await A.page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await A.page.waitForTimeout(3000);
  await A.page.getByText("AI 帮我看一眼凭证").first().click().catch(() => {});
  await A.page.waitForTimeout(5000);
  const panel1 = await A.page.locator('[data-testid="inspect-panel"]').count().catch(() => 0);
  const panelTxt = await A.page.locator('[data-testid="inspect-panel"]').first().innerText().catch(() => "");
  step("A 初检面板出现(含真图标记或降级说明)", panel1 > 0 && panelTxt.includes("初检参考"), panelTxt.slice(0, 80).replace(/\s+/g, " "));
  await A.page.getByText("确认验收并放款本期").first().click().catch(() => {});
  await A.page.waitForTimeout(1200);
  await A.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
  const rel1 = await waitText(A.page, "已放款", 20000);
  step("第1期放款成功", rel1);

  // ── 第2期交验放款 → 结算 ──
  await B.page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await B.page.waitForTimeout(3000);
  await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof2.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
  await B.page.waitForTimeout(2000);
  await B.page.locator('input[placeholder*="交付说明"]').first().fill("整体完工确认").catch(() => {});
  await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
  await waitText(B.page, "已交验（待放款）", 20000).catch(() => false);
  await A.page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await A.page.waitForTimeout(3000);
  await A.page.getByText("确认验收并放款本期").first().click().catch(() => {});
  await A.page.waitForTimeout(1200);
  await A.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
  const settled = await waitText(A.page, "已结算 · 分账结果", 25000);
  step("第2期放款全单结算", settled);

  // ── 双评 + 信用变化 ──
  const creditBefore = profSnapshot?.credit_score ?? null;
  await A.page.getByRole("button", { name: "5★" }).click().catch(() => {});
  await A.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
  await A.page.waitForTimeout(3000);
  await B.page.reload({ waitUntil: "networkidle" }).catch(() => {});
  await B.page.waitForTimeout(3000);
  await B.page.getByRole("button", { name: "4★" }).click().catch(() => {});
  await B.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
  await B.page.waitForTimeout(3000);
  ta = await text(A.page);
  step("双评已提交", ta.includes("已评价过本合同"));
  if (userBId && creditBefore != null) {
    const { data: after } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
    step("B 信用分真实变化", after?.credit_score !== creditBefore, `before=${creditBefore} after=${after?.credit_score}`);
  }

  // ── 整单（无分期行）合同：删行模拟存量 → 交验 → 整单放款 ──
  await B.page.goto(BASE + "/?view=provider", { waitUntil: "networkidle", timeout: 90000 });
  await B.page.waitForTimeout(3000);
  const grabbed2 = await grabByTitle(B.page, "8B验收单-整单").catch(() => false);
  console.log("GRAB_SINGLE_CLICKED=" + grabbed2);
  await waitText(B.page, "接单确认与服务约定", 25000).catch(() => false);
  await B.page.waitForTimeout(2000);
  const contract2Url = B.page.url();
  const contract2Id = contract2Url.split("/contracts/")[1]?.replace(/[^a-f0-9-]/g, "") || null;
  step("整单合同接单落地", !!contract2Id);
  if (contract2Id) {
    await svc.from("milestone_schedules").delete().eq("contract_id", contract2Id);
    console.log("SIMULATED legacy no-row contract");
    await A.page.goto(BASE + "/workspace/contracts/" + contract2Id, { waitUntil: "networkidle", timeout: 90000 });
    await A.page.waitForTimeout(3500);
    await A.page.getByRole("button", { name: /模拟托管|全款担保托管支付|同意协议并/ }).first().click().catch(() => {});
    await A.page.waitForTimeout(1500);
    await A.page.locator("button", { hasText: /确认模拟托管付款|确认全款担保托管/ }).last().click().catch(() => {});
    await waitText(A.page, "履约进度与分期验收", 20000).catch(() => false);
    await B.page.reload({ waitUntil: "networkidle" }).catch(() => {});
    await B.page.waitForTimeout(3000);
    for (const label of ["我已出发", "我已到达现场", "开始服务"]) {
      const b = B.page.getByRole("button", { name: label });
      if (await b.count().catch(() => 0)) { await b.first().click(); await B.page.waitForTimeout(2500); }
    }
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "whole.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForTimeout(2000);
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("整单完工").catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
    await B.page.waitForTimeout(4500);
    await A.page.reload({ waitUntil: "networkidle" }).catch(() => {});
    await A.page.waitForTimeout(3000);
    const hasRelease = await waitText(A.page, "确认验收并放款本期", 15000);
    step("整单合成行出现放款按钮", hasRelease);
    await A.page.getByText("确认验收并放款本期").first().click().catch(() => {});
    await A.page.waitForTimeout(1200);
    await A.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    const wholeSettled = await waitText(A.page, "已结算 · 分账结果", 25000);
    step("C2 整单放款闭环结算", wholeSettled);
  }

  // ── 个人中心手机号只读 + 保存不覆写 ──
  await B.page.goto(BASE + "/profile", { waitUntil: "networkidle", timeout: 90000 });
  await B.page.waitForTimeout(3000);
  const phoneState = await B.page.evaluate(() => {
    const inputs = [...document.querySelectorAll("input")];
    const phone = inputs.find((i) => (i.value || "").includes("****"));
    return { maskedPresent: !!phone, disabled: phone ? phone.disabled : null, value: phone?.value ?? "" };
  }).catch(() => ({}));
  step("手机号脱敏只读展示", phoneState.maskedPresent && phoneState.disabled === true, JSON.stringify(phoneState));
  const phoneBefore = profSnapshot?.phone ?? null;
  await B.page.getByPlaceholder("请输入姓名").fill("测试师傅阿强").catch(() => {});
  await B.page.getByRole("button", { name: "保存", exact: true }).first().click().catch(() => {});
  await B.page.waitForTimeout(2500);
  if (userBId) {
    const { data: after } = await svc.from("profiles").select("phone").eq("id", userBId).maybeSingle();
    step("保存姓名未覆写手机号", (after?.phone ?? null) === (phoneBefore ?? null) || !(String(after?.phone ?? "").includes("*")), `phone=${String(after?.phone ?? "").slice(0, 3)}***`);
  }
  const guardProfile = await scanPage(B.page, "profile");
  step("DOM 守卫 个人中心零违规", guardProfile.length === 0, guardProfile.join(" | ").slice(0, 300));

  // ── 技能页自述不回填标签串 ──
  await B.page.goto(BASE + "/workspace/skills", { waitUntil: "networkidle", timeout: 90000 });
  await B.page.waitForTimeout(3000);
  const expVal = await B.page.evaluate(() => {
    const ta = document.querySelector("textarea");
    return ta ? ta.value : null;
  }).catch(() => null);
  step("技能自述框不回填标签串", expVal !== "家电维修、水电安装" && expVal !== "家电维修、 水电安装", `val=${JSON.stringify(expVal)}`);
  const guardSkills = await scanPage(B.page, "skills");
  step("DOM 守卫 技能页零违规", guardSkills.length === 0, guardSkills.join(" | ").slice(0, 300));

  // 375px 合同页
  await B.page.setViewportSize({ width: 375, height: 812 });
  await B.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "networkidle", timeout: 90000 }).catch(() => {});
  await B.page.waitForTimeout(3000);
  const v375 = await scanPage375(B.page, "contract-375");
  step("375px 合同页无溢出", v375.length === 0, v375.join("|"));
  await B.page.setViewportSize({ width: 1280, height: 900 });
} catch (e) {
  fail++;
  console.log("FATAL " + String(e?.stack ?? e).slice(0, 800));
} finally {
  for (const v of errorViolations(errorsA, "A端")) { fail++; console.log("FAIL " + v); }
  for (const v of errorViolations(errorsB, "B端")) { fail++; console.log("FAIL " + v); }
  // 清理：删 8B验收单 系列需求与关联合同/通知 + 还原 B 档案
  try {
    const { data: demands } = await svc.from("demands").select("id, protocol_id").like("title", "8B验收单%");
    for (const d of demands ?? []) {
      const { data: contracts } = await svc.from("contracts").select("id").eq("demand_id", d.id);
      for (const c of contracts ?? []) {
        for (const [t, col] of [["contract_reviews", "contract_id"], ["wallet_logs", "order_id"], ["split_records", "order_no"], ["payments", "contract_id"], ["milestone_schedules", "contract_id"], ["contract_events", "contract_id"], ["evidence_log", "order_id"], ["contracts", "id"]]) {
          await svc.from(t).delete().eq(col, c.id).then(() => {}, () => {});
        }
      }
      await svc.from("demands").delete().eq("id", d.id).then(() => {}, () => {});
      if (d.protocol_id) await svc.from("protocols").delete().eq("id", d.protocol_id).then(() => {}, () => {});
    }
    const ids = [userAId, userBId].filter(Boolean);
    if (ids.length) {
      await svc.from("notifications").delete().in("user_id", ids).gte("created_at", testStartIso).then(() => {}, () => {});
    }
    if (userBId && profSnapshot) {
      await svc.from("profiles").update({
        name: profSnapshot.name,
        bio: profSnapshot.bio ?? null,
        skills: profSnapshot.skills ?? null,
        service_areas: profSnapshot.service_areas ?? null,
        accepts_custom: profSnapshot.accepts_custom ?? null,
      }).eq("id", userBId).then(() => {}, () => {});
    }
    const { data: left } = await svc.from("demands").select("id").like("title", "8B验收单%");
    console.log(`CLEANUP left=${(left ?? []).length}`);
    if ((left ?? []).length > 0) { fail++; console.log("FAIL 清理后仍有残留单"); }
  } catch (e) {
    console.log("CLEANUP warn: " + String(e).slice(0, 200));
  }
  await browser.close().catch(() => {});
}
console.log(`E2E_USER_JOURNEY pass=${pass} fail=${fail}`);
process.exit(fail > 0 ? 1 : 0);
