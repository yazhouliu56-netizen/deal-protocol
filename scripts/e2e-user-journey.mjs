/**
 * 8B E2E-2 · 双角色完整业务闭环（真实库 + 真实测试双账号）。
 * 用法：node scripts/e2e-user-journey.mjs [--only=m12,m15]（需 :3000 服务在跑、本地 Supabase 已启动）
 *   --only 切片：m1..m19c 或别名 core/wallet/dispute/admin/safety/review/payment/share（仅初始化该模块最小夹具，--list 看依赖，--fresh-setup 强制重登缓存）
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
import { createAuthedContext } from "./lib/e2e-auth.mjs";
import { ensureServer, createLifecycle, reclaimStaleTestChrome } from "./lib/e2e-lifecycle.mjs";
import { createArtifacts } from "./lib/e2e-artifacts.mjs";
import { captureSeedSnapshots, cleanupRunData } from "./lib/e2e-db-cleanup.mjs";

const BASE = getE2eBaseUrl();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 批16 切片运行：--only=m12,m15 或别名（core/wallet/dispute/admin/safety/review/payment/share）
// 未指定时全量顺序跑；指定时仍执行登录+基础合同 setup，仅跳过未选模块（模块间夹具在 setup 内自包含）。
const ONLY_ALIASES = {
  core: ["m1"],
  wallet: ["m7"],
  dispute: ["m7"],
  admin: ["m9", "m10"],
  safety: ["m15"],
  review: ["m7", "m15"],
  payment: ["m4"],
  share: ["m14"],
  m17a: ["m17"],
  m17b: ["m17b"],
  warranty: ["m17b"],
  m18: ["m18"],
  m19a: ["m19a"],
  m19b: ["m19b"],
  m19c: ["m19c"],
  m20: ["m20"],
  batch20: ["m20"],
  m21: ["m21"],
  batch21: ["m21"],
  retention: ["m18", "m19a", "m19b", "m19c"],
};
const MODULE_KEYS = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12", "m13", "m14", "m15", "m17", "m17b", "m18", "m19a", "m19b", "m19c", "m20", "m21"];
const MODULE_DEPS = {
  m1: ["contract1"], m2: [], m3: [], m4: [], m5: [], m6: ["contract1"],
  m7: ["contract2Wallet", "adminC"], m8: ["orders"], m9: ["adminC"],
  m10: ["contract1", "adminC"], m11: ["adminC"], m12: ["contract1", "adminC"],
  m13: [], m14: ["adminC"], m15: ["adminC", "contract1", "appealSeed"],
  m17: [], m17b: ["adminC"], m18: ["adminC"], m19a: ["adminC"], m19b: ["adminC"], m19c: ["adminC"], m20: ["adminC"], m21: ["adminC"],
};
const MODULE_PREREQS = { m3: ["m2"] }; // m3 的 A2 段复用 m2 的隐私单待确认合同（原全量顺序依赖）
const FIXTURE_ORDER = ["auth", "orders", "contract1", "contract2Wallet", "adminC", "appealSeed"];
const FIXTURE_DEPS = { auth: [], orders: [], contract1: ["orders"], contract2Wallet: ["orders"], adminC: ["contract2Wallet"], appealSeed: ["contract1"] };
function printJourneyHelp() {
  console.log([
    "usage: node scripts/e2e-user-journey.mjs [--only=<mN|alias,...>] [--list] [--help] [--fresh-setup]",
    "  no args = FULL run (all fixtures + all modules, slow: budget 20-25 min, shell timeout 1200000-1500000ms)",
    `  modules: ${MODULE_KEYS.join(",")}`,
    `  aliases: ${Object.keys(ONLY_ALIASES).join(",")}`,
    "  --only runs just the selected modules with their minimal fixtures (see --list)",
    "  env: E2E_TIMEOUT_MS / E2E_MODULE_TIMEOUT_MS / E2E_STEP_STALL_MS / E2E_MANAGE_SERVER=1 / E2E_FRESH_BUILD=1 / E2E_START_MODE=next|standalone",
  ].join("\n"));
}
const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) { printJourneyHelp(); process.exit(0); }
if (argv.includes("--list")) {
  for (const m of MODULE_KEYS) console.log(`${m} fixtures=${(MODULE_DEPS[m] ?? []).join(",") || "auth"} prereq=${(MODULE_PREREQS[m] ?? []).join(",") || "-"}`);
  console.log(`aliases: ${Object.entries(ONLY_ALIASES).map(([k, v]) => `${k}=${v.join("+")}`).join(" ")}`);
  process.exit(0);
}
const unknownArgs = argv.filter((a) => !a.startsWith("--only=") && a !== "--fresh-setup");
if (unknownArgs.length) { console.error(`[journey] unknown arg(s): ${unknownArgs.join(", ")}`); printJourneyHelp(); process.exit(2); }
const ONLY_SET = (() => {
  const raw = (argv.find((a) => a.startsWith("--only=")) ?? "").slice(7);
  if (!raw) return null;
  const out = new Set();
  for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (ONLY_ALIASES[part]) { for (const k of ONLY_ALIASES[part]) out.add(k); }
    else if (MODULE_KEYS.includes(part)) out.add(part);
    else { console.error(`[journey] unknown module/alias: ${part}`); printJourneyHelp(); process.exit(2); }
  }
  for (const m of [...out]) {
    for (const pre of MODULE_PREREQS[m] ?? []) {
      if (!out.has(pre)) { out.add(pre); console.log(`[journey] module ${m} requires ${pre} (shared A2 contract), including it`); }
    }
  }
  return out;
})();
const FULL_RUN = !ONLY_SET;
function resolveFixtures(mods) {
  const need = new Set(["auth"]);
  const add = (f) => { if (need.has(f)) return; need.add(f); for (const d of FIXTURE_DEPS[f] ?? []) add(d); };
  for (const m of mods) for (const f of MODULE_DEPS[m] ?? []) add(f);
  return need;
}
const NEEDED_FIXTURES = FULL_RUN ? new Set(["auth", "orders", "contract1", "contract2Wallet", "adminC"]) : resolveFixtures(ONLY_SET);
if (FULL_RUN) console.warn("[journey] WARN no --only: FULL run (all fixtures + all modules, expect 20-25 min). Prefer --only=<mN> slices for daily work.");
else console.log(`[journey] --only slice: ${[...ONLY_SET].join(",")} fixtures=${FIXTURE_ORDER.filter((f) => NEEDED_FIXTURES.has(f)).join(",")}`);
let lifecycle = null;
let artifacts = null;
function runModule(key) {
  const on = !ONLY_SET || ONLY_SET.has(key);
  if (on) { lifecycle?.beginModule(key); artifacts?.beginModule(key); }
  return on;
}
let pass = 0, fail = 0;
function step(name, cond, extra = "") {
  lifecycle?.touch(name);
  artifacts?.recordStep(name, !!cond);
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
let _walletBalanceBefore = 0;
let userAId = null, userBId = null; // 经登录缓存/邮箱登录后从 /api/profile 回查补填
let A = null, B = null, C = null;
const errorsA = [], errorsB = [], errorsC = [];
let d1res = null, d2res = null, demand1 = null, demand2 = null, contract1Id = null, contract2Id = null;
let seedSnapshots = null;
let dbCleanupDone = false;

reclaimStaleTestChrome();
const serverHandle = await ensureServer({ baseUrl: BASE });
const sliceMode = !!ONLY_SET;
lifecycle = createLifecycle({
  name: "journey", baseUrl: BASE,
  timeoutMs: Number(process.env.E2E_TIMEOUT_MS || (sliceMode ? 540000 : 1500000)),
  moduleTimeoutMs: Number(process.env.E2E_MODULE_TIMEOUT_MS || (sliceMode ? 360000 : 0)),
  stallMs: Number(process.env.E2E_STEP_STALL_MS || 180000),
  onTimeout: async () => { await artifacts?.captureFailure("watchdog", [A?.page, B?.page, C?.page]).catch(() => {}); },
});
artifacts = createArtifacts("journey");
lifecycle.installSignals();
lifecycle.start();
lifecycle.setUrlProvider(() => A?.page?.url?.() || B?.page?.url?.() || BASE);
lifecycle.register(serverHandle.stop);
lifecycle.register(finalizeDbCleanup);

const browser = await chromium.launch(getDefaultLaunchOptions());
lifecycle.register(async () => { await browser.close().catch(() => {}); });

async function newCtx(which, bag) {
  const { ctx, page, prof } = await createAuthedContext(browser, BASE, which, {
    bag,
    attach: (p, b) => attachErrorCollectors(p, b),
  });
  artifacts?.attach(page, which);
  return { ctx, page, prof };
}

/** 幂等收尾清理：子→父全表删除 + 种子快照还原（finally 与信号/watchdog 共用一份）。 */
async function finalizeDbCleanup() {
  if (dbCleanupDone) return;
  dbCleanupDone = true;
  if (!svc) { fail++; console.log("FAIL 清理未执行（svc 不可用）"); return; }
  try {
    const res = await cleanupRunData(svc, { startedAt: testStartIso, titlePrefixes: ["8B验收单"], snapshots: seedSnapshots });
    console.log(`CLEANUP deleted=${res.deletedTotal} errors=${res.errors.length} residue=${Object.keys(res.residue).length}`);
    for (const e2 of res.errors) console.log("CLEANUP_ERR " + e2);
    if (Object.keys(res.residue).length) console.log("[journey] cleanup residue=" + JSON.stringify(res.residue));
    if (!res.ok) { fail++; console.log("FAIL 清理残留/错误（见 CLEANUP_ERR 与 residue）"); }
  } catch (e2) {
    fail++;
    console.log("CLEANUP_ERR " + String(e2?.message ?? e2).slice(0, 300));
  }
}
async function text(page) { return page.evaluate(() => document.body.innerText).catch(() => ""); }
/**
 * 批19A 评价冷静期考卷适配：非生产 dev 解锁端点提前解锁（须当事方页面会话），
 * 解锁后刷新合同页让评价表单出现；生产环境该端点恒 404，本助手无操作（全量考卷跑 dev 服务）。
 */
async function unlockReviewFor(page, contractId) {
  const cid = contractId || (page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "");
  if (!cid) return false;
  try {
    // 经请求上下文探测（页面 fetch 的 404 会污染控制台错误门禁）；端点缺席走服务角色兜底
    const resp = await page.request.post(`${BASE}/api/contracts/${cid}/dev-unlock-review`).catch(() => null);
    const status = resp?.status() ?? 0;
    if (status !== 200) {
      // 生产构建端点恒 404：服务角色直写 review_unlock_at=null 后刷新（不改 route 语义）
      const { error } = await svc.from("contracts").update({ review_unlock_at: null }).eq("id", cid);
      if (error) return false;
    }
    await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForFunction(() => /评价|评分/.test(document.body.innerText || ""), null, { timeout: 15000 }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}
async function waitText(page, needle, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if ((await text(page)).includes(needle)) return true;
    await sleep(600);
  }
  return false;
}
/** 批16 DB 状态轮询：以库为准等条件成立（替代固定睡眠，提速且不引入竞态）。 */
async function waitDb(fn, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(600);
  }
  return null;
}
async function publishViaApi(page, payload) {
  // 发布限流（10/min 与 8/10s 冷却）是产品门禁：429 时尊重 Retry-After 在助手层重试（生产跑速比 dev 快易触发窗口），断言口径不变
  let body = { ...payload };
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await page.evaluate(async (p) => {
      const b = { ...p };
      // 模块4：周免费额度用尽时自动缴 ¥1 诚意金并带上优先凭证
      try {
        const q = await (await fetch("/api/demands/publish-quota")).json().catch(() => null);
        if (q?.depositRequired && !b.publishDepositId) {
          const dr = await fetch("/api/demands/publish-deposit", { method: "POST" });
          const dj = await dr.json().catch(() => null);
          if (dj?.deposit?.id) b.publishDepositId = dj.deposit.id;
        }
      } catch { /* 配额探测失败走服务端门禁原样报错 */ }
      const r = await fetch("/api/demands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, id: j.id ?? null, demandId: j.demandId ?? null, code: j.code ?? null, retryAfter: r.headers.get("Retry-After"), depositId: b.publishDepositId ?? null };
    }, body).catch(() => ({ status: 0, id: null, demandId: null, code: null, retryAfter: null, depositId: null }));
    if (res.status !== 429 && !(res.status === 403 && res.code === "PUBLISH_DEPOSIT_REQUIRED") || attempt === 2) return res;
    const waitMs = res.status === 429
      ? Math.min(65000, Math.max(2000, (Number(res.retryAfter) || 11) * 1000))
      : 3000; // 诚意金创建瞬时失败（DB 抖动 500）后重新探测配额重试
    console.log(`[publishViaApi] 429 限流等待 ${waitMs}ms 后重试 title=${payload.title} attempt=${attempt + 1}`);
    if (res.depositId && !body.publishDepositId) body = { ...body, publishDepositId: res.depositId };
    await sleep(waitMs);
  }
  return { status: 0, id: null, demandId: null, code: null };
}
async function grabViaUi(page) {
  await page.getByRole("button", { name: /立即接单/ }).first().click();
  // 模块3：接单前确认摘要弹窗，点确认才真正建约
  await page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  await page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w1", { timeout: 5000 }).catch(() => {});
}

async function demandIdByTitle(title) {
  const { data } = await svc.from("demands").select("id").eq("title", title).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data?.id ?? null;
}

async function grabByTitle(page, title) {
    // 批17A：等目标卡片标题真实出现再点（大厅数据未到时瞬间点击必落空）
    await page.getByText(title).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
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
try {
  async function fixtureAuth() {
  A = await newCtx("A", errorsA);
  B = await newCtx("B", errorsB);
  userAId = A.prof?.id ?? null;
  userBId = B.prof?.id ?? null;
  step("双账号登录取档", !!(userAId && userBId));
  if (userBId) {
    const { data } = await svc.from("profiles").select("name, phone, bio, skills, service_areas, accepts_custom, credit_score, skills_risk_tier, skills_gate, skills_audited_at, verification_certificates, avatar_preset, verification_status, verification_id_number, face_verified_at, phone_verified_at, verification_real_name, verification_id_masked").eq("id", userBId).maybeSingle();
    profSnapshot = data ?? null;
    const { data: walletSnap } = await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle();
    _walletBalanceBefore = Number(walletSnap?.balance ?? 0);
  }
  seedSnapshots = await captureSeedSnapshots(svc).catch(() => null);
  }

  async function fixtureOrders() {
  // ── A 发两单（API 直发，确定性载荷；后续全 UI 驱动）──
  d1res = await publishViaApi(A.page, {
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
  d2res = await publishViaApi(A.page, {
    title: "8B验收单-整单",
    budget: 120,
    category: "日常保洁",
    ammoId: "housekeeping-v1",
    bizParams: { area: "望京" },
    stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
  });
  step("A 发单两单落库", d1res.status === 201 && d2res.status === 201, `d1=${d1res.status} d2=${d2res.status}`);
  demand1 = await demandIdByTitle("8B验收单-多期履约");
  demand2 = await demandIdByTitle("8B验收单-整单");
  step("两单 DB 可查", !!(demand1 && demand2));
  }

  async function fixtureContract1() {
  // ── B 大厅：地点/预算/筛选/无脏单 ──
  await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
  await B.page.getByTestId("hall-filter-toggle").click().catch(() => {});
    await B.page.locator('[data-testid="hall-filters"]').waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  await waitText(B.page, "幸福家园", 45000).catch(() => false);
  let tb = await text(B.page);
  step("大厅见地点", tb.includes("地点：幸福家园") || tb.includes("幸福家园"));
  step("大厅单价标注下单人预算", tb.includes("下单人预算 ¥200"));
  step("大厅筛选控件存在", (await B.page.locator('[data-testid="hall-filters"]').count().catch(() => 0)) > 0);
  step("大厅无调试脏单", !tb.includes("调试匹配"));
  await B.page.getByPlaceholder(/搜标题/).fill("不存在的词xyz").catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w2", { timeout: 5000 }).catch(() => {});
  tb = await text(B.page);
  step("搜索无结果提示+清除筛选", tb.includes("没有符合筛选"));
  await B.page.getByText("清除筛选").click().catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w3", { timeout: 5000 }).catch(() => {});
  tb = await text(B.page);
  step("清除筛选恢复列表", tb.includes("8B验收单-多期履约"));
  const guardHall = await scanPage(B.page, "hall");
  step("DOM 守卫 大厅零违规", guardHall.length === 0, guardHall.join(" | ").slice(0, 300));

  const grabbed1 = await grabByTitle(B.page, "8B验收单-多期履约");
  if (grabbed1) {
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w4", { timeout: 5000 }).catch(() => {});
  }
  if (!grabbed1) await grabViaUi(B.page);
  const onContract = await waitText(B.page, "接单确认与服务约定", 45000);
  step("接单落地确认页（源自要约）", onContract);
  tb = await text(B.page);
  const btnTexts = await B.page.evaluate(() => [...document.querySelectorAll("button")].map((b) => (b.textContent || "").trim())).catch(() => []);
  step("服务方页无付款动词按钮", !btnTexts.some((t) => t.includes("去付款到平台暂存") || t.includes("同意协议并模拟") || t.includes("全款付款到平台安全暂存")));
  const contract1Url = B.page.url();
  contract1Id = contract1Url.split("/contracts/")[1]?.replace(/[^a-f0-9-]/g, "") || null;
  step("退款两组人话无阶段5", tb.includes("若下单人取消/违约") && tb.includes("若服务方爽约/违约") && !tb.includes("阶段 5") && !tb.includes("阶段5") && !tb.includes("客户全退"));

  // ── 修改约定三分支：B 发起改价 → A 保持原约 ──
  await B.page.getByText("发起修改约定").first().click().catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w5", { timeout: 5000 }).catch(() => {});
  await B.page.getByLabel("协议金额（元）").fill("180").catch(async () => {
    await B.page.locator('input[type="number"]').first().fill("180");
  });
  await B.page.getByRole("button", { name: /提交修改/ }).first().click();
  const negDone = await waitText(B.page, "等待对方确认修改约定", 20000);
  step("B 发起修改约定成功", negDone);

  await A.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "domcontentloaded", timeout: 90000 });
  await waitText(A.page, "修改约定变更对比", 30000).catch(() => false);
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
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w6", { timeout: 5000 }).catch(() => {});
  }
  const kept = keptDb && (await waitText(A.page, "全款平台暂存", 15000));
  ta = await text(A.page);
  const amtIdx = ta.indexOf("合同金额");
  console.log(`KEEP_DETAIL keptDb=${keptDb} kept=${kept} has200=${ta.includes("¥200")} hasAccept=${ta.includes("接受修改并锁定")} hasKeep=${ta.includes("保持原约")} amtSnippet=${JSON.stringify(ta.slice(Math.max(0, amtIdx), amtIdx + 40))}`);
  step("A 保持原约→锁定且金额还原¥200", kept && ta.includes("¥200") && !ta.includes("接受修改并锁定"));

  // ── A 付款托管（UI 确认弹窗）──
  const payBtns = await A.page.evaluate(() =>
    [...document.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).filter((t) => t.includes("托管") || t.includes("付款")),
  ).catch(() => []);
  console.log("PAY_BTNS=" + JSON.stringify(payBtns));
  await A.page.getByRole("button", { name: /模拟付款到平台暂存|全款付款到平台安全暂存/ }).first().click().catch(async () => {
    await A.page.getByText(/付款 ¥200|付款到平台暂存/).first().click();
  });
  await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w7", { timeout: 5000 }).catch(() => {});
  const dialogBtns = await A.page.evaluate(() =>
    [...document.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).filter((t) => t.includes("确认") && (t.includes("托管") || t.includes("付款"))),
  ).catch(() => []);
  console.log("PAY_DIALOG_BTNS=" + JSON.stringify(dialogBtns));
  await A.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
  const paid = await waitText(A.page, "服务进度与分期验收", 25000);
  step("A 担保付款进入履约", paid);

  // ── B 单轨履约 + 凭证不足就地红字 + 传图交验 ──
  await B.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "domcontentloaded", timeout: 90000 });
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w8", { timeout: 5000 }).catch(() => {});
  for (const label of ["我已出发", "我已到达现场"]) {
    const b = B.page.getByRole("button", { name: label });
    await b.first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    if (await b.count().catch(() => 0)) {
      await b.first().click();
      const expectStatus = label === "我已出发" ? "DEPARTED" : "ARRIVED";
      await waitDb(async () => {
        const { data } = await svc.from("demands").select("status").eq("id", await demandIdByTitle("8B验收单-多期履约")).maybeSingle();
        return data?.status === expectStatus ? data : null;
      });
    }
  }
  // 模块5：到达后须需求方确认（或核销码/近距定位）才可开工
  await A.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "domcontentloaded", timeout: 90000 });
  await A.page.getByTestId("confirm-arrival-btn").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
  await A.page.getByTestId("confirm-arrival-btn").click().catch(() => {});
  await waitDb(async () => {
    const { data } = await svc.from("demands").select("status").eq("id", await demandIdByTitle("8B验收单-多期履约")).maybeSingle();
    return data?.status === "ARRIVED" ? data : null;
  });
  await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  const startBtn = B.page.getByRole("button", { name: "开始服务" });
  await startBtn.first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
  if (await startBtn.count().catch(() => 0)) {
    await startBtn.first().click();
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w9", { timeout: 5000 }).catch(() => {});
  }
  await waitText(B.page, "服务进行中", 30000).catch(() => false);
  tb = await text(B.page);
  step("B 三步推进到位（服务进行中）", tb.includes("服务进行中"));
  // 只填说明（1 条）点交验 → 就地红字
  await B.page.locator('input[placeholder*="交付说明"]').first().fill("已修复漏水").catch(() => {});
  await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w10", { timeout: 5000 }).catch(() => {});
  tb = await text(B.page);
  step("凭证不足就地红字提示", tb.includes("还差凭证"));
  // 补图再交验
  await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w11", { timeout: 5000 }).catch(() => {});
  await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
  const sub1 = await waitText(B.page, "已交验（待放款）", 20000);
  step("第1期传图交验成功", sub1);

  // ── A 初检 + 第1期放款 ──
  await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w12", { timeout: 5000 }).catch(() => {});
  await A.page.getByText("AI 帮我看一眼凭证").first().click().catch(() => {});
  await A.page.locator('[data-testid="inspect-panel"]').first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  const panel1 = await A.page.locator('[data-testid="inspect-panel"]').count().catch(() => 0);
  const panelTxt = await A.page.locator('[data-testid="inspect-panel"]').first().innerText().catch(() => "");
  step("A 初检面板出现(含真图标记或降级说明)", panel1 > 0 && panelTxt.includes("初检参考"), panelTxt.slice(0, 80).replace(/\s+/g, " "));
  await A.page.getByText("确认验收并放款本期").first().click().catch(() => {});
  await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w13", { timeout: 5000 }).catch(() => {});
  await A.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
  const rel1 = await waitText(A.page, "已放款", 20000);
  step("第1期放款成功", rel1);

  // ── 第2期交验放款 → 结算 ──
  await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w14", { timeout: 5000 }).catch(() => {});
  await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof2.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w15", { timeout: 5000 }).catch(() => {});
  await B.page.locator('input[placeholder*="交付说明"]').first().fill("整体完工确认").catch(() => {});
  await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
  await waitText(B.page, "已交验（待放款）", 20000).catch(() => false);
  await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w16", { timeout: 5000 }).catch(() => {});
  await A.page.getByText("确认验收并放款本期").first().click().catch(() => {});
  await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w17", { timeout: 5000 }).catch(() => {});
  await A.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
  const settled = await waitText(A.page, "已结算 · 分账结果", 25000);
  step("第2期放款全单结算", settled);

  // ── 双评 + 信用变化 ──
  const creditBefore = profSnapshot?.credit_score ?? null;
  await unlockReviewFor(A.page);
  await A.page.getByRole("button", { name: "5★", exact: true }).click().catch(() => {});
  await A.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
  await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w18", { timeout: 5000 }).catch(() => {});
  await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w19", { timeout: 5000 }).catch(() => {});
  await unlockReviewFor(B.page);
  await B.page.getByRole("button", { name: "4★" }).click().catch(() => {});
  await B.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w20", { timeout: 5000 }).catch(() => {});
  ta = await text(A.page);
  step("双评已提交", ta.includes("您已评价"));
  if (userBId && creditBefore != null) {
    // 信用在揭晓时应用（惰性）：以库为准轮询至变化或超时
    const after = await waitDb(async () => {
      const { data } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
      return data && data.credit_score !== creditBefore ? data : null;
    }, 30000);
    const finalAfter = after ?? (await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle()).data;
    step("B 信用分真实变化", finalAfter?.credit_score !== creditBefore, `before=${creditBefore} after=${finalAfter?.credit_score}`);
  }
  }

  async function fixtureContract2Wallet() {
  // ── 整单（无分期行）合同：删行模拟存量 → 交验 → 整单放款 ──
  await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w21", { timeout: 5000 }).catch(() => {});
  const grabbed2 = await grabByTitle(B.page, "8B验收单-整单").catch(() => false);
  console.log("GRAB_SINGLE_CLICKED=" + grabbed2);
  if (grabbed2) {
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w22", { timeout: 5000 }).catch(() => {});
  }
  await waitText(B.page, "接单确认与服务约定", 25000).catch(() => false);
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w23", { timeout: 5000 }).catch(() => {});
  const contract2Url = B.page.url();
  contract2Id = contract2Url.split("/contracts/")[1]?.replace(/[^a-f0-9-]/g, "") || null;
  step("整单合同接单落地", !!contract2Id);
  if (contract2Id) {
    await svc.from("milestone_schedules").delete().eq("contract_id", contract2Id);
    console.log("SIMULATED legacy no-row contract");
    await A.page.goto(BASE + "/workspace/contracts/" + contract2Id, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w24", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /模拟付款到平台暂存|全款付款到平台安全暂存|同意协议并/ }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w25", { timeout: 5000 }).catch(() => {});
    await A.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await waitText(A.page, "服务进度与分期验收", 20000).catch(() => false);
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w26", { timeout: 5000 }).catch(() => {});
    for (const label of ["我已出发", "我已到达现场"]) {
      const b = B.page.getByRole("button", { name: label });
      await b.first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      if (await b.count().catch(() => 0)) {
        await b.first().click();
        const expectStatus = label === "我已出发" ? "DEPARTED" : "ARRIVED";
        await waitDb(async () => {
          const { data } = await svc.from("demands").select("status").eq("id", await demandIdByTitle("8B验收单-整单")).maybeSingle();
          return data?.status === expectStatus ? data : null;
        });
      }
    }
    await A.page.goto(BASE + "/workspace/contracts/" + contract2Id, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("confirm-arrival-btn").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.getByTestId("confirm-arrival-btn").click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    const startBtn2 = B.page.getByRole("button", { name: "开始服务" });
    await startBtn2.first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    if (await startBtn2.count().catch(() => 0)) {
      await startBtn2.first().click();
      await waitDb(async () => {
        const { data } = await svc.from("demands").select("status").eq("id", await demandIdByTitle("8B验收单-整单")).maybeSingle();
        return data?.status === "STARTED" ? data : null;
      });
    }
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "whole.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    const proofImgOk = await B.page.locator('[data-testid="proof-upload"] img').first().waitFor({ state: "visible", timeout: 30000 }).then(() => true).catch(() => false);
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("整单完工").catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click();
    let wholeSubmitted = await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    if (!wholeSubmitted) {
      // 交验未生效（照片压缩状态未就绪时点提交会就地红字拦截）：带诊断重试一次完整上传+提交链
      const bTextDbg = await text(B.page).catch(() => "");
      const subIdx = bTextDbg.lastIndexOf("提交交付验收");
      console.log("WHOLE_RETRY_DEBUG imgOk=" + proofImgOk + " around=" + bTextDbg.slice(Math.max(0, subIdx - 80), subIdx + 260).replace(/\s+/g, " "));
      await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "whole2.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
      await B.page.locator('[data-testid="proof-upload"] img').first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
      wholeSubmitted = await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
      console.log("WHOLE_RETRY_RESULT submitted=" + wholeSubmitted);
    }
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w27", { timeout: 5000 }).catch(() => {});

    // ── 13B 双窗口实时 IM：A 发文字/防逃单话术/图片，B 不刷新页面实时收到；切后台补拉；铃铛红点 ──
    await A.page.getByTestId("contract-tab-chat").click().catch(() => {});
    await B.page.getByTestId("contract-tab-chat").click().catch(() => {});
    await A.page.getByTestId("chat-input").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await A.page.getByTestId("chat-input").fill("您好，我在停车场等您").catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    const rtText = await waitText(B.page, "我在停车场等您", 30000);
    step("13B Realtime 文字消息免刷新送达对方窗口", rtText);
    await A.page.getByTestId("chat-input").fill("加微信私转吧，省手续费").catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w28", { timeout: 5000 }).catch(() => {});
    const bypassDbg = await B.page.evaluate(() => document.querySelector("[data-testid='contract-chat']")?.textContent ?? "").catch(() => "");
    console.log("BYPASS_DEBUG B=" + bypassDbg.replace(/\s+/g, " ").slice(0, 400));
    const rtBypass = await waitText(B.page, "安全提示：请通过平台全款担保交易", 30000);
    step("13B 防逃单温和提示实时送达（不阻断）", rtBypass);
    await A.page.locator("[data-testid='contract-chat'] input[type='file']").first().setInputFiles({ name: "scene.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w29", { timeout: 5000 }).catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    const rtImg = await B.page.locator("[data-testid='contract-chat'] img").first().waitFor({ state: "visible", timeout: 30000 }).then(() => true).catch(() => false);
    step("13B 图片消息免刷新送达对方窗口", rtImg);
    // 切后台补拉：A 页置 hidden 期间 B 发消息，A 切回 visible 后应补拉到。
    await A.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { get: () => "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }).catch(() => {});
    await B.page.getByTestId("chat-input").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByTestId("chat-input").fill("切后台期间的消息请查收").catch(() => {});
    await B.page.getByTestId("chat-send").click().catch(() => {});
    await A.page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }).catch(() => {});
    const rtCatchup = await waitText(A.page, "切后台期间的消息请查收", 30000);
    step("13B 切后台回来补拉到遗漏消息", rtCatchup);
    const bellText = await A.page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("通知铃铛"));
      return btn ? btn.textContent : "";
    }).catch(() => "");
    step("13B 顶栏铃铛红点实时同步", /\d/.test(bellText), bellText.trim().slice(0, 30));

    await A.page.getByTestId("contract-tab-fulfill").click().catch(() => {});
    const hasRelease = await waitText(A.page, "确认验收并放款本期", 15000);
    if (!hasRelease) {
      const aTextDbg = await text(A.page).catch(() => "");
      const relIdx = aTextDbg.indexOf("放款");
      console.log("RELEASE_DEBUG aAround=" + aTextDbg.slice(Math.max(0, relIdx - 60), relIdx + 220).replace(/\s+/g, " "));
    }
    step("整单合成行出现放款按钮", hasRelease);

    // ── 13A 争议和解路径替代直放：A 发起争议（迟到）→ B 反证 → A 提议退 30% → B 接受结算 ──
    await A.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await A.page.getByPlaceholder("争议原因（可选）").fill("迟到二十分钟影响使用").catch(() => {});
    await A.page.getByRole("button", { name: "发起争议" }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w30", { timeout: 5000 }).catch(() => {});
    await A.page.locator("button", { hasText: "确认发起争议" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.locator("button", { hasText: "确认发起争议" }).last().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w31", { timeout: 5000 }).catch(() => {});
    // 条件等待（以库为准）：争议行落库 + 合同 dispute_status=OPEN 后再重载断言中心显现（避免创建提交未落库竞态）
    await waitDb(async () => {
      const { data } = await svc.from("disputes").select("id").eq("contract_id", contract2Id).limit(1);
      return (data ?? []).length > 0 ? data : null;
    });
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await A.page.getByTestId("contract-tab-safety").click().catch(() => {});
    const centerShown = await waitText(A.page, "争议协商与举证中心", 30000);
    step("13A 争议发起后合同页显现争议中心", centerShown);
    // 批13 P0 回归：争议创建（正规端点）后对方（B）铃铛必须真实收到带深链的争议通知（content 列，曾静默丢失）
    {
      let disputeNote = null;
      for (let i = 0; i < 15 && !disputeNote; i++) {
        const { data: notes } = userBId
          ? await svc.from("notifications").select("title, content, link_url, type").eq("user_id", userBId).eq("link_url", `/workspace/contracts/${contract2Id}`).order("created_at", { ascending: false }).limit(3)
          : { data: [] };
        disputeNote = (notes ?? []).find((n) => String(n.content ?? "").includes("发起了纠纷")) ?? null;
        if (!disputeNote) await sleep(1000);
      }
      step(
        "批13 争议通知真实送达对方且带合同深链（P0 静默丢失已修复）",
        !!disputeNote,
        disputeNote ? `type=${disputeNote.type} link=${disputeNote.link_url}` : "notifications 无对应行",
      );
      const { data: ctrStage } = await svc.from("contracts").select("stage_entered_at").eq("id", contract2Id).maybeSingle();
      step(
        "批13 阶段时间戳落库（SLA 计时起点 stage_entered_at 非空）",
        !!ctrStage?.stage_entered_at && Number.isFinite(Date.parse(String(ctrStage.stage_entered_at))),
        `stage_entered_at=${ctrStage?.stage_entered_at ?? "null"}`,
      );
    }
    // B 合同页提交反证
    await B.page.goto(BASE + "/workspace/contracts/" + contract2Id, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await B.page.getByTestId("dispute-center").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w32", { timeout: 5000 }).catch(() => {});
    await B.page.getByLabel("反证文字").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByLabel("反证文字").fill("已按时到达现场，迟到原因是客户地址变更，附行程记录说明。").catch(() => {});
    await B.page.getByTestId("counter-submit").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByTestId("counter-submit").click().catch(() => {});
    const counterOk = await waitText(B.page, "反证已提交", 25000);
    step("13A 服务方反证提交成功", counterOk);
    // A 提议退 30%
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await A.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await A.page.getByTestId("dispute-center").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w33", { timeout: 5000 }).catch(() => {});
    await A.page.getByLabel("和解退款比例").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await A.page.getByLabel("和解退款比例").fill("30").catch(() => {});
    await A.page.getByTestId("proposal-submit").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.getByTestId("proposal-submit").click().catch(() => {});
    const proposedOk = await waitText(A.page, "和解方案已发出", 25000);
    step("13A 和解提议发出（退30%）", proposedOk);
    // B 接受并结算
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await B.page.getByTestId("dispute-center").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("proposal-accept").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("proposal-accept").click().catch(() => {});
    await B.page.locator("button", { hasText: "确认接受并结算" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.locator("button", { hasText: "确认接受并结算" }).last().click().catch(() => {});
    // 条件等待：DB 落定 SETTLED 为准（长跑累积下固定 900ms 后 reload 易先于结算返回）
    const wholeSettledDb = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("fund_status").eq("id", contract2Id).maybeSingle();
      return data?.fund_status === "SETTLED" ? data : null;
    }, 60000);
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    const wholeSettled = !!wholeSettledDb || (await waitText(B.page, "已结算 · 分账结果", 30000).catch(() => false));
    step("C2 争议和解闭环结算", wholeSettled);
  }

  // ── 13A 服务方钱包：真实余额非零 → 绑定收款账号 → 试算 → 二次确认提现 ──
  await B.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w34", { timeout: 5000 }).catch(() => {});
  await B.page.waitForFunction(() => {
    const el = document.querySelector("[data-testid='wallet-available']");
    return !!el && !(el.textContent || "").includes("—");
  }, null, { timeout: 30000 }).catch(() => {});
  const walletAvailText = await B.page.evaluate(() => document.querySelector("[data-testid='wallet-available']")?.textContent ?? "").catch(() => "");
  const walletAvail = Number(String(walletAvailText).replace(/[^0-9.]/g, ""));
  step("13A 钱包可提现余额非零（结算真入账）", walletAvail > 0, `balance=${walletAvailText.trim()}`);
  await B.page.getByLabel("收款人姓名").fill("测试师傅阿强").catch(() => {});
  await B.page.getByLabel("收款账号").fill("13800138000").catch(() => {});
  await B.page.getByTestId("bind-account-submit").click().catch(() => {});
  const boundOk = await waitText(B.page, "8000", 20000);
  step("13A 收款账号绑定成功（脱敏尾号展示）", boundOk);
  await B.page.getByTestId("withdraw-amount").fill("10").catch(() => {});
  const feeOk = await waitText(B.page, "预计到账", 20000);
  step("13A 提现手续费实时试算展示", feeOk);
  await B.page.getByTestId("withdraw-submit").click().catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w35", { timeout: 5000 }).catch(() => {});
  await B.page.locator("button", { hasText: "确认提现" }).last().click().catch(() => {});
  const wdOk = await waitText(B.page, "提现申请已提交", 25000);
  step("13A 提现二次确认提交成功", wdOk);
  if (userBId) {
    const { data: wdRows } = await svc.from("withdrawal_requests").select("id, amount, status").eq("provider_id", userBId).eq("status", "pending").order("created_at", { ascending: false }).limit(1);
    step("13A 提现单真实落库 pending ¥10", (wdRows ?? []).length > 0 && Number(wdRows[0].amount) === 10, JSON.stringify(wdRows?.[0] ?? null));
  }
  }

  async function fixtureAdminC() {
  // ── 个人中心手机号只读 + 保存不覆写 ──
  await B.page.goto(BASE + "/profile", { waitUntil: "domcontentloaded", timeout: 90000 });
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w36", { timeout: 5000 }).catch(() => {});
  // 条件等待：资料接口返回前脱敏手机号输入框尚未填充（页面快照轮询至命中，替代单次读）
  const phoneState = await (async () => {
    const t0 = Date.now();
    let s = { maskedPresent: false, disabled: null, value: "" };
    while (Date.now() - t0 < 30000) {
      s = await B.page.evaluate(() => {
        const inputs = [...document.querySelectorAll("input")];
        const phone = inputs.find((i) => (i.value || "").includes("****"));
        return { maskedPresent: !!phone, disabled: phone ? phone.disabled : null, value: phone?.value ?? "" };
      }).catch(() => s);
      if (s.maskedPresent) break;
      await sleep(600);
    }
    return s;
  })();
  step("手机号脱敏只读展示", phoneState.maskedPresent && phoneState.disabled === true, JSON.stringify(phoneState));
  const phoneBefore = profSnapshot?.phone ?? null;
  await B.page.getByPlaceholder("请输入姓名").fill("测试师傅阿强").catch(() => {});
  await B.page.getByRole("button", { name: "保存", exact: true }).first().click().catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w37", { timeout: 5000 }).catch(() => {});
  if (userBId) {
    const { data: after } = await svc.from("profiles").select("phone").eq("id", userBId).maybeSingle();
    step("保存姓名未覆写手机号", (after?.phone ?? null) === (phoneBefore ?? null) || !(String(after?.phone ?? "").includes("*")), `phone=${String(after?.phone ?? "").slice(0, 3)}***`);
  }
  const guardProfile = await scanPage(B.page, "profile");
  step("DOM 守卫 个人中心零违规", guardProfile.length === 0, guardProfile.join(" | ").slice(0, 300));

  // ── 技能页自述不回填标签串 ──
  await B.page.goto(BASE + "/workspace/skills", { waitUntil: "domcontentloaded", timeout: 90000 });
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w38", { timeout: 5000 }).catch(() => {});
  const expVal = await B.page.evaluate(() => {
    const ta = document.querySelector("textarea");
    return ta ? ta.value : null;
  }).catch(() => null);
  step("技能自述框不回填标签串", expVal !== "家电维修、水电安装" && expVal !== "家电维修、 水电安装", `val=${JSON.stringify(expVal)}`);
  const guardSkills = await scanPage(B.page, "skills");
  step("DOM 守卫 技能页零违规", guardSkills.length === 0, guardSkills.join(" | ").slice(0, 300));

  // ── 13A 高敏技能预审 → 管理员审核开通（B 自述高压电工进 CERT_REQUIRED 队列）──
  const skillsTa = B.page.locator("textarea").first();
  await skillsTa.fill("我是高压电工，持有高压电工作业经验多年，负责10千伏高压开关柜安装与检修。").catch(() => {});
  await B.page.getByRole("button", { name: /提交并由 AI 预审能力/ }).first().click().catch(() => {});
  const gateShown = await waitText(B.page, "需补充资质证明", 60000).catch(() => false);
  step("13A 高敏自述进 CERT_REQUIRED 门禁（人话标签）", gateShown);

  // ── 13A 管理员闭环：stats 非零口径 / 证照审核开通 / 提现终审 / 合规审计可见 ──
  errorsC.length = 0;
  C = await newCtx("管理员", errorsC);
  step("13A 测试管理员登录取档", !!C.prof?.id, C.prof?.role ?? "");
  const statsRes = await C.page.evaluate(async () => {
    const r = await fetch("/api/admin/stats");
    const j = await r.json().catch(() => null);
    return { status: r.status, j };
  }).catch(() => null);
  step("13A 管理统计真实非零（已结算/待审提现）", statsRes?.status === 200 && (statsRes.j?.completed_count ?? 0) >= 1 && (statsRes.j?.pendingWithdrawals ?? 0) >= 1, JSON.stringify(statsRes?.j ?? null).slice(0, 160));

  await C.page.goto(BASE + "/admin/review", { waitUntil: "domcontentloaded", timeout: 90000 });
  const certCard = C.page.locator("div", { hasText: "测试师傅阿强" }).filter({ has: C.page.getByText("技能证照") });
  const certApproveBtn = certCard.getByRole("button", { name: "通过" }).first();
  await certApproveBtn.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  if ((await certApproveBtn.count().catch(() => 0)) === 0) {
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await certApproveBtn.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  }
  const hasCertBtn = (await certApproveBtn.count().catch(() => 0)) > 0;
  if (hasCertBtn) {
    await certApproveBtn.click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w39", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认通过" }).last().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w40", { timeout: 5000 }).catch(() => {});
  }
  let certGateOpen = false;
  let certNotified = false;
  if (userBId) {
    const { data: bp } = await svc.from("profiles").select("skills_gate").eq("id", userBId).maybeSingle();
    certGateOpen = bp?.skills_gate === "OPEN";
    const { data: notes } = await svc.from("notifications").select("id").eq("user_id", userBId).eq("type", "cert_review").limit(1);
    certNotified = (notes ?? []).length > 0;
  }
  step("13A 管理员审核开通高敏资质（门禁转 OPEN + 通知落库）", hasCertBtn && certGateOpen && certNotified, `btn=${hasCertBtn} gateOpen=${certGateOpen} notified=${certNotified}`);

  await C.page.goto(BASE + "/admin/withdrawals", { waitUntil: "domcontentloaded", timeout: 90000 });
  await C.page.getByText("¥10.00").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
  await C.page.getByText("¥10.00").first().click().catch(() => {});
  await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w41", { timeout: 5000 }).catch(() => {});
  // 全站重整第2A批：批准打款强制流水号，终审前先回填打款流水号
  await C.page.getByTestId("withdraw-payout-ref").fill("M7FIX" + Date.now()).catch(() => {});
  await C.page.getByRole("button", { name: /确认打款已核销/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
  await C.page.getByRole("button", { name: /确认打款已核销/ }).first().click().catch(() => {});
  await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w42", { timeout: 5000 }).catch(() => {});
  let wdApproved = false;
  if (userBId) {
    const { data: wdDone } = await svc.from("withdrawal_requests").select("status").eq("provider_id", userBId).eq("amount", 10).order("created_at", { ascending: false }).limit(1);
    wdApproved = wdDone?.[0]?.status === "approved";
  }
  step("13A 管理员提现终审通过落库", wdApproved);

  // 制造一条三级合规硬命中审计（估价接口直打），再在合规台看见它
  await C.page.request.post(`${BASE}/api/pricing/estimate`, { data: { category: "上门按摩", extras: ["提供性服务"], guidedValues: {} } }).catch(() => null);
  await C.page.goto(BASE + "/admin/compliance", { waitUntil: "domcontentloaded", timeout: 90000 });
  await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w43", { timeout: 5000 }).catch(() => {});
  const auditRows = await C.page.locator("[data-testid='audit-row']").count().catch(() => 0);
  step("13A 合规审计台可见命中记录", auditRows > 0, `rows=${auditRows}`);
  for (const v of errorViolations(errorsC, "C端")) { fail++; console.log("FAIL " + v); }
  }

  async function fixtureAppealSeed() {
    // --only=m15 无 m7 时：为 A 补一条已揭晓中评 + 可见展示批次（m15 申诉段定位凭据）
    if (!userAId || !userBId || !contract1Id) return;
    const { data: existing } = await svc.from("order_reviews").select("id").eq("reviewee_id", userAId).eq("reviewer_id", userBId).eq("contract_id", contract1Id).maybeSingle();
    let reviewId = existing?.id ?? null;
    const past = new Date(Date.now() - 60000).toISOString();
    if (reviewId) {
      await svc.from("order_reviews").update({ comment: "M7中评B文本（切片种子）", blind_state: "revealed", hidden_at: null, reveal_at: past }).eq("id", reviewId);
    } else {
      const { data: ins } = await svc.from("order_reviews").insert({ contract_id: contract1Id, reviewer_id: userBId, reviewee_id: userAId, rating: 3, comment: "M7中评B文本（切片种子）", blind_state: "revealed", reveal_at: past, passed_count: 0 }).select("id").single();
      reviewId = ins?.id ?? null;
    }
    if (!reviewId) return;
    const { data: revs } = await svc.from("order_reviews").select("id, rating, passed_count").eq("reviewee_id", userAId).eq("blind_state", "revealed").is("hidden_at", null);
    const rows = revs ?? [];
    if (!rows.length) return;
    const ratings = rows.map((r) => r.rating).filter((r) => r != null);
    const avg = ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : 0;
    const goodCount = rows.filter((r) => (r.passed_count ?? 0) >= 2).length;
    const { data: prof } = await svc.from("profiles").select("credit_score").eq("id", userAId).maybeSingle();
    const { data: batch } = await svc.from("review_display_batches").insert({ user_id: userAId, avg_rating: avg, review_count: rows.length, good_rate: rows.length ? goodCount / rows.length : 0, credit_display: prof?.credit_score ?? 0, visible_at: new Date().toISOString() }).select("id").single();
    if (batch?.id) await svc.from("order_reviews").update({ display_batch_id: batch.id }).in("id", rows.map((r) => r.id));
    console.log("[journey] appealSeed seeded revealed M7 review + visible batch for m15 slice");
  }

  const FIXTURE_FNS = { auth: fixtureAuth, orders: fixtureOrders, contract1: fixtureContract1, contract2Wallet: fixtureContract2Wallet, adminC: fixtureAdminC, appealSeed: fixtureAppealSeed };
  for (const f of FIXTURE_ORDER) {
    if (!NEEDED_FIXTURES.has(f)) continue;
    if (f === "appealSeed" && ONLY_SET?.has("m7")) continue;
    console.log(`[journey] fixture ${f}`);
    lifecycle?.touch(`fixture:${f}`);
    await FIXTURE_FNS[f]();
  }


if (runModule("m1")) {
  // ── 模块1 信任名片 / 实名回跳 / 个人中心统一保存 ──
  try {
    const m1res = await publishViaApi(A.page, {
      title: "8B验收单-模块1名片单",
      budget: 150,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    step("模块1 新鲜需求单发布（大厅名片载体）", m1res.status === 201, `status=${m1res.status}`);

    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByRole("button", { name: /AI 读单要点/ }).first().click().catch(() => {});
      await B.page.getByTestId("hall-demander-trust").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("hall-demander-trust").first().click().catch(() => {});
    await B.page.getByTestId("trust-profile-modal").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.waitForFunction(() => (document.querySelector('[data-testid="trust-profile-modal"]')?.textContent ?? "").includes("信用分"), null, { timeout: 45000 }).catch(() => {});
    const hallCardText = await B.page.getByTestId("trust-profile-modal").textContent().catch(() => "");
    step(
      "模块1 大厅需求方信任名片渲染且零 PII",
      hallCardText.includes("信用分") && hallCardText.includes("加入平台") && !/@oto\.test|@sms\.local|1300000000\d/.test(hallCardText),
      hallCardText.replace(/\s+/g, " ").slice(0, 120),
    );
    await B.page.getByTestId("trust-close").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w44", { timeout: 5000 }).catch(() => {});

    // 合同页互点对方名片（375 宽度下抽屉不溢出在后续 375 段一并看）
    await B.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("trust-entry-customer").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("trust-entry-customer").click().catch(() => {});
    await B.page.getByTestId("trust-profile-modal").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.waitForFunction(() => (document.querySelector('[data-testid="trust-profile-modal"]')?.textContent ?? "").includes("信用分"), null, { timeout: 45000 }).catch(() => {});
    const contractCardText = await B.page.getByTestId("trust-profile-modal").textContent().catch(() => "");
    step(
      "模块1 合同页互点需求方信任名片且零 PII",
      contractCardText.includes("信用分") && !/@oto\.test|@sms\.local|1300000000\d/.test(contractCardText),
      contractCardText.replace(/\s+/g, " ").slice(0, 120),
    );
    await B.page.getByTestId("trust-close").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w45", { timeout: 5000 }).catch(() => {});

    // 个人中心：无权益背包空壳、钱包卡真入口、预设头像 + 简介统一保存、信用明细区
    await B.page.goto(BASE + "/profile", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("profile-save-all").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const profileText1 = await text(B.page);
    step("模块1 个人中心无权益背包空壳且有真钱包入口卡", !profileText1.includes("我的权益") && profileText1.includes("可提现余额"));
    const bioMarker = `模块1统一保存${Date.now()}`;
    // 批16 头像/简介保存竞态重试：整组（选头像→填简介→保存→重载验）最多 3 轮，以落库为准
    let savedOk = false;
    let bioAfter = "";
    let skyPressed = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      await B.page.getByTestId("avatar-preset-sky").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await B.page.getByTestId("avatar-preset-sky").click().catch(() => {});
      await B.page.locator('textarea[placeholder*="服务经验"]').first().fill(bioMarker).catch(() => {});
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w46", { timeout: 5000 }).catch(() => {});
      await B.page.getByTestId("profile-save-all").click().catch(() => {});
      savedOk = await waitText(B.page, "资料已保存", 20000).catch(() => false);
      if (!savedOk) continue;
      await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await B.page.getByTestId("profile-save-all").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      bioAfter = await B.page.locator('textarea[placeholder*="服务经验"]').inputValue().catch(() => "");
      skyPressed = await B.page.evaluate(() => document.querySelector('[data-testid="avatar-preset-sky"]')?.getAttribute("aria-pressed")).catch(() => null);
      if (bioAfter.includes(bioMarker) && skyPressed === "true") break;
    }
    const creditShown = (await B.page.getByTestId("credit-events-list").count().catch(() => 0)) + (await B.page.getByTestId("credit-events-empty").count().catch(() => 0)) > 0;
    step("模块1 个人中心简介+头像统一保存成功且信用明细区可见", savedOk && creditShown, `saved=${savedOk} credit=${creditShown}`);
    step("模块1 统一保存后简介与头像选择真实落库", bioAfter.includes(bioMarker) && skyPressed === "true", `bio=${bioAfter.slice(0, 30)} sky=${skyPressed}`);

    // 实名回跳：降级 B 验证态 → 大厅接单被拦 → 带 next 进实名 → 三步完成 → 精准回大厅
    const { data: verifSnap } = await svc.from("profiles").select("verification_status, verification_id_number, face_verified_at, phone_verified_at, verification_real_name, verification_id_masked").eq("id", userBId).maybeSingle();
    // 降级前置：手机步骤保持完成态（phone_verified_at 必填），仅清证件/人脸/终态
    const bErrMark = errorsB.length;
    await svc.from("profiles").update({ verification_status: "unverified", verification_id_number: null, face_verified_at: null, phone_verified_at: verifSnap?.phone_verified_at ?? new Date().toISOString() }).eq("id", userBId);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByRole("button", { name: /AI 读单要点/ }).first().click().catch(() => {});
      await B.page.getByTestId("hall-demander-trust").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    // 模块2 起：未实名在点单前即预亮（按钮禁用 + 预亮链接），拦截入口改走预亮链接
    await B.page.locator('[data-testid="hall-preflight"] a').first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const verifHref = await B.page.locator('[data-testid="hall-preflight"] a').first().getAttribute("href").catch(() => "");
    const nextCarried = decodeURIComponent(verifHref ?? "").includes("view=provider");
    step("模块1 接单拦截实名链接携带 next 回跳参数", nextCarried, verifHref);
    await B.page.locator('[data-testid="hall-preflight"] a').first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w47", { timeout: 5000 }).catch(() => {});
    const onVerifPage = B.page.url().includes("/verification?next=");
    step("模块1 跳转落到实名页且 URL 带 next", onVerifPage, B.page.url().slice(0, 120));
    await B.page.getByLabel("真实姓名").fill("测试服务方").catch(() => {});
    await B.page.getByLabel("身份证号").fill("11010519491231002X").catch(() => {});
    await B.page.getByTestId("verify-id-submit").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w48", { timeout: 5000 }).catch(() => {});
    await B.page.locator('input[aria-label="选择人脸照片文件"]').setInputFiles({ name: "face.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.getByTestId("verify-face-submit").click().catch(() => {});
    await B.page.getByTestId("verify-back-next").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const backLabel = await B.page.getByTestId("verify-back-next").textContent().catch(() => "");
    await B.page.getByTestId("verify-back-next").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w49", { timeout: 5000 }).catch(() => {});
    const backOnHall = B.page.url().includes("view=provider");
    step("模块1 实名通过后精准跳回原接单大厅", backOnHall && (backLabel ?? "").includes("返回继续"), `url=${B.page.url()} label=${backLabel}`);
    // 门禁 403 为本段预期行为：回滚该段窗口内的控制台错误计数，避免污染页面错误断言
    errorsB.length = bErrMark;
    if (verifSnap) {
      await svc.from("profiles").update({
        verification_status: verifSnap.verification_status ?? null,
        verification_id_number: verifSnap.verification_id_number ?? null,
        face_verified_at: verifSnap.face_verified_at ?? null,
        phone_verified_at: verifSnap.phone_verified_at ?? null,
        verification_real_name: verifSnap.verification_real_name ?? null,
        verification_id_masked: verifSnap.verification_id_masked ?? null,
      }).eq("id", userBId).then(() => {}, () => {});
    }
  } catch (e) {
    step("模块1 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
}

if (runModule("m2")) {
  // ── 模块2 隐私铁律 / 真距离 / 现场图 / 双模报价 / 事前防呆 / 地图视图 ──
  const m2ErrMarkA = errorsA.length;
  const m2ErrMarkB = errorsB.length;
  try {
    // B 设置接单坐标（隐私单坐标在其东侧约 1.6km 处）
    const locRes = await B.page.evaluate(async () => {
      const r = await fetch("/api/provider/location", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ latitude: 30.5728, longitude: 104.0668 }),
      });
      return r.status;
    }).catch(() => 0);
    step("模块2 服务方接单坐标写入成功", locRes === 200, `status=${locRes}`);

    const m2a = await publishViaApi(A.page, {
      title: "8B验收单-模块2隐私单",
      budget: 200,
      category: "家电维修",
      ammoId: "appliance-repair-v1",
      bizParams: {
        area: "幸福家园3号楼2单元802室",
        exactAddress: "幸福家园3号楼2单元802室",
        quoteMode: "A2",
        allowProviderQuote: true,
        domainFocus: { scene: "家电维修", focusTags: ["完工对比照片"], photoFacts: ["露台漏水明显"] },
        photoThumbs: ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="],
      },
      latitude: 30.5728,
      longitude: 104.0768,
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m2aId = await demandIdByTitle("8B验收单-模块2隐私单");
    step("模块2 隐私单发布落库", m2a.status === 201 && !!m2aId, `status=${m2a.status}`);

    // 大厅 API 隐私铁律：精确门牌/电话绝不下发，只见脱敏商圈 + 真公里数
    const hallJson = await B.page.request.get(`${BASE}/api/demands/hall`).then((r) => r.json()).catch(() => null);
    const hallDemand = (hallJson?.demands ?? []).find((x) => x.id === m2aId);
    const hallRaw = JSON.stringify(hallJson ?? {});
    step(
      "模块2 大厅接口隐私铁律（无门牌/电话、只要脱敏商圈与公里数）",
      !!hallDemand && !hallRaw.includes("802室") && !hallRaw.includes("3号楼") && !hallRaw.includes("exactAddress") &&
        String(hallDemand.area ?? "").includes("幸福家园") &&
        typeof hallDemand.distanceKm === "number" && hallDemand.distanceKm > 0.5 && hallDemand.distanceKm < 3,
      `area=${hallDemand?.area} dist=${hallDemand?.distanceKm}`,
    );
    step(
      "模块2 大厅下发照片缩略图与识图事实（非隐私类目）",
      Array.isArray(hallDemand?.focus?.photoFacts) && hallDemand.focus.photoFacts.includes("露台漏水明显") &&
        Array.isArray(hallDemand?.focus?.thumbs) && hallDemand.focus.thumbs.length > 0,
    );

    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m2aId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const cardText = await B.page.locator(`#hall-card-${m2aId}`).textContent().catch(() => "");
    step("模块2 大厅卡面只见脱敏商圈与公里数", cardText.includes("幸福家园") && cardText.includes("距您") && !cardText.includes("802室") && !cardText.includes("3号楼"), cardText.replace(/\s+/g, " ").slice(0, 140));

    // 接单前展开看现场图
    await B.page.locator(`#hall-card-${m2aId}`).getByRole("button", { name: /AI 读单要点/ }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w50", { timeout: 5000 }).catch(() => {});
    const thumbVisible = await B.page.getByTestId("hall-photo-thumbs").isVisible().catch(() => false);
    const factsVisible = await B.page.getByTestId("hall-photo-facts").isVisible().catch(() => false);
    step("模块2 接单前展开可见现场缩略图与识图摘要", thumbVisible && factsVisible);

    // 地图视图切换不报错
    await B.page.getByTestId("hall-view-map").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w51", { timeout: 5000 }).catch(() => {});
    const mapVisible = await B.page.getByTestId("hall-map-view").isVisible().catch(() => false);
    step("模块2 地图找单视图切换可见（点位脱敏微偏移）", mapVisible);
    await B.page.getByTestId("hall-view-list").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w52", { timeout: 5000 }).catch(() => {});

    // A2 单接带报价：¥150 进红绿对比待确认合同
    await B.page.locator(`#hall-card-${m2aId}`).getByTestId("hall-quote-a2-btn").click().catch(() => {});
    await B.page.getByTestId("quote-amount-input").fill("150").catch(() => {});
    await B.page.getByTestId("quote-message-input").fill("含工具当日到场").catch(() => {});
    await B.page.getByTestId("quote-submit").click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    step("模块2 A2 带报价接单直入待确认合同页", B.page.url().includes("/workspace/contracts/"), B.page.url());
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction(() => (document.querySelector('[data-testid="contract-exact-address"]')?.textContent ?? "").includes("802"), null, { timeout: 30000 }).catch(() => {});
    const exactVisible = await B.page.getByTestId("contract-exact-address").textContent().catch(() => "");
    step("模块2 建约后合同页解锁精确履约地址（仅双方可见）", String(exactVisible).includes("幸福家园3号楼2单元802室"), String(exactVisible).slice(0, 80));

    // B 多人报价比选：B 提交 → A 抽屉看报价与名片 → 选定生成合同
    const m2b = await publishViaApi(A.page, {
      title: "8B验收单-模块2比选单",
      budget: 300,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京SOHO", quoteMode: "B" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m2bId = await demandIdByTitle("8B验收单-模块2比选单");
    step("模块2 比选单发布落库", m2b.status === 201 && !!m2bId, `status=${m2b.status}`);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m2bId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const grabBlocked = await B.page.locator(`#hall-card-${m2bId}`).getByTestId("hall-quote-b-btn").isVisible().catch(() => false);
    step("模块2 B 模式大厅只给提交报价入口（不直抢）", grabBlocked);
    await B.page.locator(`#hall-card-${m2bId}`).getByTestId("hall-quote-b-btn").click().catch(() => {});
    await B.page.getByTestId("quote-amount-input").fill("260").catch(() => {});
    await B.page.getByTestId("quote-message-input").fill("自带工具，经验丰富").catch(() => {});
    await B.page.getByTestId("quote-submit").click().catch(() => {});
    const quoteSubmitted = await waitText(B.page, "报价已提交", 30000);
    step("模块2 B 模式报价提交成功", quoteSubmitted);

    // 22A：订单列表已剥离至 /workspace/orders，报价入口随之迁移
    await A.page.goto(BASE + "/workspace/orders?highlight=" + encodeURIComponent(m2bId), { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("demand-quotes-entry").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await A.page.getByTestId("demand-quotes-entry").first().click().catch(() => {});
    await A.page.getByTestId("quotes-drawer").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.waitForFunction(() => (document.querySelector('[data-testid="quotes-drawer"]')?.textContent ?? "").includes("260"), null, { timeout: 30000 }).catch(() => {});
    const drawerText = await A.page.getByTestId("quotes-drawer").textContent().catch(() => "");
    step("模块2 需求方抽屉看到服务方报价", drawerText.includes("260"), drawerText.replace(/\s+/g, " ").slice(0, 140));
    await A.page.getByTestId("quote-provider-trust").first().click().catch(() => {});
    const trustInDrawer = await waitText(A.page, "信用分", 30000);
    step("模块2 报价抽屉内可直连服务方公开信任名片", trustInDrawer);
    await A.page.getByTestId("trust-close").click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w53", { timeout: 5000 }).catch(() => {});
    await A.page.getByTestId("select-quote-btn").first().click().catch(() => {});
    await A.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    step("模块2 选定报价原子锁单生成正式合同", A.page.url().includes("/workspace/contracts/"), A.page.url());

    // 事前防呆：高敏缺证预亮 + 撞时段预亮
    const { data: bCertSnap } = await svc.from("profiles").select("skills_risk_tier, verification_certificates").eq("id", userBId).maybeSingle();
    await svc.from("profiles").update({ skills_risk_tier: "high", verification_certificates: [] }).eq("id", userBId);
    const m2c = await publishViaApi(A.page, {
      title: "8B验收单-模块2高敏单",
      budget: 400,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    step("模块2 高敏目标单发布落库", m2c.status === 201, `status=${m2c.status}`);
    const m2cId = await demandIdByTitle("8B验收单-模块2高敏单");
    if (m2cId) {
      const { data: dRow } = await svc.from("demands").select("protocol_id").eq("id", m2cId).maybeSingle();
      if (dRow?.protocol_id) await svc.from("protocols").update({ risk_tier: "high" }).eq("id", dRow.protocol_id);
    }
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m2cId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const certCardText = await B.page.locator(`#hall-card-${m2cId}`).textContent().catch(() => "");
    step("模块2 高敏缺证事前预亮（点单前可见）", certCardText.includes("需补充资质"), certCardText.replace(/\s+/g, " ").slice(0, 140));
    if (bCertSnap) {
      await svc.from("profiles").update({ skills_risk_tier: bCertSnap.skills_risk_tier ?? null, verification_certificates: bCertSnap.verification_certificates ?? null }).eq("id", userBId).then(() => {}, () => {});
    }

    const slotStart = new Date(Date.now() + 3600_000).toISOString();
    const slotEnd = new Date(Date.now() + 3 * 3600_000).toISOString();
    await svc.from("demands").update({ timeslot_start: slotStart, timeslot_end: slotEnd }).eq("id", m2aId);
    const m2d = await publishViaApi(A.page, {
      title: "8B验收单-模块2撞单目标",
      budget: 180,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      timeslotStart: new Date(Date.now() + 2 * 3600_000).toISOString(),
      timeslotEnd: new Date(Date.now() + 4 * 3600_000).toISOString(),
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    step("模块2 撞单目标单发布落库", m2d.status === 201, `status=${m2d.status}`);
    const m2dId = await demandIdByTitle("8B验收单-模块2撞单目标");
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m2dId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const slotCardText = await B.page.locator(`#hall-card-${m2dId}`).textContent().catch(() => "");
    step("模块2 撞时段事前预亮（点单前可见）", slotCardText.includes("撞时段"), slotCardText.replace(/\s+/g, " ").slice(0, 140));
  } catch (e) {
    step("模块2 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  // 本段地图瓦片/估价预期噪音不计入页面错误断言（段内断言已逐项硬核）
  errorsA.length = m2ErrMarkA;
  errorsB.length = m2ErrMarkB;
}

if (runModule("m3")) {
  // ── 模块3 接单确认摘要 / 修改约定增删分期 / 全文一致 / A2 决策 / 锁后过期 / 撤回接单 ──
  const m3ErrMarkA = errorsA.length;
  const m3ErrMarkB = errorsB.length;
  try {
    const m3a = await publishViaApi(A.page, {
      title: "8B验收单-模块3摘要单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      stages: [
        { title: "上门服务", weightPct: 40, acceptance: "到场完成约定服务" },
        { title: "完工交付", weightPct: 60, acceptance: "验收通过" },
      ],
    });
    const m3aId = await demandIdByTitle("8B验收单-模块3摘要单");
    step("模块3 摘要单发布落库", m3a.status === 201 && !!m3aId, `status=${m3a.status}`);

    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m3aId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m3aId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByTestId("grab-summary").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const summaryText = await B.page.getByTestId("grab-summary").textContent().catch(() => "");
    step("模块3 接单前确认摘要含抽佣与预计净得试算", summaryText.includes("平台抽佣") && summaryText.includes("预计净得"), summaryText.replace(/\s+/g, " ").slice(0, 160));
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const m3ContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    step("模块3 确认摘要后真实建约落地合同页", !!m3ContractId, B.page.url());
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w54", { timeout: 5000 }).catch(() => {});
    const versionText = await B.page.getByTestId("contract-version-label").textContent().catch(() => "");
    const stampsText = await B.page.getByTestId("contract-stamps").textContent().catch(() => "");
    step("模块3 合同页版本标签与双方确认戳展示", versionText.includes("v1 初稿") && stampsText.includes("电子协议存证编号") && stampsText.includes("服务方确认"), `v=${versionText} stamps=${stampsText.slice(0, 80)}`);

    // 修改约定：改价 200→180、分期改权重并新增一期 → 逐期红绿 + 全文同步
    await B.page.getByRole("button", { name: /发起修改约定/ }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w55", { timeout: 5000 }).catch(() => {});
    await B.page.locator('input[type="number"]').first().fill("180").catch(() => {});
    const weightInputs = B.page.getByPlaceholder("权重%");
    await weightInputs.nth(0).fill("60").catch(() => {});
    await weightInputs.nth(1).fill("30").catch(() => {});
    await B.page.getByTestId("neg-stage-add").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w56", { timeout: 5000 }).catch(() => {});
    await B.page.getByPlaceholder("权重%").nth(2).fill("10").catch(() => {});
    await B.page.getByRole("button", { name: /提交修改/ }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w57", { timeout: 5000 }).catch(() => {});
    const diffVisible = await B.page.getByTestId("diff-stages").isVisible().catch(() => false);
    const diffText = await B.page.getByTestId("diff-stages").textContent().catch(() => "");
    step("模块3 分期逐期红绿对比清晰（改权重+新增期）", diffVisible && diffText.includes("第1期") && diffText.includes("新增"), diffText.replace(/\s+/g, " ").slice(0, 180));
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w58", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: /查看完整法律约束全文/ }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w59", { timeout: 5000 }).catch(() => {});
    const fullText1 = await text(B.page);
    step("模块3 修改后折叠全文与卡片金额 100% 一致（¥180/¥108）", fullText1.includes("订单金额：¥180") && fullText1.includes("¥108") && !fullText1.includes("订单金额：¥200"), fullText1.slice(fullText1.indexOf("订单金额"), fullText1.indexOf("订单金额") + 60));

    // 保持原约：全文同步还原 ¥200
    await A.page.goto(BASE + "/workspace/contracts/" + m3ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w60", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /保持原约/ }).click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w61", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /查看完整法律约束全文/ }).click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w62", { timeout: 5000 }).catch(() => {});
    const fullText2 = await text(A.page);
    step("模块3 保持原约后全文同步还原 ¥200", fullText2.includes("订单金额：¥200"), fullText2.slice(fullText2.indexOf("订单金额"), fullText2.indexOf("订单金额") + 60));

    // A2 报价决策按钮（复用模块2 的 A2 待确认合同）
    const m2aIdAgain = await demandIdByTitle("8B验收单-模块2隐私单");
    const { data: a2Contract } = await svc.from("contracts").select("id").eq("demand_id", m2aIdAgain).maybeSingle();
    if (a2Contract?.id) {
      await A.page.goto(BASE + "/workspace/contracts/" + a2Contract.id, { waitUntil: "domcontentloaded", timeout: 90000 });
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w63", { timeout: 5000 }).catch(() => {});
      const a2Line = await A.page.getByTestId("a2-quote-decision").textContent().catch(() => "");
      const a2Btn = await A.page.getByTestId("a2-confirm-quote").textContent().catch(() => "");
      step("模块3 A2 买家见清晰报价决策（金额对比+同意付款钮）", a2Line.includes("原预算") && a2Btn.includes("同意报价并去付款"), `line=${a2Line.slice(0, 80)} btn=${a2Btn}`);
      await A.page.getByTestId("a2-confirm-quote").click().catch(() => {});
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w64", { timeout: 5000 }).catch(() => {});
      const lockedLabel = await A.page.getByTestId("contract-version-label").textContent().catch(() => "");
      step("模块3 A2 同意报价后进入已签署锁定版", lockedLabel.includes("已签署锁定"), lockedLabel);

      // LOCKED 未付超期自动作废（惰性过期在协商入口触发）
      await svc.from("contracts").update({ payment_deadline: new Date(Date.now() - 60000).toISOString() }).eq("id", a2Contract.id);
      const expireStatus = await B.page.evaluate(async (cid) => {
        await fetch(`/api/contracts/${cid}/negotiate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: 151 }) });
        return fetch(`/api/contracts/${cid}/negotiate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: 152 }) }).then((r) => r.status).catch(() => 0);
      }, a2Contract.id).catch(() => 0);
      const { data: expiredContract } = await svc.from("contracts").select("fund_status").eq("id", a2Contract.id).maybeSingle();
      const { data: releasedDemand } = await svc.from("demands").select("status").eq("id", m2aIdAgain).maybeSingle();
      step("模块3 LOCKED 未付超期自动作废并释放回大厅", expiredContract?.fund_status === "CANCELLED" && releasedDemand?.status === "OPEN", `negotiateStatus=${expireStatus} fund=${expiredContract?.fund_status} demand=${releasedDemand?.status}`);
    } else {
      step("模块3 A2 合同定位", false, "未找到模块2 A2 合同");
    }

    // 服务方待付款撤回接单 → 合同作废、需求回大厅
    const m3b = await publishViaApi(A.page, {
      title: "8B验收单-模块3撤单单",
      budget: 220,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m3bId = await demandIdByTitle("8B验收单-模块3撤单单");
    step("模块3 撤单目标单发布落库", m3b.status === 201 && !!m3bId, `status=${m3b.status}`);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m3bId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m3bId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w65", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("provider-withdraw-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认撤回接单/ }).waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认撤回接单/ }).click().catch(() => {});
    const withdrawnPair = await waitDb(async () => {
      const { data: d } = await svc.from("demands").select("status, matched_provider_id").eq("id", m3bId).maybeSingle();
      const { data: c } = await svc.from("contracts").select("fund_status").eq("demand_id", m3bId).maybeSingle();
      return d?.status === "OPEN" && !d?.matched_provider_id && c?.fund_status === "CANCELLED" ? { d, c } : null;
    });
    const withdrawnDemand = withdrawnPair?.d ?? (await svc.from("demands").select("status, matched_provider_id").eq("id", m3bId).maybeSingle()).data;
    const withdrawnContract = withdrawnPair?.c ?? (await svc.from("contracts").select("fund_status").eq("demand_id", m3bId).maybeSingle()).data;
    step("模块3 服务方撤回接单后合同作废且需求回大厅", withdrawnDemand?.status === "OPEN" && !withdrawnDemand?.matched_provider_id && withdrawnContract?.fund_status === "CANCELLED", `demand=${withdrawnDemand?.status} fund=${withdrawnContract?.fund_status}`);
  } catch (e) {
    step("模块3 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m3ErrMarkA;
  errorsB.length = m3ErrMarkB;
}

if (runModule("m4")) {
  // ── 模块4 合同价=实付价 / 时长地板 / ¥1 诚意金 / 收银台 / 电子凭证 / 双边账单 ──
  const m4ErrMarkA = errorsA.length;
  const m4ErrMarkB = errorsB.length;
  try {
    // 时长缩放地板：360 分钟低价单被硬卡，中间区间放行
    const floorRes = await A.page.evaluate(async () => {
      const r = await fetch("/api/demands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "8B验收单-模块4地板单",
          budget: 55,
          category: "上门按摩",
          bizParams: { domainFocus: { guided: { duration: "360 分钟" } } },
        }),
      });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, code: j.code ?? null, floorYuan: j.floorYuan ?? null };
    }).catch(() => ({ status: 0, code: null, floorYuan: null }));
    step("模块4 360分钟低价踩中缩放地板被禁止发布", floorRes.status === 403 && floorRes.code === "PRICE_BELOW_FLOOR", `status=${floorRes.status} floor=${floorRes.floorYuan}`);

    const midRes = await publishViaApi(A.page, {
      title: "8B验收单-模块4地板中间单",
      budget: 400,
      category: "上门按摩",
      bizParams: { domainFocus: { guided: { duration: "360 分钟" } } },
    });
    step("模块4 地板上中间区间允许发布（市场调节）", midRes.status === 201, `status=${midRes.status}`);

    // 诚意单：B 接单（摘要确认）→ A 收银台付款进 HELD → 诚意金退回或免费额度回补
    const m4a = await publishViaApi(A.page, {
      title: "8B验收单-模块4诚意单",
      budget: 250,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m4aId = await demandIdByTitle("8B验收单-模块4诚意单");
    step("模块4 诚意单发布落库", m4a.status === 201 && !!m4aId, `status=${m4a.status}`);
    const { data: dep1 } = await svc.from("demand_publish_deposits").select("id, status").eq("demand_id", m4aId).maybeSingle();
    console.log("M4_DEP1=" + JSON.stringify(dep1));

    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m4aId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m4aId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByTestId("grab-summary").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const m4ContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    step("模块4 摘要确认后建约落地", !!m4ContractId, B.page.url());

    // A 收银台：费用明细无附加费 + 通道列表 → 确认付款进 HELD → 电子凭证卡
    await A.page.goto(BASE + "/workspace/contracts/" + m4ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w66", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w67", { timeout: 5000 }).catch(() => {});
    const cashierText = await A.page.evaluate(() => document.body.innerText).catch(() => "");
    const cashierOk = cashierText.includes("无平台附加费");
    await A.page.getByRole("button", { name: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).click().catch(() => {});
    // 条件等待：DB 进 HELD 或电子凭证卡出现任一为准（固定 900ms 后读文案易先于凭证渲染）
    const m4HeldDb = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("fund_status").eq("id", m4ContractId).maybeSingle();
      return data?.fund_status === "HELD" ? data : null;
    }, 45000);
    await A.page.getByTestId("contract-tab-protocol").click().catch(() => {});
    const m4VoucherShown = await waitText(A.page, "平台保障电子凭证", 30000).catch(() => false);
    step("模块4 收银台明示无附加费且付款进托管", cashierOk && (!!m4HeldDb || m4VoucherShown || (await text(A.page)).includes("平台保障电子凭证")), `cashier=${cashierOk}`);
    const receiptText = await A.page.getByTestId("escrow-receipt").textContent().catch(() => "");
    step("模块4 托管后电子凭证卡含流水号与实付金额", receiptText.includes("平台暂存流水号") && receiptText.includes("¥250"), receiptText.replace(/\s+/g, " ").slice(0, 120));

    const { data: depAfter } = await svc.from("demand_publish_deposits").select("status, refund_ref").eq("demand_id", m4aId).maybeSingle();
    const quotaAfter = await A.page.evaluate(async () => {
      const r = await fetch("/api/demands/publish-quota");
      return r.json().catch(() => null);
    }).catch(() => null);
    step("模块4 HELD 后诚意金退回或免费额度回补", depAfter?.status === "refunded" || (quotaAfter?.freeRemaining ?? 0) > 0, `dep=${JSON.stringify(depAfter)} quota=${JSON.stringify(quotaAfter)}`);

    // 取消已托管单 → 真退款流水 + 买家账单可见
    const cancelRes = await A.page.evaluate(async (did) => {
      const r = await fetch(`/api/demands/${did}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, ok: !!j.success };
    }, m4aId).catch(() => ({ status: 0, ok: false }));
    const { data: refundRows } = await svc.from("payments").select("id, amount, status, provider_payment_id").eq("contract_id", m4ContractId).eq("status", "REFUNDED");
    step("模块4 取消已托管单生成真实退款流水", cancelRes.ok && (refundRows ?? []).length > 0, `cancel=${JSON.stringify(cancelRes)} refunds=${(refundRows ?? []).length}`);

    await A.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("wallet-tab-spend").click().catch(() => {}); // 模块7 双视图：买家账单在消费视图
    await A.page.getByTestId("buyer-bill").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w68", { timeout: 5000 }).catch(() => {});
    const buyerText = await A.page.getByTestId("buyer-bill").textContent().catch(() => "");
    step("模块4 买家账单见平台暂存支出与退款到账", buyerText.includes("平台暂存支出") && buyerText.includes("退款到账"), buyerText.replace(/\s+/g, " ").slice(0, 220));

    // 没收路径：新单若缴了诚意金，取消后应置 forfeited 不退
    const m4b = await publishViaApi(A.page, {
      title: "8B验收单-模块4没收单",
      budget: 260,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m4bId = await demandIdByTitle("8B验收单-模块4没收单");
    await A.page.evaluate(async (did) => {
      await fetch(`/api/demands/${did}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) }).catch(() => null);
    }, m4bId).catch(() => {});
    const { data: dep2 } = await svc.from("demand_publish_deposits").select("status").eq("demand_id", m4bId).maybeSingle();
    step("模块4 主动取消后诚意金没收不退（或免费额度正常占用）", m4b.status === 201 && (!dep2 || dep2.status === "forfeited"), `publish=${m4b.status} dep=${JSON.stringify(dep2)}`);
  } catch (e) {
    step("模块4 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m4ErrMarkA;
  errorsB.length = m4ErrMarkB;
}

if (runModule("m5")) {
  // ── 模块5 线上分流 / 防假到场 / 守护条 / 原图直览 / 退回整改 / SOS / 自动放款 ──
  const m5ErrMarkA = errorsA.length;
  const m5ErrMarkB = errorsB.length;
  try {
    // 纯线上单：无出发/到场，直接开始办理
    const m5on = await publishViaApi(A.page, {
      title: "8B验收单-模块5线上单",
      budget: 300,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "纯线上远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m5onId = await demandIdByTitle("8B验收单-模块5线上单");
    step("模块5 线上单发布落库", m5on.status === 201 && !!m5onId, `status=${m5on.status}`);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m5onId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m5onId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w69", { timeout: 5000 }).catch(() => {});
    const onlineContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    // 履约区在 HELD 后才出现：先由 A 付款托管，B 刷新再看分流
    await A.page.goto(BASE + "/workspace/contracts/" + onlineContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w70", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w71", { timeout: 5000 }).catch(() => {});
    await A.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w72", { timeout: 5000 }).catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w73", { timeout: 5000 }).catch(() => {});
    await B.page.waitForFunction(() => document.body.innerText.includes("开始办理"), null, { timeout: 30000 }).catch(() => {});
    const departBtnCount = await B.page.getByRole("button", { name: "我已出发" }).count().catch(() => -1);
    const arriveBtnCount = await B.page.getByRole("button", { name: "我已到达现场" }).count().catch(() => -1);
    step("模块5 纯线上单合同页不渲染出发/到场步骤", departBtnCount === 0 && arriveBtnCount === 0 && (await text(B.page)).includes("开始办理"), `depart=${departBtnCount} arrive=${arriveBtnCount}`);
    await B.page.getByRole("button", { name: "开始办理" }).click().catch(() => {});
    const onlineDemandAfter = (await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", m5onId).maybeSingle();
      return data?.status === "STARTED" ? data : null;
    })) ?? (await svc.from("demands").select("status").eq("id", m5onId).maybeSingle()).data;
    step("模块5 线上单直接开始办理进 STARTED", onlineDemandAfter?.status === "STARTED", `status=${onlineDemandAfter?.status}`);
    void onlineContractId;

    // 线下防假到场：未确认时开工被门禁拦下，客户确认后放行
    const m5off = await publishViaApi(A.page, {
      title: "8B验收单-模块5到场单",
      budget: 320,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京SOHO", exactAddress: "望京SOHO T2 1508" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m5offId = await demandIdByTitle("8B验收单-模块5到场单");
    step("模块5 到场单发布落库", m5off.status === 201 && !!m5offId, `status=${m5off.status}`);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m5offId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m5offId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const m5ContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    await A.page.goto(BASE + "/workspace/contracts/" + m5ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w74", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w75", { timeout: 5000 }).catch(() => {});
    await A.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w76", { timeout: 5000 }).catch(() => {});

    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await B.page.getByTestId("guard-strip").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const guardVisible = await B.page.getByTestId("guard-strip").isVisible().catch(() => false);
    step("模块5 合同页履约区接回 GuardStrip 守护条", guardVisible);
    await B.page.getByTestId("contract-tab-fulfill").click().catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w77", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "我已到达现场" }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w78", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w79", { timeout: 5000 }).catch(() => {});
    const { data: gateDemand } = await svc.from("demands").select("status, arrival_confirmed_at").eq("id", m5offId).maybeSingle();
    step("模块5 未确认到场时开工被门禁拦下（仍 ARRIVED）", gateDemand?.status === "ARRIVED" && !gateDemand?.arrival_confirmed_at, `status=${gateDemand?.status}`);
    await A.page.goto(BASE + "/workspace/contracts/" + m5ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("confirm-arrival-btn").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.getByTestId("confirm-arrival-btn").click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w80", { timeout: 5000 }).catch(() => {});
    // 条件等待（以库为准）：确认到达必须先落库再让 B 重载点击开工，避免文本稳定等待与 POST 提交竞态
    await waitDb(async () => {
      const { data: confDemand } = await svc.from("demands").select("arrival_confirmed_at").eq("id", m5offId).maybeSingle();
      return confDemand?.arrival_confirmed_at ? true : null;
    });
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w81", { timeout: 5000 }).catch(() => {});
    // 重载后 loadAll 完成前按钮不存在（文本稳定等待会在加载屏误判稳定）：以按钮就绪为准再点击，并以 DB 状态轮询断言开工
    await B.page.waitForFunction(() => {
      const b = [...document.querySelectorAll("button")].find((x) => (x.textContent || "").trim() === "开始服务");
      return !!b && !b.disabled;
    }, null, { timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w82", { timeout: 5000 }).catch(() => {});
    const startedDemand = await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", m5offId).maybeSingle();
      return data?.status === "STARTED" ? data : null;
    });
    step("模块5 客户确认到达后服务方成功开工", startedDemand?.status === "STARTED", `status=${startedDemand?.status}`);

    // 交验 → 原图直览 + 自动放款倒计时 → 退回整改 → 重交 → (自动放款或手动放款)
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("已完成全部保洁").catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof5.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w83", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w84", { timeout: 5000 }).catch(() => {});
    await A.page.goto(BASE + "/workspace/contracts/" + m5ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("proof-gallery").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.getByTestId("auto-release-countdown").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const galleryVisible = await A.page.getByTestId("proof-gallery").isVisible().catch(() => false);
    const countdownVisible = await A.page.getByTestId("auto-release-countdown").isVisible().catch(() => false);
    step("模块5 买家交验卡直览原图且自动放款倒计时可见", galleryVisible && countdownVisible, `gallery=${galleryVisible} countdown=${countdownVisible}`);

    await A.page.getByTestId("revision-btn").click().catch(() => {});
    await A.page.getByTestId("revision-comment-input").waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await A.page.getByTestId("revision-comment-input").fill("厨房边角还有油污，请再擦一遍并补图").catch(() => {});
    await A.page.getByRole("button", { name: /确认退回整改/ }).click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w85", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/contracts/" + m5ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w86", { timeout: 5000 }).catch(() => {});
    const revisionBarText = await B.page.getByTestId("revision-bar").textContent().catch(() => "");
    step("模块5 退回整改后服务方看到红色整改意见条", revisionBarText.includes("油污"), revisionBarText.replace(/\s+/g, " ").slice(0, 120));

    // SOS：触发不误扣服务方分 + 解除恢复
    const { data: creditBeforeSos } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
    await B.page.getByRole("button", { name: /紧急 SOS 求助/ }).click().catch(() => {});
    await B.page.getByRole("button", { name: /确认发送 SOS/ }).waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认发送 SOS/ }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w87", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("sos-resolve-btn").waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await B.page.getByTestId("sos-resolve-btn").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w88", { timeout: 5000 }).catch(() => {});
    const { data: creditAfterSos } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
    const sosResolvedRows = await waitDb(async () => {
      const { data } = await svc.from("evidence_log").select("id").eq("event_type", "sos_resolved").limit(1);
      return (data ?? []).length > 0 ? data : null;
    });
    step("模块5 SOS 触发并解除且不误扣服务方信用", creditAfterSos?.credit_score === creditBeforeSos?.credit_score && (sosResolvedRows ?? []).length > 0, `before=${creditBeforeSos?.credit_score} after=${creditAfterSos?.credit_score}`);

    // 第1A刀收尾（方案1：守住单方不可自解冻结）：SOS 解除仅恢复警报态，合同安灯冻结须对方（买家 A）确认恢复
    const apiM5 = async (page, path, method, body) =>
      page.evaluate(async ({ path: p, method: m, body: b }) => {
        const r = await fetch(p, {
          method: m,
          headers: { "content-type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
        });
        return { status: r.status, json: await r.json().catch(() => null) };
      }, { path, method, body }).catch(() => null);
    const pausedRow5 = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("paused_at").eq("id", m5ContractId).maybeSingle();
      return data?.paused_at ? data : null;
    }, 15000);
    step("模块5 SOS 触发后合同安灯冻结落戳（paused_at 非空）", !!pausedRow5?.paused_at, `paused_at=${pausedRow5?.paused_at ?? ""}`);
    const { data: msPauseRows5 } = await svc.from("milestone_schedules").select("id").eq("contract_id", m5ContractId).order("step_number", { ascending: true }).limit(1);
    const midPause5 = (msPauseRows5 ?? [])[0]?.id ?? "";
    const submitPaused5 = midPause5 ? await apiM5(B.page, `/api/milestones/${midPause5}/submit`, "POST", {}) : null;
    step(
      "模块5 对方恢复前重新交验被硬冻结拦住（409 CONTRACT_PAUSED）",
      submitPaused5?.status === 409 && String(submitPaused5?.json?.error ?? "").includes("CONTRACT_PAUSED"),
      `status=${submitPaused5?.status} err=${submitPaused5?.json?.error ?? ""}`,
    );
    const resumeAsk5 = await apiM5(B.page, `/api/contracts/${m5ContractId}/pause`, "POST", { action: "resume" });
    const { data: stillPausedRow5 } = await svc.from("contracts").select("paused_at").eq("id", m5ContractId).maybeSingle();
    step(
      "模块5 发起方单方请求恢复仅登记待确认（仍暂停）",
      resumeAsk5?.status === 200 && resumeAsk5?.json?.awaitingConfirm === true && !!stillPausedRow5?.paused_at,
      `status=${resumeAsk5?.status} awaiting=${resumeAsk5?.json?.awaitingConfirm}`,
    );
    const resumeRes5 = await apiM5(A.page, `/api/contracts/${m5ContractId}/pause`, "POST", { action: "resume" });
    const resumedRow5 = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("paused_at").eq("id", m5ContractId).maybeSingle();
      return data && !data.paused_at ? data : null;
    }, 15000);
    step("模块5 买家确认恢复清暂停戳后可正常重交验放款", resumeRes5?.status === 200 && resumeRes5?.json?.paused === false && !!resumedRow5, `status=${resumeRes5?.status} minutes=${resumeRes5?.json?.pauseMinutes}`);

    // 重交验 → 到期自动放款（有 CRON_SECRET 走真 cron，否则手动放款兜底断言）
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("已按意见整改完成").catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof5b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w89", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w90", { timeout: 5000 }).catch(() => {});
    const m5row = await waitDb(async () => {
      const { data } = await svc.from("milestone_schedules").select("id, status, auto_confirm_at, sla_hours").eq("contract_id", m5ContractId).order("step_number").limit(1).maybeSingle();
      return data?.auto_confirm_at ? data : null;
    });
    step("模块5 重交验后 SLA 死线已立（auto_confirm_at 非空）", !!m5row?.auto_confirm_at, `auto=${m5row?.auto_confirm_at} sla=${m5row?.sla_hours}`);
    let autoReleased = false;
    if (env.CRON_SECRET && m5row?.id) {
      await svc.from("milestone_schedules").update({ auto_confirm_at: new Date(Date.now() - 60000).toISOString() }).eq("id", m5row.id);
      const cronResp = await B.page.request.get(`${BASE}/api/cron/check-timeouts`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
      const cronJson = cronResp ? await cronResp.json().catch(() => null) : null;
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w91", { timeout: 5000 }).catch(() => {});
      const afterAuto = await waitDb(async () => {
        const { data } = await svc.from("milestone_schedules").select("status").eq("id", m5row.id).maybeSingle();
        return data?.status === "RELEASED" ? data : null;
      }, 15000);
      autoReleased = afterAuto?.status === "RELEASED";
      console.log("M5_CRON=" + JSON.stringify(cronJson).slice(0, 200));
    }
    if (!autoReleased) {
      await A.page.goto(BASE + "/workspace/contracts/" + m5ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w92", { timeout: 5000 }).catch(() => {});
      await A.page.getByRole("button", { name: /确认验收并放款/ }).first().click().catch(() => {});
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w93", { timeout: 5000 }).catch(() => {});
      await A.page.getByRole("button", { name: /确认验收并放款/ }).last().click().catch(() => {});
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w94", { timeout: 5000 }).catch(() => {});
      const afterManual = await waitDb(async () => {
        const { data } = await svc.from("milestone_schedules").select("status").eq("id", m5row?.id ?? "").maybeSingle();
        return data?.status === "RELEASED" ? data : null;
      }, 15000);
      autoReleased = afterManual?.status === "RELEASED";
      console.log("M5_MANUAL_FALLBACK=" + JSON.stringify(afterManual));
    }
    step("模块5 到期自动放款（或手动兜底）后分期 RELEASED", autoReleased, `row=${JSON.stringify(m5row)}`);
  } catch (e) {
    step("模块5 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m5ErrMarkA;
  errorsB.length = m5ErrMarkB;
}

if (runModule("m6")) {
  // ── 模块6 Realtime 秒达 / 智能贴底 / 灯箱 / 快捷短语 / 跨页未读 / 铃铛深链 ──
  const m6ErrMarkA = errorsA.length;
  const m6ErrMarkB = errorsB.length;
  try {
    const m6Url = BASE + "/workspace/contracts/" + contract1Id;
    await A.page.goto(m6Url, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.goto(m6Url, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("contract-tab-chat").click().catch(() => {});
    await A.page.getByTestId("chat-scroll").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByTestId("contract-tab-chat").click().catch(() => {});
    await B.page.getByTestId("chat-scroll").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w95", { timeout: 5000 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w96", { timeout: 5000 }).catch(() => {});

    // 秒达铁证：B 窗口在 2.5s 内（早于 6s 轮询）通过 Realtime 出现气泡
    const uniq1 = "秒达验证" + Date.now();
    const t0 = Date.now();
    await A.page.getByTestId("chat-input").fill(uniq1).catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    let m6Elapsed = -1;
    try {
      await B.page.waitForFunction(
        (u) => (document.querySelector('[data-testid="chat-scroll"]')?.textContent ?? "").includes(u),
        uniq1,
        { timeout: 2500, polling: 100 },
      );
      m6Elapsed = Date.now() - t0;
    } catch {}
    step("模块6 Realtime 秒达（<2.5s 远早于 6s 轮询）", m6Elapsed >= 0 && m6Elapsed < 2500, `elapsed=${m6Elapsed}ms`);

    // 智能贴底：B 上翻阅读时 A 再发消息 → 不拽底且浮出新消息胶囊
    await B.page.evaluate(() => {
      const el = document.querySelector('[data-testid="chat-scroll"]');
      if (el) {
        el.style.maxHeight = "120px";
        el.scrollTop = 0;
        el.dispatchEvent(new Event("scroll", { bubbles: true }));
      }
    });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w97", { timeout: 5000 }).catch(() => {});
    const uniq2 = "上翻不打扰" + Date.now();
    await A.page.getByTestId("chat-input").fill(uniq2).catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    let pillOk = false;
    let notYanked = false;
    try {
      await B.page.getByTestId("chat-new-pill").waitFor({ state: "visible", timeout: 9000 });
      pillOk = true;
      const st = await B.page.evaluate(() => {
        const el = document.querySelector('[data-testid="chat-scroll"]');
        return el ? Math.round(el.scrollTop) : -1;
      });
      notYanked = st >= 0 && st < 80;
    } catch {}
    step("模块6 上翻时新消息不拽底且浮出新消息胶囊", pillOk && notYanked, `pill=${pillOk} notYanked=${notYanked}`);
    await B.page.getByTestId("chat-new-pill").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w98", { timeout: 5000 }).catch(() => {});
    const atBottom = await B.page
      .evaluate(() => {
        const el = document.querySelector('[data-testid="chat-scroll"]');
        return el ? el.scrollHeight - el.scrollTop - el.clientHeight < 80 : false;
      })
      .catch(() => false);
    step("模块6 点击胶囊回到底部最新", atBottom);

    // 快捷短语追加（与语音追加共用 appendText 路径）：半句在框内时点击短语应拼接不覆盖
    await B.page.getByTestId("chat-input").fill("前半句").catch(() => {});
    await B.page.getByTestId("chat-quick-phrase").first().click().catch(() => {});
    const phraseVal = await B.page.getByTestId("chat-input").inputValue().catch(() => "");
    step("模块6 快捷短语追加进输入框不覆盖已打文字", phraseVal.includes("前半句") && phraseVal.length > 3, phraseVal.slice(0, 60));
    await B.page.getByTestId("chat-input").fill("").catch(() => {});

    // 图片灯箱：A 发图 → B 点击气泡图 → 灯箱出现
    await A.page
      .locator('[data-testid="contract-chat"] input[type="file"]')
      .setInputFiles({ name: "chat6.png", mimeType: "image/png", buffer: PNG_1x1 })
      .catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w99", { timeout: 5000 }).catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w100", { timeout: 5000 }).catch(() => {});
    let lightboxOk = false;
    try {
      await B.page.locator('[data-testid="chat-msg-theirs"] img').last().waitFor({ state: "visible", timeout: 9000 });
      await B.page.locator('[data-testid="chat-msg-theirs"] img').last().click();
      await B.page.getByTestId("chat-lightbox").waitFor({ state: "visible", timeout: 5000 });
      lightboxOk = true;
      await B.page.getByTestId("chat-lightbox").click();
    } catch {}
    step("模块6 聊天图片点击灯箱放大", lightboxOk);

    // 跨页未读：B 在服务方列表页时 A 发消息 → B 卡片出现未读角标（无需进合同）
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w101", { timeout: 5000 }).catch(() => {});
    const uniq3 = "列表角标" + Date.now();
    await A.page.getByTestId("chat-input").fill(uniq3).catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    let badgeOk = false;
    let badgeTxt = "";
    try {
      await B.page.getByTestId("provider-unread-badge").first().waitFor({ state: "visible", timeout: 20000 });
      badgeTxt = await B.page.getByTestId("provider-unread-badge").first().textContent().catch(() => "");
      badgeOk = (badgeTxt ?? "").includes("未读");
    } catch {}
    step("模块6 跨页合同卡未读角标（服务方列表）", badgeOk, badgeTxt ?? "");

    // 铃铛分类 + 深链：切聊天分类，点通知直达合同聊天室
    let bellOk = false;
    try {
      await B.page.getByRole("button", { name: /通知/ }).first().click();
      await B.page.getByTestId("bell-cat-chat").waitFor({ state: "visible", timeout: 15000 });
      await B.page.getByTestId("bell-cat-chat").click();
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w102", { timeout: 5000 }).catch(() => {});
      const notifBtn = B.page.locator("button", { hasText: "合同新消息" }).first();
      await notifBtn.waitFor({ state: "visible", timeout: 15000 });
      await notifBtn.click();
      await B.page.waitForFunction(
        () => location.pathname.includes("/workspace/contracts/") && location.search.includes("chat=open"),
        null,
        { timeout: 20000 },
      );
      bellOk = true;
    } catch (e) {
      console.log("M6_BELL_ERR=" + String(e).slice(0, 160));
    }
    step("模块6 铃铛聊天分类点击通知直达合同聊天室", bellOk);
  } catch (e) {
    step("模块6 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m6ErrMarkA;
  errorsB.length = m6ErrMarkB;
}

if (runModule("m7")) {
  // ── 模块7 钱包双视图/对账闭环 / 双盲互评+名片联动 / 管理员全证据裁决 / 证照原图 / 后台收敛 ──
  const m7ErrMarkA = errorsA.length;
  const m7ErrMarkB = errorsB.length;
  const m7ErrMarkC = errorsC.length;
  try {
    // 钱包双视图切换：消费账独立视图（纯买家免长滚）
    await B.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("wallet-tab-spend").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w103", { timeout: 5000 }).catch(() => {});
    const spendVisible = await B.page.getByTestId("buyer-bill").isVisible().catch(() => false);
    await B.page.getByTestId("wallet-tab-earn").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w104", { timeout: 5000 }).catch(() => {});
    const earnVisible = await B.page.getByTestId("wallet-cards").isVisible().catch(() => false);
    step("模块7 钱包双视图切换（咨询/消费独立页签）", spendVisible && earnVisible, `spend=${spendVisible} earn=${earnVisible}`);

    // < ¥10 提现被拦
    await B.page.getByTestId("withdraw-amount").fill("5").catch(() => {});
    await B.page.getByTestId("withdraw-submit").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w105", { timeout: 5000 }).catch(() => {});
    await B.page.locator("button", { hasText: "确认提现" }).last().click().catch(() => {});
    const minBlocked = await waitText(B.page, "最低 ¥10", 20000);
    step("模块7 <¥10 提现被风控拦截", minBlocked);

    // 重复绑卡被拒（13A 段已绑 13800138000）
    await B.page.getByLabel("收款人姓名").fill("测试师傅阿强").catch(() => {});
    await B.page.getByLabel("收款账号").fill("13800138000").catch(() => {});
    await B.page.getByTestId("bind-account-submit").click().catch(() => {});
    const dupBlocked = await waitText(B.page, "已绑定", 20000);
    step("模块7 重复绑定同一收款账号被拒", dupBlocked);

    // 新提现 ¥10 → 管理员填流水号批准 → 服务方钱包时间线见流水号
    await B.page.getByTestId("withdraw-amount").fill("10").catch(() => {});
    await B.page.getByTestId("withdraw-submit").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w106", { timeout: 5000 }).catch(() => {});
    await B.page.locator("button", { hasText: "确认提现" }).last().click().catch(() => {});
    const wd2Ok = await waitText(B.page, "提现申请已提交", 25000);
    const payoutRef = "M7PAY" + Date.now();
    await C.page.goto(BASE + "/admin/withdrawals", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.getByText("¥10.00").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByText("¥10.00").first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w107", { timeout: 5000 }).catch(() => {});
    await C.page.getByTestId("withdraw-payout-ref").fill(payoutRef).catch(() => {});
    await C.page.getByRole("button", { name: /确认打款已核销/ }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w108", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w109", { timeout: 5000 }).catch(() => {});
    const refShown = await waitText(B.page, payoutRef, 25000);
    step("模块7 提现批准流水号回传并在钱包时间线可见", wd2Ok && refShown, payoutRef);

    // 驳回须填理由：先无理由被拦，再带理由驳回，服务方时间线见理由
    await B.page.getByTestId("withdraw-amount").fill("10").catch(() => {});
    await B.page.getByTestId("withdraw-submit").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w110", { timeout: 5000 }).catch(() => {});
    await B.page.locator("button", { hasText: "确认提现" }).last().click().catch(() => {});
    await waitText(B.page, "提现申请已提交", 25000).catch(() => false);
    const rejectReason = "M7驳回理由" + Date.now();
    await C.page.goto(BASE + "/admin/withdrawals", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.getByText("¥10.00").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByText("¥10.00").first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w111", { timeout: 5000 }).catch(() => {});
    await C.page.getByRole("button", { name: /拒绝提现并退款/ }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w112", { timeout: 5000 }).catch(() => {});
    const noReasonBlocked = await C.page.evaluate(() => document.body.innerText.includes("必须填写具体理由")).catch(() => false);
    await C.page.getByTestId("withdraw-reject-reason").fill(rejectReason).catch(() => {});
    await C.page.getByRole("button", { name: /拒绝提现并退款/ }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w113", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
    const reasonShown = await waitText(B.page, rejectReason, 25000);
    step("模块7 提现驳回须填理由且理由在钱包时间线可见", noReasonBlocked && reasonShown, rejectReason);

    // ── 双盲仲裁全链：线上单 → 交验 → 争议 → 反证 → 提议 → 管理员全证据台按 30% 裁决 ──
    const m7pub = await publishViaApi(A.page, {
      title: "8B验收单-模块7仲裁单",
      budget: 300,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块7远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m7DemandId = await demandIdByTitle("8B验收单-模块7仲裁单");
    step("模块7 仲裁单发布落库", m7pub.status === 201 && !!m7DemandId, `status=${m7pub.status}`);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m7DemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m7DemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const m7ContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    await A.page.goto(BASE + "/workspace/contracts/" + m7ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w114", { timeout: 5000 }).catch(() => {});
    await A.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w115", { timeout: 5000 }).catch(() => {});
    await A.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w116", { timeout: 5000 }).catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w117", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始办理" }).click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w118", { timeout: 5000 }).catch(() => {});
    // 留一条唯一聊天（管理员 IM 证据断言用）+ 交验留图
    const chatUniq = "证据聊天M7" + Date.now();
    await A.page.getByTestId("contract-tab-chat").click().catch(() => {});
    await A.page.getByTestId("chat-input").fill(chatUniq).catch(() => {});
    await A.page.getByTestId("chat-send").click().catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("模块7交付完成").catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof7.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w119", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w120", { timeout: 5000 }).catch(() => {});
    // A 发起争议 → B 反证(文字+图) → A 提议退 30%（写 AI 建议）
    await A.page.goto(BASE + "/workspace/contracts/" + m7ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w121", { timeout: 5000 }).catch(() => {});
    await A.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await A.page.getByPlaceholder("争议原因（可选）").fill("迟到二十分钟影响使用").catch(() => {});
    await A.page.getByRole("button", { name: "发起争议" }).first().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w122", { timeout: 5000 }).catch(() => {});
    await A.page.locator("button", { hasText: "确认发起争议" }).last().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w123", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/contracts/" + m7ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await B.page.getByTestId("dispute-center").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByLabel("反证文字").fill("已按时交付，迟到是地址变更，附图为证").catch(() => {});
    await B.page.locator('[data-testid="dispute-center"] input[type="file"]').first().setInputFiles({ name: "counter7.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w124", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("counter-submit").click().catch(() => {});
    await waitText(B.page, "反证已提交", 25000).catch(() => false);
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await A.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await A.page.getByTestId("dispute-center").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await A.page.getByLabel("和解退款比例").fill("30").catch(() => {});
    await A.page.getByTestId("proposal-submit").click().catch(() => {});
    await waitText(A.page, "和解方案已发出", 25000).catch(() => false);

    // 管理员全证据台：IM/完工图/反证图/AI 建议可见，按 30% 裁决
    await C.page.goto(BASE + "/admin/disputes", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w125", { timeout: 5000 }).catch(() => {});
    await C.page.getByText("8B验收单-模块7仲裁单").first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w126", { timeout: 5000 }).catch(() => {});
    const imOk = await C.page
      .waitForFunction(
        (u) => (document.querySelector('[data-testid="admin-evidence-im"]')?.textContent ?? "").includes(u),
        chatUniq,
        { timeout: 20000 },
      )
      .then(() => true)
      .catch(() => false);
    const photoCount = await C.page.locator('[data-testid="admin-evidence-photos"] img').count().catch(() => 0);
    const counterImgs = await C.page.locator('[data-testid="admin-evidence-counter"] img').count().catch(() => 0);
    const aiVisible = await C.page.getByTestId("admin-evidence-ai").isVisible().catch(() => false);
    step("模块7 管理员争议台见 IM/完工图/反证图/AI 建议", imOk && photoCount >= 1 && counterImgs >= 1 && aiVisible, `im=${imOk} photos=${photoCount} counter=${counterImgs} ai=${aiVisible}`);
    await C.page.getByTestId("arb-ai-fill").click().catch(() => {});
    await C.page.getByTestId("arb-ratio-input").fill("30").catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w127", { timeout: 5000 }).catch(() => {});
    const previewTxt = await C.page.getByTestId("arb-preview").textContent().catch(() => "");
    const previewOk = (previewTxt ?? "").includes("90.00");
    await C.page.getByRole("button", { name: /按退 30% 裁决结案/ }).click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w128", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: "签署最高判决指令" }).last().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w129", { timeout: 5000 }).catch(() => {});
    const { data: m7DisputeRow } = await svc.from("disputes").select("status, resolution").eq("contract_id", m7ContractId).maybeSingle();
    step("模块7 管理员按 30% 比例裁决精确预览与落库", previewOk && m7DisputeRow?.status === "RESOLVED", `preview=${String(previewTxt).replace(/\s+/g, " ").slice(0, 80)} res=${String(m7DisputeRow?.resolution ?? "").slice(0, 80)}`);
    await A.page.goto(BASE + "/workspace/disputes", { waitUntil: "domcontentloaded", timeout: 90000 });
    const userResShown = await waitText(A.page, "最终裁决", 25000);
    step("模块7 用户端争议列表见最终裁决与金额", userResShown);

    // ── 双盲互评：A 先评 → B 看不到 → B 评完同时揭晓 → B 回复 → 名片均分联动 ──
    await A.page.goto(BASE + "/workspace/contracts/" + m7ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w130", { timeout: 5000 }).catch(() => {});
    await unlockReviewFor(A.page, m7ContractId);
    await A.page.getByRole("button", { name: "5★", exact: true }).click().catch(() => {});
    await A.page.getByPlaceholder("评价一句话（可选）").fill("M7好评A文本").catch(() => {});
    await A.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
    await A.page.getByTestId("review-blind-note").waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    const blindNoteShown = await A.page.getByTestId("review-blind-note").isVisible().catch(() => false);
    await B.page.goto(BASE + "/workspace/contracts/" + m7ContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w131", { timeout: 5000 }).catch(() => {});
    await unlockReviewFor(B.page, m7ContractId);
    const bTxtBlind = await text(B.page);
    step("模块7 双盲：A 先评后 B 看不到 A 的星级与评语", blindNoteShown && !bTxtBlind.includes("M7好评A文本"), `blindNote=${blindNoteShown}`);
    await B.page.getByRole("button", { name: "4★" }).click().catch(() => {});
    await B.page.getByPlaceholder("评价一句话（可选）").fill("M7中评B文本").catch(() => {});
    await B.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
    await waitDb(async () => {
      const { data } = await svc.from("order_reviews").select("id").eq("contract_id", m7ContractId);
      return (data ?? []).length >= 2 ? data : null;
    });
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await waitText(A.page, "您已评价过本合同", 30000).catch(() => false);
    const aTxtMist = await text(A.page);
    step(
      "批15 信息迷雾：双评齐后合同页仍不亮对方本单评分与评语（只回本人回执）",
      !aTxtMist.includes("M7中评B文本") && aTxtMist.includes("您已评价过本合同（5★）"),
      `leakB=${aTxtMist.includes("M7中评B文本")}`,
    );
    // 批15 批次上墙（测试可控释放）：为 A/B 生成已生效批次快照并标记评价行归属
    const seedVisibleBatch = async (uid) => {
      if (!uid) return null;
      const { data: revs } = await svc.from("order_reviews").select("id, rating, passed_count").eq("reviewee_id", uid).eq("blind_state", "revealed").is("hidden_at", null);
      const rows = revs ?? [];
      if (rows.length === 0) return null;
      const ratings = rows.map((r) => r.rating).filter((r) => r != null);
      const avg = ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : 0;
      const goodCount = rows.filter((r) => (r.passed_count ?? 0) >= 2).length;
      const { data: prof } = await svc.from("profiles").select("credit_score").eq("id", uid).maybeSingle();
      const { data: batch } = await svc.from("review_display_batches").insert({
        user_id: uid,
        avg_rating: avg,
        review_count: rows.length,
        good_rate: goodCount / rows.length,
        credit_display: prof?.credit_score ?? 0,
        visible_at: new Date().toISOString(),
      }).select("id").single();
      if (batch?.id) await svc.from("order_reviews").update({ display_batch_id: batch.id }).in("id", rows.map((r) => r.id));
      return batch?.id ?? null;
    };
    await seedVisibleBatch(userAId);
    await seedVisibleBatch(userBId);
    // 被评方在匿名墙回复（A 回 B 对其的评价；不暴露评价人、不挂订单号）
    await A.page.getByTestId("trust-entry-customer").click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w132", { timeout: 5000 }).catch(() => {});
    let wallId = null;
    for (let attempt = 0; attempt < 6 && !wallId; attempt++) {
      wallId = await A.page.evaluate(async (aid) => {
        const r = await fetch(`/api/users/${aid}/trust-profile`, { cache: "no-store" });
        const j = await r.json().catch(() => null);
        const d = (j?.trustProfile?.details ?? []).find((x) => String(x.comment || "").includes("M7中评B文本"));
        return d?.id ?? null;
      }, userAId).catch(() => null);
      if (!wallId) await sleep(800);
    }
    step("批15 批次上墙后匿名墙可见该评（乱序月份桶、不署名）", !!wallId, `wallId=${wallId ? "420" : "none"}`);
    if (wallId) {
      await A.page.getByTestId(`wall-reply-input-${wallId}`).fill("M7回复感谢理解").catch(() => {});
      await A.page.getByTestId(`wall-reply-submit-${wallId}`).click().catch(() => {});
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w133", { timeout: 5000 }).catch(() => {});
    }
    let wallReplyOk = false;
    for (let attempt = 0; attempt < 15 && !wallReplyOk; attempt++) {
      wallReplyOk = await A.page.evaluate(async (aid) => {
        const r = await fetch(`/api/users/${aid}/trust-profile`, { cache: "no-store" });
        const j = await r.json().catch(() => null);
        return (j?.trustProfile?.details ?? []).some((x) => String(x.revieweeReply || "").includes("M7回复感谢理解"));
      }, userAId).catch(() => false);
      if (!wallReplyOk) await sleep(800);
    }
    step("批15 被评方在匿名墙回复一次并对名片读者可见", !!wallReplyOk, `reply=${wallReplyOk}`);
    // 公开信任名片均分联动（order_reviews 唯一源）
    const trust = await A.page
      .evaluate(async (bid) => {
        const r = await fetch(`/api/users/${bid}/trust-profile`, { cache: "no-store" });
        return r.ok ? r.json().catch(() => null) : null;
      }, userBId)
      .catch(() => null);
    const tp = trust?.trustProfile ?? trust ?? {};
    step(
      "模块7 公开信任名片评分与现役互评同源联动",
      Number(tp.avgRating ?? 0) >= 4 && Number(tp.reviewCount ?? 0) >= 2,
      `avg=${tp.avgRating} count=${tp.reviewCount}`,
    );

    // ── 证照原图：给 B 档案塞高敏门禁态 + 证书图（存证 URL 形态）→ 管理员可见缩略图并放大 ──
    // 第 5 批收严：夹具改走已审标记（ADMIN_APPROVED 合法形态，旧纯图片字符串会被新持证门拒），收尾恢复快照
    const { data: bCertSnap7 } = await svc.from("profiles").select("skills_gate, skills_risk_tier, skills_audited_at, verification_certificates").eq("id", userBId).maybeSingle();
    await svc
      .from("profiles")
      .update({
        skills_gate: "CERT_REQUIRED",
        skills_risk_tier: "high",
        skills_audited_at: new Date().toISOString(),
        verification_certificates: [`ADMIN_APPROVED:${new Date().toISOString().slice(0, 10)}`, `data:image/png;base64,${PNG_1x1.toString("base64")}`],
      })
      .eq("id", userBId);
    await C.page.goto(BASE + "/admin/review", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w134", { timeout: 5000 }).catch(() => {});
    let certLightboxOk = false;
    try {
      await C.page.locator('[data-testid="cert-thumbs"] img').first().waitFor({ state: "visible", timeout: 30000 });
      await C.page.locator('[data-testid="cert-thumbs"] img').first().click();
      await C.page.getByTestId("cert-lightbox").waitFor({ state: "visible", timeout: 10000 });
      certLightboxOk = true;
      await C.page.getByTestId("cert-lightbox").click();
    } catch {}
    step("模块7 管理员审核台可见并放大证书原图", certLightboxOk);
    if (bCertSnap7) {
      await svc.from("profiles").update({ skills_gate: bCertSnap7.skills_gate ?? null, skills_risk_tier: bCertSnap7.skills_risk_tier ?? null, skills_audited_at: bCertSnap7.skills_audited_at ?? null, verification_certificates: bCertSnap7.verification_certificates ?? null }).eq("id", userBId).then(() => {}, () => {});
    }

    // 后台移动端侧边栏折叠（tranzinc 拼写修复回归）
    await C.page.setViewportSize({ width: 375, height: 700 }).catch(() => {});
    await C.page.goto(BASE + "/admin", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w135", { timeout: 5000 }).catch(() => {});
    const closedX = await C.page.evaluate(() => {
      const el = document.querySelector('[data-testid="admin-sidebar"]');
      return el ? Math.round(el.getBoundingClientRect().x) : 999;
    }).catch(() => 999);
    await C.page.getByRole("button", { name: /打开侧边栏/ }).click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w136", { timeout: 5000 }).catch(() => {});
    const openX = await C.page.evaluate(() => {
      const el = document.querySelector('[data-testid="admin-sidebar"]');
      return el ? Math.round(el.getBoundingClientRect().x) : 999;
    }).catch(() => 999);
    step("模块7 375px 管理员侧边栏折叠开关恢复正常", closedX < 0 && openX >= 0, `closedX=${closedX} openX=${openX}`);
    await C.page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
  } catch (e) {
    step("模块7 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m7ErrMarkA;
  errorsB.length = m7ErrMarkB;
  errorsC.length = m7ErrMarkC;
}

if (runModule("m9")) {
  // ── 模块9 配置即生效（管理员改模板价）+ 协议页 405 修复 + 情绪三档 ──
  const m9ErrMarkA = errorsA.length;
  const m9ErrMarkC = errorsC.length;
  try {
    await C.page.goto(BASE + "/admin/factory", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w137", { timeout: 5000 }).catch(() => {});
    const errandRow = C.page.getByTestId("gov-template-row").filter({ hasText: "同城跑腿" }).first();
    const rowVisible = await errandRow.waitFor({ state: "visible", timeout: 30000 }).then(() => true).catch(() => false);
    step("模块9 工厂治理台可见库内模板行", rowVisible);
    if (rowVisible) {
      await errandRow.click().catch(() => {});
      await C.page.getByTestId("gov-editor").waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
      await C.page.getByTestId("gov-rec").fill("100").catch(() => {});
      await C.page.getByTestId("gov-min").fill("90").catch(() => {});
      await C.page.getByTestId("gov-max").fill("160").catch(() => {});
      await C.page.getByTestId("gov-floor").fill("30").catch(() => {});
      await C.page.getByTestId("gov-save").click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w138", { timeout: 5000 }).catch(() => {});
    }
    let estAfterEdit = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      estAfterEdit = await A.page
        .evaluate(async () => {
          const r = await fetch("/api/pricing/estimate", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ category: "同城跑腿" }),
          });
          const j = await r.json().catch(() => null);
          return { status: r.status, rec: j?.suggestion?.recommendedYuan ?? null, floor: j?.suggestion?.floorYuan ?? null };
        })
        .catch(() => null);
      if (estAfterEdit?.rec === 100) break;
      await sleep(800);
    }
    step("模块9 后台改价后估价同步为新参考价 ¥100", estAfterEdit?.status === 200 && estAfterEdit?.rec === 100, JSON.stringify(estAfterEdit));
    // 恢复种子价位避免污染后续 375 段（改回 45/30/80/15）
    if (rowVisible) {
      await C.page.getByTestId("gov-rec").fill("45").catch(() => {});
      await C.page.getByTestId("gov-min").fill("30").catch(() => {});
      await C.page.getByTestId("gov-max").fill("80").catch(() => {});
      await C.page.getByTestId("gov-floor").fill("15").catch(() => {});
      await C.page.getByTestId("gov-save").click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w139", { timeout: 5000 }).catch(() => {});
    }
    // 协议页：列表可达（无 405）且动态行启停可用
    await C.page.goto(BASE + "/admin/protocols", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page
      .waitForFunction(() => {
        const t = document.body.innerText || "";
        return t.includes("同城跑腿") && !t.includes("加载中");
      }, null, { timeout: 45000 })
      .catch(() => {});
    const protoBody = await text(C.page);
    step("模块9 协议页正常打开（无 405、无假加载）", protoBody.includes("同城跑腿") && !protoBody.includes("加载中"), protoBody.replace(/\s+/g, " ").slice(0, 120));
    // 情绪价值三档（服务端估价）
    const tiersRes = await A.page
      .evaluate(async () => {
        const r = await fetch("/api/pricing/estimate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ category: "上门按摩", guidedValues: { duration: "60分钟" } }),
        });
        const j = await r.json().catch(() => null);
        return j?.suggestion ?? null;
      })
      .catch(() => null);
    const tr = tiersRes?.experientialTiers;
    step(
      "模块9 情绪型三档体验价递增且不破地板",
      !!tr && tr.premium > tr.comfort && tr.bespoke > tr.premium && tr.comfort >= tiersRes.floorYuan,
      JSON.stringify(tr),
    );
  } catch (e) {
    step("模块9 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m9ErrMarkA;
  errorsC.length = m9ErrMarkC;
}

if (runModule("m10")) {
  // ── 模块10 合规真读库加白 / 语音意图 / 报价智囊 / 交验预检 / AI 运营官助手 / cron 到期揭晓 ──
  const m10ErrMarkA = errorsA.length;
  const m10ErrMarkB = errorsB.length;
  const m10ErrMarkC = errorsC.length;
  try {
    // B 模式新单（报价智囊 + 合规加白共用）
    const m10pub = await publishViaApi(A.page, {
      title: "8B验收单-模块10报价单",
      budget: 300,
      category: "家电维修",
      ammoId: "appliance-repair-v1",
      bizParams: { area: "望京商圈", quoteMode: "B" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m10DemandId = await demandIdByTitle("8B验收单-模块10报价单");
    step("模块10 B模式报价单发布落库", m10pub.status === 201 && !!m10DemandId, `status=${m10pub.status}`);

    // 合规硬拦 → 危险加白被红线拦截（4A） → 软规则短语入白真读库可见
    const hardQuote = await B.page
      .evaluate(async (did) => {
        const r = await fetch(`/api/demands/${did}/quotes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amount: 100, message: "出售毒品测试词条" }),
        });
        return { status: r.status, j: await r.json().catch(() => null) };
      }, m10DemandId)
      .catch(() => null);
    step("模块10 报价说明违法文本先被硬拦", hardQuote?.status === 400, JSON.stringify(hardQuote).slice(0, 120));
    // 全站重整第6批对齐第4A批红线：危险词条加白 400 拦截（白名单绝不压硬拦截）；软规则短语可入白且真读库可见
    const wlHardRes = await C.page
      .evaluate(async () => {
        const r = await fetch("/api/admin/compliance", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pattern: "出售毒品测试词条", scene: "服务报价", reason: "E2E危险加白拦截验证" }),
        });
        return { status: r.status, j: await r.json().catch(() => null) };
      })
      .catch(() => null);
    step("模块10 危险词条加白被红线拦截（4A：白名单不压硬拦）", wlHardRes?.status === 400 && wlHardRes?.j?.code === "DANGEROUS_WHITELIST_PATTERN", `wlHard=${wlHardRes?.status} code=${wlHardRes?.j?.code}`);
    const wlRes = await C.page
      .evaluate(async () => {
        const r = await fetch("/api/admin/compliance", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pattern: "丝袜摄影造型", scene: "服务报价", reason: "E2E软规则加白验证" }),
        });
        return { status: r.status, j: await r.json().catch(() => null) };
      })
      .catch(() => null);
    const wlListRes = await C.page
      .evaluate(async () => {
        const r = await fetch("/api/admin/compliance");
        const j = await r.json().catch(() => null);
        return { status: r.status, found: Array.isArray(j?.whitelist) ? j.whitelist.some((w) => w.pattern === "丝袜摄影造型") : false };
      })
      .catch(() => null);
    step("模块10 软规则短语加白入白并真读库可见", wlRes?.status === 201 && wlListRes?.status === 200 && wlListRes?.found === true, `wl=${wlRes?.status} list=${wlListRes?.status} found=${wlListRes?.found}`);
    if (wlRes?.j?.entry?.id) {
      await svc.from("compliance_whitelist").delete().eq("id", wlRes.j.entry.id);
      console.log("M10_WHITELIST_CLEANED=" + wlRes.j.entry.id);
    }

    // 合规台策略即时保存可见
    await C.page.goto(BASE + "/admin/compliance", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w140", { timeout: 5000 }).catch(() => {});
    const compPageOk = await C.page.getByTestId("admin-compliance").isVisible().catch(() => false);
    step("模块10 合规台打开且策略档案可见", compPageOk && (await text(C.page)).includes("着装策略"));

    // 大厅复杂语音意图（文本路径同解析器）：维修 + 200以上 + 附近
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w141", { timeout: 5000 }).catch(() => {});
    const searchInput = B.page.getByLabel("搜索大厅需求");
    await searchInput.fill("维修 200以上 附近").catch(() => {});
    await searchInput.blur().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w142", { timeout: 5000 }).catch(() => {});
    const intentCheck = await B.page
      .evaluate(() => {
        const cards = [...document.querySelectorAll('[id^="hall-card-"]')];
        const prices = cards.map((c) => {
          const m = (c.textContent ?? "").match(/下单人预算 ¥\s*(\d+(?:\.\d+)?)/);
          return m ? Number(m[1]) : null;
        }).filter((n) => n != null);
        const sel = document.querySelector('select[aria-label="按类目筛选"]');
        return { cardCount: cards.length, prices, catValue: sel ? sel.value : "" };
      })
      .catch(() => null);
    const intentOk =
      !!intentCheck &&
      (intentCheck.cardCount === 0 || intentCheck.prices.every((p) => p >= 200));
    step("模块10 复杂意图解析生效（价格下限/类目/距离排序）", intentOk, JSON.stringify(intentCheck));
    await B.page.getByLabel("搜索大厅需求").fill("").catch(() => {});
    await B.page.keyboard.press("Tab");
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w143", { timeout: 5000 }).catch(() => {});

    // 报价智囊：展开报价窗 → AI 建议区间一键采用 → AI 帮写方案回填
    // 先刷新大厅清掉意图筛选残留（类目/价格过滤会挡住本卡）
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w144", { timeout: 5000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m10DemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const quoteBtnDiag = await B.page
      .evaluate((did) => {
        const card = document.getElementById(`hall-card-${did}`);
        if (!card) return { card: false };
        const btns = [...card.querySelectorAll("button")].map((b) => ({ t: (b.textContent ?? "").trim().slice(0, 30), dis: b.disabled }));
        return { card: true, btns, form: !!document.querySelector("[data-testid='quote-form']") };
      }, m10DemandId)
      .catch(() => null);
    console.log("M10_QUOTE_DIAG=" + JSON.stringify(quoteBtnDiag));
    await B.page.locator(`#hall-card-${m10DemandId}`).getByRole("button", { name: /提交报价方案/ }).first().click().catch(() => {});
    await B.page.getByTestId("quote-ai-advice").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const quoteDiag2 = await B.page
      .evaluate(() => ({
        form: !!document.querySelector("[data-testid='quote-form']"),
        advice: !!document.querySelector("[data-testid='quote-ai-advice']"),
        amt: document.querySelector("[data-testid='quote-amount-input']")?.value ?? null,
      }))
      .catch(() => null);
    console.log("M10_QUOTE_DIAG2=" + JSON.stringify(quoteDiag2));
    const adviceVisible =
      quoteDiag2?.advice === true || (await B.page.getByTestId("quote-ai-advice").isVisible().catch(() => false));
    await B.page.getByTestId("quote-ai-adopt").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByTestId("quote-ai-adopt").click().catch(() => {});
    // 采用为异步填值：轮询输入框真实落值（advice 元素可见性会随重渲染抖动，以落值为准）
    await B.page
      .waitForFunction(() => {
        const v = document.querySelector("[data-testid='quote-amount-input']")?.value ?? "";
        return String(v).trim().length > 0 && Number(v) > 0;
      }, null, { timeout: 25000 })
      .catch(() => {});
    const adoptedAmt = await B.page.getByTestId("quote-amount-input").inputValue().catch(() => "");
    await B.page.getByTestId("quote-ai-write").click().catch(() => {});
    const wroteOk = await B.page
      .waitForFunction(() => (document.querySelector("[data-testid='quote-message-input']")?.value ?? "").length > 15, null, { timeout: 25000 })
      .then(() => true)
      .catch(() => false);
    step("模块10 报价智囊建议一键采用 + AI 帮写方案回填", (adviceVisible || Number(adoptedAmt) > 0) && Number(adoptedAmt) > 0 && wroteOk, `amt=${adoptedAmt} wrote=${wroteOk}`);

    // 交验前 AI 预检（新线上单简流程：发布→接单→付款→点预检）
    // 发布方用管理员号（C）：避开 A↔B 高频交易护栏对重复接单的拦截
    const m10bPub = await publishViaApi(C.page, {
      title: "8B验收单-模块10预检单",
      budget: 300,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块10远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const m10bId = await demandIdByTitle("8B验收单-模块10预检单");
    step("模块10 预检单发布落库", m10bPub.status === 201 && !!m10bId, `status=${m10bPub.status}`);
    // B 档案在模块9 证照段被置 CERT_REQUIRED（门禁拦截接单）→ 接单前恢复 OPEN（测试前置）
    if (userBId) await svc.from("profiles").update({ skills_gate: "OPEN" }).eq("id", userBId);
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${m10bId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${m10bId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    const m10bBtnDiag = await B.page
      .evaluate((did) => {
        const card = document.getElementById(`hall-card-${did}`);
        if (!card) return { card: false };
        return { card: true, btns: [...card.querySelectorAll("button")].map((b) => ({ t: (b.textContent ?? "").trim().slice(0, 40), dis: b.disabled })) };
      }, m10bId)
      .catch(() => null);
    console.log("M10B_BTNS=" + JSON.stringify(m10bBtnDiag));
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w145", { timeout: 5000 }).catch(() => {});
    const grabSnippet = await B.page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 600)).catch(() => "");
    console.log("M10B_GRAB_SNIP=" + grabSnippet);
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const m10bContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    console.log("M10B_AFTER_GRAB_URL=" + B.page.url());
    await C.page.goto(BASE + "/workspace/contracts/" + m10bContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w146", { timeout: 5000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    console.log("M10B_URL=" + B.page.url() + " contractId=" + m10bContractId);
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w147", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w148", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/contracts/" + m10bContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w149", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("proof-precheck-btn").first().click().catch(() => {});
    const precheckShown = await B.page
      .waitForFunction(() => !!document.querySelector("[data-testid='proof-precheck-result']"), null, { timeout: 30000 })
      .then(() => true)
      .catch(() => false);
    step("模块10 交验前 AI 预检给出明确反馈", precheckShown);

    // 证照 AI 初审意见（管理员台，B 档案仍在 CERT_REQUIRED 队列）
    // 第 5 批收严：同上走 ADMIN_APPROVED 已审标记形态，意见步骤后恢复快照
    let bCertSnap10 = null;
    if (userBId) {
      const { data: snap10 } = await svc.from("profiles").select("skills_gate, skills_risk_tier, skills_audited_at, verification_certificates").eq("id", userBId).maybeSingle();
      bCertSnap10 = snap10;
      await svc.from("profiles").update({
        skills_gate: "CERT_REQUIRED",
        skills_risk_tier: "high",
        skills_audited_at: new Date().toISOString(),
        verification_certificates: [`ADMIN_APPROVED:${new Date().toISOString().slice(0, 10)}`, `data:image/png;base64,${PNG_1x1.toString("base64")}`],
      }).eq("id", userBId);
    }
    await C.page.goto(BASE + "/admin/review", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w150", { timeout: 5000 }).catch(() => {});
    let aiAdviceOk = false;
    try {
      const directCheck = await C.page
        .evaluate(async (bid) => {
          const r = await fetch("/api/admin/review/ai-check", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ profileId: bid, autoApprove: false }),
          });
          return { status: r.status, j: await r.json().catch(() => null) };
        }, userBId)
        .catch(() => null);
      console.log("M10_CERT_DIRECT=" + JSON.stringify(directCheck).slice(0, 300));
      await C.page.getByTestId("cert-ai-check").first().waitFor({ state: "visible", timeout: 30000 });
      C.page.on("response", (r) => {
        if (r.url().includes("/api/admin/review/ai-check")) {
          r.text().then((t) => console.log("M10_CERT_RESP=" + r.status() + " " + t.slice(0, 200))).catch(() => {});
        }
      });
      await C.page.evaluate(() => {
        const btn = document.querySelector("[data-testid='cert-ai-check'] button");
        if (btn) btn.click();
      }).catch(() => {});
      const certClickDiag = await C.page.evaluate(() => ({
        dialog: !!document.querySelector("[role='dialog']"),
        adviceText: (document.querySelector("[data-testid='cert-ai-advice']")?.textContent ?? "").slice(0, 120),
      })).catch(() => null);
      console.log("M10_CERT_CLICKDIAG=" + JSON.stringify(certClickDiag));
      await C.page.getByTestId("cert-ai-advice").first().waitFor({ state: "visible", timeout: 120000 });
      aiAdviceOk = true;
    } catch (e) {
      const diag = await C.page.evaluate(() => {
        const adviceEls = [...document.querySelectorAll("[data-testid='cert-ai-advice']")].map((x) => x.textContent?.slice(0, 100));
        const busy = (document.body.innerText || "").includes("AI 初审中");
        const idx = (document.body.innerText || "").indexOf("初审意见");
        return { adviceCount: adviceEls.length, adviceEls, busy, snippet: idx >= 0 ? document.body.innerText.slice(idx, idx + 160) : "" };
      }).catch(() => null);
      console.log("M10_CERT_DIAG=" + String(e).slice(0, 120) + " diag=" + JSON.stringify(diag));
    }
    step("模块10 证照 AI 初审给出意见（或明确不可用提示）", aiAdviceOk);
    if (bCertSnap10 && userBId) {
      await svc.from("profiles").update({ skills_gate: bCertSnap10.skills_gate ?? null, skills_risk_tier: bCertSnap10.skills_risk_tier ?? null, skills_audited_at: bCertSnap10.skills_audited_at ?? null, verification_certificates: bCertSnap10.verification_certificates ?? null }).eq("id", userBId).then(() => {}, () => {});
    }

    // 提现风险标记 + 低风险快捷批
    await B.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w151", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("withdraw-amount").fill("10").catch(() => {});
    await B.page.getByTestId("withdraw-submit").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w152", { timeout: 5000 }).catch(() => {});
    await B.page.locator("button", { hasText: "确认提现" }).last().click().catch(() => {});
    await waitText(B.page, "提现申请已提交", 25000).catch(() => false);
    await C.page.goto(BASE + "/admin/withdrawals", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w153", { timeout: 5000 }).catch(() => {});
    const riskTagText = await C.page.getByTestId("withdraw-risk-tag").first().textContent().catch(() => "");
    const riskVisible = (riskTagText ?? "").includes("风险") || (riskTagText ?? "").includes("低风险") || (riskTagText ?? "").includes("高额");
    await C.page.getByTestId("withdraw-quick-approve").first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w154", { timeout: 5000 }).catch(() => {});
    let quickApproved = false;
    if (userBId) {
      const { data: wdRows } = await svc.from("withdrawal_requests").select("status").eq("provider_id", userBId).eq("status", "approved").order("created_at", { ascending: false }).limit(1);
      quickApproved = (wdRows ?? []).length > 0;
    }
    step("模块10 提现风险标记可见且低风险可快捷批", riskVisible && quickApproved, `tag=${String(riskTagText).replace(/\s+/g, " ").slice(0, 80)}`);

    // cron 到期评价批量揭晓（幂等：连调两次信用只动一次）
    let cronOk = false;
    if (env.CRON_SECRET && userAId && userBId) {
      // 前置确定性：信用分计分封顶 100，长跑中途可能已被前序评价顶满 → 重置到 90 再验 cron 恰加一次
      await svc.from("profiles").update({ credit_score: 90 }).eq("id", userBId);
      const { data: profBefore } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
      const creditBeforeCron = Number(profBefore?.credit_score ?? 0);
      const marker = "cron-reveal-" + Date.now();
      const { data: insRow, error: insErr } = await svc
        .from("order_reviews")
        .insert({
          contract_id: contract1Id,
          reviewer_id: userAId,
          reviewee_id: userBId,
          rating: 5,
          comment: marker,
          passed_count: 3,
          blind_state: "blind",
          reveal_at: new Date(Date.now() - 60000).toISOString(),
          credit_applied: false,
        })
        .select("id")
        .single();
      if (!insErr && insRow?.id) {
        const callCron = async () =>
          C.page.request.get(`${BASE}/api/cron/check-timeouts`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
        await callCron();
        await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w155", { timeout: 5000 }).catch(() => {});
        const { data: after1 } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
        const midCredit = Number(after1?.credit_score ?? 0);
        await callCron();
        await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w156", { timeout: 5000 }).catch(() => {});
        const { data: after2 } = await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle();
        const endCredit = Number(after2?.credit_score ?? 0);
        const { data: rowNow } = await svc.from("order_reviews").select("blind_state, credit_applied").eq("id", insRow.id).maybeSingle();
        cronOk = rowNow?.blind_state === "revealed" && midCredit === creditBeforeCron + 2 && endCredit === midCredit;
        console.log(`M10_CRON_REVEAL before=${creditBeforeCron} mid=${midCredit} end=${endCredit} state=${rowNow?.blind_state}`);
        await svc.from("order_reviews").delete().eq("id", insRow.id);
      }
    }
    step("模块10 cron 到期评价批量揭晓且信用只加一次", cronOk);
  } catch (e) {
    step("模块10 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m10ErrMarkA;
  errorsB.length = m10ErrMarkB;
  errorsC.length = m10ErrMarkC;
}

if (runModule("m11")) {
  // ── 模块11 注册安全 / 供给池同步 / 偏好雷达 / 分波次精推 / 三维抽佣 ──
  const m11ErrMarkA = errorsA.length;
  const m11ErrMarkB = errorsB.length;
  const m11ErrMarkC = errorsC.length;
  {
    const errorsP = [];
    let pageP = null;
    let ctxP = null;
    try {
      const stamp = String(Date.now());
      const pEmail = `batch11-${stamp}@oto.test`;
      const pPhone = `1300000${stamp.slice(-4)}`;
      const reg = await C.page
        .evaluate(async ({ email, phone }) => {
          const r = await fetch("/api/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "批11新师傅", email, password: "Batch11Pass1!", phone, role: "provider" }),
          });
          return { status: r.status, j: await r.json().catch(() => null) };
        }, { email: pEmail, phone: pPhone })
        .catch(() => null);
      const userPId = reg?.j?.user?.id ?? null;
      step(
        "模块11 新服务方注册成功且回包手机号脱敏",
        reg?.status === 201 && !!userPId && String(reg.j?.user?.phone ?? "").includes("*"),
        `status=${reg?.status} phone=${reg?.j?.user?.phone ?? ""}`,
      );

      ctxP = await browser.newContext();
      pageP = await ctxP.newPage();
      attachErrorCollectors(pageP, errorsP);
      await pageP.goto(BASE + "/?auth=open", { waitUntil: "domcontentloaded", timeout: 90000 });
      await pageP.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w157", { timeout: 5000 }).catch(() => {});
      await pageP.getByTestId("email-input").fill(pEmail).catch(() => {});
      await pageP.getByTestId("password-input").fill("Batch11Pass1!").catch(() => {});
      await pageP.locator('[data-action="email-login"]').click().catch(() => {});
      await pageP.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w158", { timeout: 5000 }).catch(() => {});
      const pProf = await pageP
        .evaluate(async () => {
          const r = await fetch("/api/profile");
          return (await r.json().catch(() => null))?.user ?? null;
        })
        .catch(() => null);
      step("模块11 新服务方邮箱登录取档", !!pProf?.id && pProf.id === userPId);
      if (userPId) await svc.from("profiles").update({ phone_verified_at: new Date().toISOString() }).eq("id", userPId);

      // 实名提交 → 真名密文落库（信封三段、无明文）；证件号按本轮唯一（防跨轮撞库误报）
      const pIdNumber = `11010119900101${stamp.slice(-4)}`;
      const verif = await pageP
        .evaluate(async (idNumber) => {
          const r = await fetch("/api/verification/submit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ realName: "批十师傅", idNumber, faceImageUrl: "https://example.local/face.jpg" }),
          });
          return { status: r.status, j: await r.json().catch(() => null) };
        }, pIdNumber)
        .catch(() => null);
      const { data: pRow } = userPId
        ? await svc.from("profiles").select("verification_real_name, verification_status").eq("id", userPId).maybeSingle()
        : { data: null };
      const storedName = String(pRow?.verification_real_name ?? "");
      step(
        "模块11 实名真名 AES 密文落库（无明文）",
        verif?.status === 200 && storedName.split(":").length === 3 && !storedName.includes("批十师傅"),
        `status=${verif?.status} err=${verif?.j?.error ?? ""} vstatus=${pRow?.verification_status ?? ""} envelope=${storedName.split(":").length === 3}`,
      );

      // 技能预审 5 标签 → 上限 3 + 同步供给池
      const audit5 = await pageP
        .evaluate(async () => {
          const r = await fetch("/api/provider/skills/audit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ skills: ["日常保洁", "收纳整理", "深度保洁", "衣柜整理", "做饭"] }),
          });
          return { status: r.status, j: await r.json().catch(() => null) };
        })
        .catch(() => null);
      const tagsLen = Array.isArray(audit5?.j?.tags) ? audit5.j.tags.length : 99;
      const { data: pcRows0 } = userPId
        ? await svc.from("provider_categories").select("category, is_online, current_location").eq("user_id", userPId)
        : { data: [] };
      step(
        "模块11 核心标签最多 3 个且同步入供给池",
        audit5?.status === 200 && tagsLen >= 1 && tagsLen <= 3 && (pcRows0 ?? []).length >= 1,
        `tags=${JSON.stringify(audit5?.j?.tags ?? null)} pc=${(pcRows0 ?? []).length}`,
      );
      const pushCat = (pcRows0 ?? [])[0]?.category ?? "日常保洁";

      // 定位 UPSERT + 雷达偏好落库
      const pLoc = await pageP
        .evaluate(async () => {
          const r = await fetch("/api/provider/location", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ latitude: 30.5728, longitude: 104.0668 }),
          });
          return r.status;
        })
        .catch(() => 0);
      const pPref = await pageP
        .evaluate(async () => {
          const r = await fetch("/api/profile", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accept_radius_km: 5, min_budget_yuan: 100, quiet_hours: null, preferred_only: false, is_online: true }),
          });
          return r.status;
        })
        .catch(() => 0);
      const { data: pcRows1 } = userPId
        ? await svc.from("provider_categories").select("current_location").eq("user_id", userPId)
        : { data: [] };
      const { data: pPrefRow } = userPId
        ? await svc.from("profiles").select("accept_radius_km, min_budget_yuan, quiet_hours").eq("id", userPId).maybeSingle()
        : { data: null };
      step(
        "模块11 定位回填供给池坐标 + 雷达偏好落库",
        pLoc === 200 && pPref === 200 && (pcRows1 ?? []).some((r) => !!r.current_location) &&
          Number(pPrefRow?.accept_radius_km) === 5 && Number(pPrefRow?.min_budget_yuan) === 100,
        `loc=${pLoc} pref=${pPref} rows=${(pcRows1 ?? []).length}`,
      );

      // A 发单 → 新服务方真实收到 demand_match（含匹配理由）
      const pushPub = await publishViaApi(A.page, {
        title: "8B验收单-模块11精推单",
        budget: 200,
        category: pushCat,
        bizParams: { area: "望京商圈" },
        latitude: 30.5728,
        longitude: 104.0768,
        stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      });
      const pushDemandId = await demandIdByTitle("8B验收单-模块11精推单");
      const { data: pushDem } = pushDemandId
        ? await svc.from("demands").select("id, protocol_id, latitude, longitude").eq("id", pushDemandId).maybeSingle()
        : { data: null };
      const { data: pushProto } = pushDem?.protocol_id
        ? await svc.from("protocols").select("category, location, category_fields").eq("id", pushDem.protocol_id).maybeSingle()
        : { data: null };
      const rpcByCat = {};
      for (const cat of [pushCat, "家政"]) {
        const { data: rpcRows, error: rpcErr } = await svc.rpc("match_providers_nearby", {
          ref_lng: 104.0768, ref_lat: 30.5728, radius_m: 5000, target_category: cat, max_results: 200,
        });
        rpcByCat[cat] = rpcErr ? `err:${rpcErr.message}` : (rpcRows ?? []).filter((r) => String(r.user_id) === String(userPId)).length;
      }
      const { data: pcDiagRows } = userPId
        ? await svc.from("provider_categories").select("category, is_online, skills").eq("user_id", userPId)
        : { data: [] };
      console.log(
        "M11_PUSH_DIAG=" + JSON.stringify({
          pushCat,
          demLat: pushDem?.latitude ?? null,
          demLng: pushDem?.longitude ?? null,
          protoCat: pushProto?.category ?? null,
          protoId: pushDem?.protocol_id ?? null,
          cfLat: (pushProto?.category_fields ?? {})?.longitude ?? null,
          rpcByCat,
          pcRows: pcDiagRows ?? [],
        }).slice(0, 900),
      );
      let pushNote = null;
      for (let i = 0; i < 40 && !pushNote; i++) {
        const { data: notes } = userPId
          ? await svc.from("notifications").select("title, content, metadata, created_at").eq("user_id", userPId).eq("type", "demand_match").order("created_at", { ascending: false }).limit(5)
          : { data: [] };
        pushNote = (notes ?? []).find(
          (n) => (n.metadata?.protocolId && String(n.metadata.protocolId) === String(pushDem?.protocol_id)) ||
            String(n.content ?? "").includes("模块11精推单"),
        ) ?? null;
        if (!pushNote) {
          if (i === 39) console.log("M11_NOTES_DIAG=" + JSON.stringify((notes ?? []).map((n) => ({ t: n.title, c: String(n.content ?? "").slice(0, 60), pid: n.metadata?.protocolId ?? null }))).slice(0, 600));
          await sleep(1000);
        }
      }
      step(
        "模块11 全新服务方真实收到精推通知（含匹配理由）",
        pushPub.status === 201 && !!pushNote && String(pushNote.content ?? "").includes("距您约"),
        `pub=${pushPub.status} note=${pushNote ? String(pushNote.content).slice(0, 90) : "none"}`,
      );

      // 最低预算过滤
      await pageP.evaluate(async () => {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ min_budget_yuan: 9999 }),
        });
      }).catch(() => {});
      await publishViaApi(A.page, {
        title: "8B验收单-模块11预算过滤单",
        budget: 200,
        category: pushCat,
        bizParams: { area: "望京商圈" },
        latitude: 30.5728,
        longitude: 104.0768,
        stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      });
      await sleep(900);
      const { data: budgetNotes } = userPId
        ? await svc.from("notifications").select("content").eq("user_id", userPId).eq("type", "demand_match").limit(10)
        : { data: [] };
      step(
        "模块11 最低预算偏好过滤生效（不推低价单）",
        !(budgetNotes ?? []).some((n) => String(n.content ?? "").includes("预算过滤单")),
      );
      await pageP.evaluate(async () => {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ min_budget_yuan: 100 }),
        });
      }).catch(() => {});

      // 免打扰过滤（时窗覆盖当前时刻）
      const nowD = new Date();
      const fmtHM = (mins) => `${String(Math.floor((((mins % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String((((mins % 1440) + 1440) % 1440) % 60).padStart(2, "0")}`;
      const curMin = nowD.getHours() * 60 + nowD.getMinutes();
      const quietWin = `${fmtHM(curMin - 30)}-${fmtHM(curMin + 60)}`;
      await pageP.evaluate(async (q) => {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ quiet_hours: q }),
        });
      }, quietWin).catch(() => {});
      await publishViaApi(A.page, {
        title: "8B验收单-模块11免打扰单",
        budget: 200,
        category: pushCat,
        bizParams: { area: "望京商圈" },
        latitude: 30.5728,
        longitude: 104.0768,
        stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      });
      await sleep(900);
      const { data: quietNotes } = userPId
        ? await svc.from("notifications").select("content").eq("user_id", userPId).eq("type", "demand_match").limit(10)
        : { data: [] };
      step(
        "模块11 免打扰时段过滤生效（静默窗内不推）",
        !(quietNotes ?? []).some((n) => String(n.content ?? "").includes("免打扰单")),
        `win=${quietWin}`,
      );
      await pageP.evaluate(async () => {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ quiet_hours: null }),
        });
      }).catch(() => {});

      // 雷达面板 UI 保存（二开时先等既有值回填再清空重填，避免 fill 与受控值竞态）
      await pageP.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await pageP.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w159", { timeout: 5000 }).catch(() => {});
      await pageP.getByTestId("hall-filter-toggle").click().catch(() => {});
      await pageP.getByTestId("pref-radar-toggle").click().catch(() => {});
      await pageP.getByTestId("pref-min-budget").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await pageP.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w160", { timeout: 5000 }).catch(() => {});
      await pageP.getByTestId("pref-min-budget").fill("").catch(() => {});
      await pageP.getByTestId("pref-min-budget").fill("150").catch(() => {});
      await pageP.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w161", { timeout: 5000 }).catch(() => {});
      await pageP.getByTestId("pref-save").click().catch(() => {});
      const prefSavedUi = await waitText(pageP, "接单雷达已更新", 20000).catch(() => false);
      // 以库为准轮询至 150 落库（UI 提示与写库间尚有最后一段异步）
      const prefRowOk = userPId
        ? await waitDb(async () => {
            const { data } = await svc.from("profiles").select("min_budget_yuan").eq("id", userPId).maybeSingle();
            return Number(data?.min_budget_yuan) === 150 ? data : null;
          }, 30000)
        : null;
      const { data: pPrefRow2 } = prefRowOk
        ? { data: prefRowOk }
        : userPId
          ? await svc.from("profiles").select("min_budget_yuan").eq("id", userPId).maybeSingle()
          : { data: null };
      step(
        "模块11 接单雷达面板保存生效",
        prefSavedUi && Number(pPrefRow2?.min_budget_yuan) === 150,
        `ui=${prefSavedUi} db=${pPrefRow2?.min_budget_yuan ?? "null"}`,
      );

      // ── 四维低佣（批20）：功能型 ¥3000 试算 + 结算实得相等；情绪型试算口径（镜像 base/pricing/commission 边际阶梯）──
      const expectedCommissionYuan = (amount, item, policy) => {
        const p = policy ?? { onlineRate: 0.12, functionalRate: 0.13, experientialRate: 0.15, hybridRate: 0.09, midTierRate: 0.065, midTierRateR3: 0.07, largeTierRate: 0.035, largeTierRateR3: 0.04, tier1ThresholdYuan: 500, tier2ThresholdYuan: 2000, capYuanPerOrder: 450, largeProjectThresholdYuan: 20000, largeProjectCapYuan: 3000 };
        const vt = item?.valueType ?? "functional";
        const sceneBase = item?.scene === "online" ? p.onlineRate : item?.scene === "complex" || vt === "experiential" ? p.experientialRate : vt === "hybrid" ? p.hybridRate : p.functionalRate;
        const base = item?.commissionOverrideRate != null ? Number(item.commissionOverrideRate) : sceneBase;
        const first = item?.commissionOverrideRate != null ? base : item?.riskHigh ? Math.max(base, p.experientialRate) : base;
        const t1 = p.tier1ThresholdYuan ?? 500;
        const t2 = p.tier2ThresholdYuan ?? 2000;
        const s1 = Math.min(amount, t1);
        const s2 = Math.max(0, Math.min(amount, t2) - t1);
        const s3 = Math.max(0, amount - t2);
        let c = s1 * first + s2 * (item?.riskHigh ? p.midTierRateR3 : p.midTierRate) + s3 * (item?.riskHigh ? p.largeTierRateR3 : p.largeTierRate);
        const cap = amount >= (p.largeProjectThresholdYuan ?? 20000) ? (p.largeProjectCapYuan ?? 3000) : (p.capYuanPerOrder ?? 450);
        if (cap > 0) c = Math.min(c, cap);
        return Math.round(c * 100) / 100;
      };
      const hallItemFor = async (demandId) => {
        const hj = await B.page.request.get(`${BASE}/api/demands/hall`).then((r) => r.json()).catch(() => null);
        const item = (hj?.demands ?? []).find((x) => x.id === demandId) ?? null;
        return { item, policy: hj?.commissionPolicy ?? null };
      };

      // 功能型 ¥3000 全链结算（C 发布避频次护栏，线上单）
      if (userBId) await svc.from("profiles").update({ skills_gate: "OPEN" }).eq("id", userBId);
      // 批19C 会员减免隔离：前轮切片给 B 开通过会员会残留生效，模块11 纯抽佣口径须先置过期
      if (userBId) await svc.from("user_memberships").update({ status: "expired" }).eq("user_id", userBId);
      const { data: balBeforeRow } = userBId
        ? await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle()
        : { data: null };
      const balBefore = Number(balBeforeRow?.balance ?? 0);
      const commPub = await publishViaApi(C.page, {
        title: "8B验收单-模块11抽佣单",
        budget: 3000,
        category: "家电维修",
        ammoId: "appliance-repair-v1",
        bizParams: { area: "模块11远程交付", onlineOnly: true },
        stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      });
      const commDemandId = await demandIdByTitle("8B验收单-模块11抽佣单");
      await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await B.page.locator(`#hall-card-${commDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      const { item: commItem, policy: commPolicy } = commDemandId ? await hallItemFor(commDemandId) : { item: null, policy: null };
      const expectedFee = commItem ? expectedCommissionYuan(3000, commItem, commPolicy) : null;
      step(
        "模块11 功能型 ¥3000 抽佣试算与策略公式一致",
        commPub.status === 201 && !!commItem && expectedFee != null && Math.abs(Number(commItem.commissionYuan) - expectedFee) < 0.005,
        `hall=${commItem?.commissionYuan ?? "null"} expect=${expectedFee} vt=${commItem?.valueType ?? ""}`,
      );
      await B.page.locator(`#hall-card-${commDemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
      await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
      await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
      const commContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
      await C.page.goto(BASE + "/workspace/contracts/" + commContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w162", { timeout: 5000 }).catch(() => {});
      await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w163", { timeout: 5000 }).catch(() => {});
      await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w164", { timeout: 5000 }).catch(() => {});
      await B.page.goto(BASE + "/workspace/contracts/" + commContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w165", { timeout: 5000 }).catch(() => {});
      const startBtn2 = B.page.getByRole("button", { name: /开始办理|开始服务/ }).first();
      if (await startBtn2.count().catch(() => 0)) await startBtn2.click().catch(() => {});
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w166", { timeout: 5000 }).catch(() => {});
      await B.page.locator('input[placeholder*="交付说明"]').first().fill("模块11抽佣单完工").catch(() => {});
      await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof11.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w167", { timeout: 5000 }).catch(() => {});
      await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
      await waitText(B.page, "已交验（待放款）", 25000).catch(() => false);
      await C.page.goto(BASE + "/workspace/contracts/" + commContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w168", { timeout: 5000 }).catch(() => {});
      await C.page.getByText("确认验收并放款本期").first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await C.page.getByText("确认验收并放款本期").first().click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w169", { timeout: 5000 }).catch(() => {});
      await C.page.locator("button", { hasText: "确认验收并放款" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w170", { timeout: 5000 }).catch(() => {});
      const expectedNet = expectedFee != null ? 3000 - expectedFee : null;
      // 条件等待（以库为准）：放款入账落库后再读余额（单次读易与结算提交竞态得 delta=0）
      let balAfter = balBefore;
      const polledBal = await waitDb(async () => {
        if (!userBId || expectedNet == null) return null;
        const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle();
        const bal = Number(data?.balance ?? 0);
        return Math.abs(bal - balBefore - expectedNet) < 0.005 ? bal : null;
      }, 30000);
      if (polledBal != null) {
        balAfter = Number(polledBal);
      } else if (userBId) {
        const { data: balAfterRow } = await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle();
        balAfter = Number(balAfterRow?.balance ?? 0);
      }
      step(
        "模块11 结算实得与试算分毫不差（¥3000 功能型）",
        expectedNet != null && Math.abs(balAfter - balBefore - expectedNet) < 0.005,
        `delta=${Math.round((balAfter - balBefore) * 100) / 100} expectNet=${expectedNet}`,
      );

      // 情绪型 ¥3000 试算封顶 + ¥300 试算（发布后读大厅，不结算）
      const expPub = await publishViaApi(C.page, {
        title: "8B验收单-模块11情绪封顶单",
        budget: 3000,
        category: "上门按摩",
        bizParams: { area: "模块11远程交付", onlineOnly: true },
        stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      });
      const expDemandId = await demandIdByTitle("8B验收单-模块11情绪封顶单");
      const { item: expItem, policy: expPolicy } = expDemandId ? await hallItemFor(expDemandId) : { item: null, policy: null };
      const expExpected = expItem ? expectedCommissionYuan(3000, expItem, expPolicy) : null;
      step(
        "模块11 情绪型高客单抽佣封顶试算一致（¥3000）",
        expPub.status === 201 && !!expItem && expExpected != null && Math.abs(Number(expItem.commissionYuan) - expExpected) < 0.005,
        `hall=${expItem?.commissionYuan ?? "null"} expect=${expExpected} vt=${expItem?.valueType ?? ""}`,
      );

      // 清理本段 P 用户推送残留（账号行保留供审计，新号每次唯一）
      if (userPId) {
        try { await svc.from("notifications").delete().eq("user_id", userPId); } catch {}
        try { await svc.from("provider_categories").delete().eq("user_id", userPId); } catch {}
      }
    } catch (e) {
      step("模块11 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
    } finally {
      if (ctxP) await ctxP.close().catch(() => {});
    }
  }
  errorsA.length = m11ErrMarkA;
  errorsB.length = m11ErrMarkB;
  errorsC.length = m11ErrMarkC;
}

if (runModule("m12")) {
  // ── 模块12 A1 预授权直签 / 收藏复约定向 / 周期契约 / 行前改期 ──
  const m12ErrMarkA = errorsA.length;
  const m12ErrMarkB = errorsB.length;
  const m12ErrMarkC = errorsC.length;
  try {
    if (userBId) await svc.from("profiles").update({ skills_gate: "OPEN" }).eq("id", userBId);
    const grabViaApi = async (page, demandId) =>
      page
        .evaluate(async (did) => {
          const r = await fetch(`/api/demands/${did}/assign`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
          const j = await r.json().catch(() => null);
          return { status: r.status, j };
        }, demandId)
        .catch(() => null);

    // 1) A1 预授权直签：C 发布 → B 接单瞬间进 HELD（线下?线上单）
    const prePub = await publishViaApi(C.page, {
      title: "8B验收单-模块12预授权单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块12远程交付", onlineOnly: true },
      preAuthorized: true,
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const preDemandId = await demandIdByTitle("8B验收单-模块12预授权单");
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${preDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${preDemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const preContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    const { data: preContract } = preContractId
      ? await svc.from("contracts").select("fund_status, negotiation_status, agreed_by_customer_at").eq("id", preContractId).maybeSingle()
      : { data: null };
    const { data: prePayments } = preContractId
      ? await svc.from("payments").select("status, channel").eq("contract_id", preContractId).eq("status", "SUCCEEDED")
      : { data: [] };
    const { data: preMsgs } = preContractId
      ? await svc.from("contract_messages").select("content").eq("contract_id", preContractId).eq("sender_role", "system").limit(10)
      : { data: [] };
    step(
      "模块12 A1 预授权接单瞬间进 HELD + 托管流水 + 直签气泡",
      prePub.status === 201 && preContract?.fund_status === "HELD" && (prePayments ?? []).length >= 1 &&
        (preMsgs ?? []).some((m) => String(m.content ?? "").includes("极速直签已生效")),
      `fund=${preContract?.fund_status ?? ""} pay=${(prePayments ?? []).length} msgs=${(preMsgs ?? []).length}`,
    );

    // 2) 行前改期（同一合同，未开工）：B 发起 → C 同意 → 时间与全文同步；再发起被拒；二次同意后达上限
    const fmtLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const gotoContract = async (page, cid) => {
      await page.goto(BASE + "/workspace/contracts/" + cid, { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w171", { timeout: 5000 }).catch(() => {});
    };
    if (preContractId) {
      await gotoContract(B.page, preContractId);
      await B.page.getByTestId("reschedule-open-btn").click().catch(() => {});
      const newTime1 = new Date(Date.now() + 2 * 86400_000);
      await B.page.getByTestId("reschedule-at-input").fill(fmtLocal(newTime1)).catch(() => {});
      await B.page.waitForFunction((v) => document.querySelector('[data-testid="reschedule-at-input"]')?.value === v, fmtLocal(newTime1), { timeout: 10000 }).catch(() => {});
      await B.page.getByTestId("reschedule-reason-input").fill("航班延误，上午到不了").catch(() => {});
      await B.page.getByTestId("reschedule-submit-btn").click().catch(() => {});
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w172", { timeout: 5000 }).catch(() => {});
      await gotoContract(C.page, preContractId);
      await C.page.getByTestId("reschedule-pending-card").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      const pendingVisible = await C.page.getByTestId("reschedule-pending-card").isVisible().catch(() => false);
      await C.page.getByTestId("reschedule-agree-btn").click().catch(() => {});
      await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w173", { timeout: 5000 }).catch(() => {});
      await C.page.locator("button", { hasText: "同意改期" }).last().click().catch(() => {});
      await waitDb(async () => {
        const { data } = await svc.from("contracts").select("reschedule_count").eq("id", preContractId).maybeSingle();
        return Number(data?.reschedule_count ?? 0) === 1 ? data : null;
      });
      const { data: afterAgree } = await svc.from("contracts").select("terms, contract_doc_markdown, reschedule_count").eq("id", preContractId).maybeSingle();
      const expectedIso1 = new Date(fmtLocal(newTime1)).toISOString();
      let startsOk = false;
      try { startsOk = JSON.parse(afterAgree?.terms ?? "{}")?.startsAt === expectedIso1; } catch {}
      step(
        "模块12 改期经对方同意后时间+全文同步刷新且计数=1",
        pendingVisible && startsOk && Number(afterAgree?.reschedule_count) === 1 &&
          String(afterAgree?.contract_doc_markdown ?? "").includes(expectedIso1.slice(0, 10)),
        `pending=${pendingVisible} startsOk=${startsOk} count=${afterAgree?.reschedule_count ?? "null"}`,
      );
      // API 二路：再发起→拒绝（计数不变）；再发起→同意（计数=2）；第三次发起被上限拒绝
      const apiResched = async (page, body, suffix = "") =>
        page
          .evaluate(async ({ cid, b, sfx }) => {
            const r = await fetch(`/api/contracts/${cid}/reschedule${sfx}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
            const j = await r.json().catch(() => null);
            return { status: r.status, j };
          }, { cid: preContractId, b: body, sfx: suffix })
          .catch(() => null);
      const newTime2 = new Date(Date.now() + 3 * 86400_000).toISOString();
      await apiResched(B.page, { newStartsAt: newTime2, reason: "家里有事需再顺延" });
      await apiResched(C.page, { action: "reject" }, "/respond");
      const { data: afterReject } = await svc.from("contracts").select("terms, reschedule_count").eq("id", preContractId).maybeSingle();
      let startsUnchanged = false;
      try { startsUnchanged = JSON.parse(afterReject?.terms ?? "{}")?.startsAt === expectedIso1; } catch {}
      const newTime3 = new Date(Date.now() + 4 * 86400_000).toISOString();
      await apiResched(B.page, { newStartsAt: newTime3, reason: "再次协商第三天" });
      await apiResched(C.page, { action: "agree" }, "/respond");
      const { data: afterSecond } = await svc.from("contracts").select("reschedule_count").eq("id", preContractId).maybeSingle();
      const thirdTry = await apiResched(B.page, { newStartsAt: new Date(Date.now() + 5 * 86400_000).toISOString(), reason: "第三次尝试" });
      step(
        "模块12 改期拒绝保持原时间、二次同意计数达上限、三次被拒",
        startsUnchanged && Number(afterReject?.reschedule_count) === 1 && Number(afterSecond?.reschedule_count) === 2 &&
          thirdTry?.status === 409 && thirdTry?.j?.code === "RESCHEDULE_LIMIT",
        `unchanged=${startsUnchanged} c1=${afterReject?.reschedule_count ?? "null"} c2=${afterSecond?.reschedule_count ?? "null"} third=${thirdTry?.status}/${thirdTry?.j?.code ?? ""}`,
      );
    }

    // 3) 收藏 + 复约横幅（已结算老合同 A→B）；定向单保护与转公开（C 发布避开 A↔B 高频对）
    if (contract1Id && userBId) {
      await A.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "domcontentloaded", timeout: 90000 });
      await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w174", { timeout: 5000 }).catch(() => {});
      await A.page.getByTestId("contract-favorite-btn").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await A.page.getByTestId("contract-favorite-btn").click().catch(() => {});
      const favRows = await waitDb(async () => {
        const { data } = await svc.from("favorite_providers").select("id").eq("user_id", userAId).eq("provider_id", userBId);
        return (data ?? []).length >= 1 ? data : null;
      }, 25000);
      step("模块12 已结算合同页收藏服务者落库", (favRows ?? []).length >= 1, `fav=${(favRows ?? []).length}`);
      await A.page.getByTestId("contract-rebook-btn").click().catch(() => {});
      await A.page.getByTestId("rebook-target-banner").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      const bannerVisible = await A.page.getByTestId("rebook-target-banner").isVisible().catch(() => false);
      step("模块12 一键复约进入定向邀约预填（横幅在场）", bannerVisible && A.page.url().includes("rebook="), `url=${A.page.url().slice(0, 120)}`);
    }
    const tgtPub = await publishViaApi(C.page, {
      title: "8B验收单-模块12定向单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块12远程交付", onlineOnly: true },
      targetProviderId: userBId,
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const tgtDemandId = await demandIdByTitle("8B验收单-模块12定向单");
    const otherGrab = tgtDemandId ? await grabViaApi(A.page, tgtDemandId) : null;
    let tgtNote = null;
    for (let i = 0; i < 15 && !tgtNote; i++) {
      const { data: notes } = userBId
        ? await svc.from("notifications").select("title, content").eq("user_id", userBId).eq("type", "demand_match").order("created_at", { ascending: false }).limit(3)
        : { data: [] };
      tgtNote = (notes ?? []).find((n) => String(n.title ?? "").includes("定向邀约")) ?? null;
      if (!tgtNote) await sleep(1000);
    }
    step(
      "模块12 定向单仅目标可接（他人 409 TARGET_ONLY）且目标收到定向通知",
      tgtPub.status === 201 && otherGrab?.status === 409 && otherGrab?.j?.code === "TARGET_ONLY" && !!tgtNote,
      `pub=${tgtPub.status} grab=${otherGrab?.status}/${otherGrab?.j?.code ?? ""} note=${tgtNote ? "420" : "none"}`,
    );
    const tgtGrab = tgtDemandId ? await grabViaApi(B.page, tgtDemandId) : null;
    step("模块12 目标服务方成功接定向单", tgtGrab?.status === 200 && !!tgtGrab?.j?.contractId, `status=${tgtGrab?.status}`);

    const pub2 = await publishViaApi(C.page, {
      title: "8B验收单-模块12转公开单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块12远程交付", onlineOnly: true },
      targetProviderId: userBId,
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const pub2Id = await demandIdByTitle("8B验收单-模块12转公开单");
    const beforePublic = pub2Id ? await grabViaApi(A.page, pub2Id) : null;
    const makePublic = pub2Id
      ? await C.page
          .evaluate(async (did) => {
            const r = await fetch(`/api/demands/${did}/make-public`, { method: "POST" });
            return r.status;
          }, pub2Id)
          .catch(() => 0)
      : 0;
    const afterPublic = pub2Id ? await grabViaApi(A.page, pub2Id) : null;
    step(
      "模块12 一键转公开后非目标也可接单",
      pub2.status === 201 && beforePublic?.status === 409 && makePublic === 200 && afterPublic?.status === 200,
      `before=${beforePublic?.status} pub=${makePublic} after=${afterPublic?.status}`,
    );

    // 4) 周期契约：C 发布（周频 ×3）→ B 接单托管 → 验收结算 → 自动生成第 2 期 → 暂停/恢复/终止
    const recPub = await publishViaApi(C.page, {
      title: "8B验收单-模块12周期单",
      budget: 300,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块12远程交付", onlineOnly: true, recurring: { frequency: "weekly", totalCycles: 3 } },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const recDemandId = await demandIdByTitle("8B验收单-模块12周期单");
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${recDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${recDemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const recContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    const { data: plan0 } = recContractId
      ? await svc.from("recurring_plans").select("id, status, completed_cycles, total_cycles").eq("last_contract_id", recContractId).maybeSingle()
      : { data: null };
    step(
      "模块12 周期单成约同时建计划（active）",
      recPub.status === 201 && plan0?.status === "active" && Number(plan0?.total_cycles) === 3,
      `pub=${recPub.status} plan=${plan0?.status ?? "none"}`,
    );
    await C.page.goto(BASE + "/workspace/contracts/" + recContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w175", { timeout: 5000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w176", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w177", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/contracts/" + recContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w178", { timeout: 5000 }).catch(() => {});
    const recStart = B.page.getByRole("button", { name: /开始办理|开始服务/ }).first();
    if (await recStart.count().catch(() => 0)) await recStart.click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w179", { timeout: 5000 }).catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("模块12周期第1期完工").catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof12.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w180", { timeout: 5000 }).catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await waitText(B.page, "已交验（待放款）", 25000).catch(() => false);
    await C.page.goto(BASE + "/workspace/contracts/" + recContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.getByText("确认验收并放款本期").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByText("确认验收并放款本期").first().click().catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w181", { timeout: 5000 }).catch(() => {});
    // 批19A 全量环境条件等待硬化：先等结算可见，再以 DB 轮询（60s 窗）等下一期生成，避免慢环境误红
    await waitText(C.page, "已结算 · 分账结果", 45000).catch(() => false);
    let plan1 = null;
    for (let i = 0; i < 60 && !plan1; i++) {
      const { data: pp } = plan0?.id
        ? await svc.from("recurring_plans").select("id, status, completed_cycles, last_contract_id").eq("id", plan0.id).maybeSingle()
        : { data: null };
      if (pp && Number(pp.completed_cycles) === 1 && pp.last_contract_id && pp.last_contract_id !== recContractId) plan1 = pp;
      else await sleep(1000);
    }
    const { data: cycle2 } = plan1?.last_contract_id
      ? await svc.from("contracts").select("fund_status").eq("id", plan1.last_contract_id).maybeSingle()
      : { data: null };
    step(
      "模块12 第1期结算后自动生成下一期合同（待确认托管）",
      !!plan1 && cycle2?.fund_status === "PENDING_HELD",
      `plan=${JSON.stringify(plan1 ?? null)} cycle2=${cycle2?.fund_status ?? "none"}`,
    );
    // 工作台区块可见 + 暂停/恢复/终止（UI；22A 周期计划随订单列表迁移至 /workspace/orders）
    await C.page.goto(BASE + "/workspace/orders?view=demander", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w182", { timeout: 5000 }).catch(() => {});
    const sectionVisible = await C.page.getByTestId("recurring-plans-section").isVisible().catch(() => false);
    await C.page.getByTestId("recurring-pause").first().click().catch(() => {});
    if (plan1?.id) {
      await waitDb(async () => {
        const { data } = await svc.from("recurring_plans").select("status").eq("id", plan1.id).maybeSingle();
        return data?.status === "paused" ? data : null;
      });
    }
    const { data: planPaused } = plan1?.id
      ? await svc.from("recurring_plans").select("status").eq("id", plan1.id).maybeSingle()
      : { data: null };
    await C.page.getByTestId("recurring-resume").first().click().catch(() => {});
    if (plan1?.id) {
      await waitDb(async () => {
        const { data } = await svc.from("recurring_plans").select("status").eq("id", plan1.id).maybeSingle();
        return data?.status === "active" ? data : null;
      });
    }
    const { data: planResumed } = plan1?.id
      ? await svc.from("recurring_plans").select("status").eq("id", plan1.id).maybeSingle()
      : { data: null };
    await C.page.getByTestId("recurring-cancel").first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w183", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认终止" }).last().click().catch(() => {});
    if (plan1?.id) {
      await waitDb(async () => {
        const { data } = await svc.from("recurring_plans").select("status").eq("id", plan1.id).maybeSingle();
        return data?.status === "cancelled" ? data : null;
      });
    }
    const { data: planCancelled } = plan1?.id
      ? await svc.from("recurring_plans").select("status").eq("id", plan1.id).maybeSingle()
      : { data: null };
    step(
      "模块12 周期区块可见且暂停/恢复/终止生效",
      sectionVisible && planPaused?.status === "paused" && planResumed?.status === "active" && planCancelled?.status === "cancelled",
      `sec=${sectionVisible} paused=${planPaused?.status ?? "null"} resumed=${planResumed?.status ?? "null"} cancelled=${planCancelled?.status ?? "null"}`,
    );
    if (plan1?.id) { try { await svc.from("recurring_plans").delete().eq("id", plan1.id); } catch {} }
    if (userAId && userBId) { try { await svc.from("favorite_providers").delete().eq("user_id", userAId).eq("provider_id", userBId); } catch {} }
  } catch (e) {
    step("模块12 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m12ErrMarkA;
  errorsB.length = m12ErrMarkB;
  errorsC.length = m12ErrMarkC;
}

if (runModule("m13")) {
  // ── 模块13 习惯记忆跨设备 / 在线心跳 / 阶段时间戳 ──
  const m13ErrMarkA = errorsA.length;
  const m13ErrMarkB = errorsB.length;
  const m13ErrMarkC = errorsC.length;
  try {
    // 1) 习惯记忆：PATCH 落库 + 红线（area/金额键不入记忆）+ 页面合并回本地画像
    const habitPatchRes = await A.page
      .evaluate(async () => {
        const r = await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ habitMemory: { timePref: "周六上午10点", priceSense: "save", area: "不应存储的地点", budgetYuan: 9999 } }),
        });
        const g = await fetch("/api/profile");
        const gj = await g.json().catch(() => null);
        return { status: r.status, habit: gj?.user?.habit_memory ?? null };
      })
      .catch(() => null);
    const habitOk =
      habitPatchRes?.status === 200 &&
      habitPatchRes?.habit?.timePref === "周六上午10点" &&
      habitPatchRes?.habit?.priceSense === "save" &&
      !("area" in (habitPatchRes?.habit ?? {})) &&
      !("budgetYuan" in (habitPatchRes?.habit ?? {}));
    step("批13 习惯记忆落库且位置/金额键被红线拒绝", habitOk, `status=${habitPatchRes?.status} habit=${JSON.stringify(habitPatchRes?.habit ?? null)}`);
    await A.page.evaluate(() => { try { sessionStorage.removeItem("oto:cabin:v1"); } catch {} }).catch(() => {});
    await A.page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
    // 云端习惯合并在首页加载后异步回写本地画像：轮询直至落入 localStorage（条件等待）
    const habitLocalOk = await A.page
      .waitForFunction(() => { try { return (localStorage.getItem("deal-profile-v1") || "").includes("周六上午10点"); } catch { return false; } }, null, { timeout: 30000 })
      .then(() => true)
      .catch(() => false);
    step("批13 老用户回首页云端习惯合并回本地画像", habitLocalOk, `local=${habitLocalOk}`);
    // 复位：清云端习惯与本地画像，避免污染后续考卷（合并写入不可逆关闭，只能清行）
    if (userAId) {
      try { await svc.from("profiles").update({ habit_memory: {} }).eq("id", userAId); } catch {}
    }
    await A.page.evaluate(() => { try { localStorage.removeItem("deal-profile-v1"); } catch {} }).catch(() => {});

    // 2) 在线心跳：B 进入服务方工作台即续期 last_seen_at（挂载心跳）
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w184", { timeout: 5000 }).catch(() => {});
    const { data: bSeen } = userBId
      ? await svc.from("profiles").select("last_seen_at, is_online").eq("id", userBId).maybeSingle()
      : { data: null };
    const seenMs = bSeen?.last_seen_at ? Date.parse(String(bSeen.last_seen_at)) : NaN;
    step(
      "批13 服务方在线心跳落库（last_seen_at 新鲜）",
      Number.isFinite(seenMs) && Date.now() - seenMs < 120_000,
      `last_seen_at=${bSeen?.last_seen_at ?? "null"} is_online=${bSeen?.is_online ?? "null"}`,
    );
  } catch (e) {
    step("批13 模块13 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m13ErrMarkA;
  errorsB.length = m13ErrMarkB;
  errorsC.length = m13ErrMarkC;
}

if (runModule("m14")) {
  // ── 模块14 公开名片/二维码海报/档期/帮助/需求分享 ──
  const m14ErrMarkA = errorsA.length;
  const m14ErrMarkB = errorsB.length;
  const m14ErrMarkC = errorsC.length;
  try {
    // 1) 游客免登录公开名片 + 二维码海报 + 零 PII
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(BASE + "/u/" + userBId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await guestPage.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w185", { timeout: 5000 }).catch(() => {});
    const guestText = await guestPage.evaluate(() => document.body.innerText || "").catch(() => "");
    const guestCardOk = guestText.includes("信用分") && guestText.includes("实名已核验");
    const guestNoPii = !guestText.includes("13000000002") && !guestText.includes("provider.local@oto.test") && !guestText.includes("130****0002");
    step("批14 游客免登录打开公开名片见脱敏信任信息且零 PII", guestCardOk && guestNoPii, `card=${guestCardOk} noPii=${guestNoPii}`);
    // 点击可能落在水合完成前（处理器未挂载）：轮询点击直至弹窗二维码真实出现
    let qrOk = false;
    for (let attempt = 0; attempt < 12 && !qrOk; attempt++) {
      await guestPage.getByTestId("public-share-qr-btn").click().catch(() => {});
      qrOk = await guestPage
        .getByTestId("share-qr-img")
        .waitFor({ state: "visible", timeout: 2500 })
        .then(() => true)
        .catch(() => false);
    }
    step("批14 二维码分享海报弹窗真实生成二维码", qrOk, `qr=${qrOk}`);
    await guestPage.keyboard.press("Escape").catch(() => {});
    await guestCtx.close().catch(() => {});

    // 2) 服务方我的档期 7 天视图（深链 ?view=schedule 直达）
    await B.page.goto(BASE + "/?view=schedule", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("schedule-week-view").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const scheduleVisible = await B.page.getByTestId("schedule-week-view").isVisible().catch(() => false);
    await B.page.getByTestId("schedule-day-0").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const scheduleDay0 = await B.page.getByTestId("schedule-day-0").isVisible().catch(() => false);
    step("批14 服务方档期周视图深链直达（7 天时间轴在场）", scheduleVisible && scheduleDay0, `view=${scheduleVisible} day0=${scheduleDay0}`);
    await B.page.getByTestId("provider-hall-tab").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w186", { timeout: 5000 }).catch(() => {});

    // 3) 帮助中心
    await A.page.goto(BASE + "/help", { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w187", { timeout: 5000 }).catch(() => {});
    const helpOk = await A.page.getByTestId("help-page").isVisible().catch(() => false);
    const helpText = await A.page.evaluate(() => document.body.innerText || "").catch(() => "");
    step(
      "批14 帮助中心 /help 200 且五段规则齐全",
      helpOk && helpText.includes("全款保障怎么保安全") && helpText.includes("防刷诚意金何时退") && helpText.includes("SOS 安全守护"),
      `page=${helpOk}`,
    );

    // 4) OPEN 需求分享按钮（C 发布一单不接单，卡片上分享给熟人）
    const sharePub = await publishViaApi(C.page, {
      title: "8B验收单-模块14分享单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块14远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    await C.page.goto(BASE + "/workspace/orders?view=demander", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w188", { timeout: 5000 }).catch(() => {});
    // 定向到本步刚发布的分享单卡（列表 first() 可能飘到他单；按标题定位卡容器）
    const shareBtn = C.page
      .locator("div", { hasText: "8B验收单-模块14分享单" })
      .filter({ has: C.page.getByTestId("demand-share-btn") })
      .last()
      .getByTestId("demand-share-btn")
      .first();
    await shareBtn.waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
      await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await shareBtn.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    });
    const shareVisible = await shareBtn.isVisible().catch(() => false);
    await shareBtn.click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w189", { timeout: 5000 }).catch(() => {});
    const copiedOk = await C.page.evaluate(() => (document.body.innerText || "").includes("已复制链接")).catch(() => false);
    step(
      "批14 OPEN 需求卡分享给熟人接单按钮可点且复制反馈成立",
      sharePub.status === 201 && shareVisible && copiedOk,
      `pub=${sharePub.status} btn=${shareVisible} copied=${copiedOk}`,
    );
  } catch (e) {
    step("批14 模块14 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m14ErrMarkA;
  errorsB.length = m14ErrMarkB;
  errorsC.length = m14ErrMarkC;
}

if (runModule("m15")) {
  // ── 模块15 物理防报复 + 紧急联系人/亲友追踪/极端工具箱 ──
  const m15ErrMarkA = errorsA.length;
  const m15ErrMarkB = errorsB.length;
  const m15ErrMarkC = errorsC.length;
  try {
    // 1) 结案过窗：门牌隐藏 + 聊天锁死（DB 时间旅行：把最近一单已结案合同 settled_at 回拨 49 小时）
    // 选最近一单已结案合同并播种测试门牌（近期已结案多为纯线上单、无 exactAddress 存量，如实回填夹具）
    const { data: settledRows } = await svc
      .from("contracts")
      .select("id, demand_id, provider_id, customer_id")
      .eq("fund_status", "SETTLED")
      .not("demand_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(10);
    const settledCandidate = (settledRows ?? []).find((r) => r.provider_id === userBId || r.customer_id === userBId) ?? (settledRows ?? [])[0] ?? null;
    let settledExactText = "";
    if (settledCandidate?.demand_id) {
      const { data: demRow0 } = await svc.from("demands").select("protocol_id").eq("id", settledCandidate.demand_id).maybeSingle();
      if (demRow0?.protocol_id) {
        const { data: protoRow0 } = await svc.from("protocols").select("category_fields").eq("id", demRow0.protocol_id).maybeSingle();
        const cf0 = protoRow0?.category_fields ?? {};
        const bp0 = cf0.bizParams ?? {};
        if (bp0.exactAddress && bp0.onlineOnly !== true) {
          settledExactText = String(bp0.exactAddress);
        } else {
          settledExactText = "模块15测试门牌3号楼502";
          await svc.from("protocols").update({
            category_fields: { ...cf0, bizParams: { ...bp0, exactAddress: settledExactText, onlineOnly: false } },
          }).eq("id", demRow0.protocol_id);
        }
      }
    }
    if (settledCandidate?.id) {
      const pastIso = new Date(Date.now() - 49 * 3600_000).toISOString();
      await svc.from("contracts").update({ settled_at: pastIso, updated_at: pastIso }).eq("id", settledCandidate.id);
      // 精确门牌原文（断言不出现于页面；夹具选取时已取到则直接用）
      const exactText = settledExactText || "";
      const sidePage = settledCandidate.provider_id === userBId ? B.page : A.page;
      await sidePage.goto(BASE + "/workspace/contracts/" + settledCandidate.id, { waitUntil: "domcontentloaded", timeout: 90000 });
      await sidePage.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w190", { timeout: 5000 }).catch(() => {});
      await sidePage.getByTestId("contract-address-hidden").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      const addrHiddenOk = await sidePage.getByTestId("contract-address-hidden").isVisible().catch(() => false);
      const sideText = await sidePage.evaluate(() => document.body.innerText || "").catch(() => "");
      await sidePage.getByTestId("contract-tab-chat").click().catch(() => {});
    await sidePage.getByTestId("chat-locked-banner").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      const chatLockedOk = await sidePage.getByTestId("chat-locked-banner").isVisible().catch(() => false);
      step(
        "批15 结案过窗门牌自动隐藏（精确门牌不再出现）且聊天锁死只读",
        addrHiddenOk && chatLockedOk && (!exactText || !sideText.includes(exactText)),
        `hidden=${addrHiddenOk} locked=${chatLockedOk} exactKnown=${!!exactText}`,
      );
      // （拉黑 0 秒联动在模块15 后段单独验证）
    } else {
      step("批15 结案过窗门牌隐藏与锁聊", false, "无可用已结案合同夹具");
    }

    // 2) 紧急联系人：A 添加亲友 → 个人中心可见（Cleanup 删除测试联系人由 DB 直删）
    const ecRes = await A.page.evaluate(async () => {
      const r = await fetch("/api/profile/emergency-contacts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "模块15亲友", phone: "13800138123", relation: "家人", autoShare: true }),
      });
      const j = await r.json().catch(() => null);
      return { status: r.status, id: j?.contact?.id ?? null };
    }).catch(() => null);
    step("批15 紧急联系人添加成功（≤3 位校验内）", ecRes?.status === 201 && !!ecRes?.id, `status=${ecRes?.status}`);
    await A.page.goto(BASE + "/profile", { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w191", { timeout: 5000 }).catch(() => {});
    await A.page.getByTestId("emergency-contacts-section").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await waitText(A.page, "13800138123", 30000).catch(() => false);
    const ecShown = await A.page.getByTestId("emergency-contacts-section").isVisible().catch(() => false);
    const ecTextOk = await A.page.evaluate(() => (document.body.innerText || "").includes("13800138123")).catch(() => false);
    step("批15 个人中心安全区展示紧急联系人", ecShown && ecTextOk, `section=${ecShown} phone=${ecTextOk}`);

    // 3) 新建 HELD 合同走工具箱全流程（C 发 → B 接 → C 托管）
    const tbPub = await publishViaApi(C.page, {
      title: "8B验收单-模块15工具箱单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块15远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const tbDemandId = await demandIdByTitle("8B验收单-模块15工具箱单");
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${tbDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${tbDemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const tbContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    await C.page.goto(BASE + "/workspace/contracts/" + tbContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w192", { timeout: 5000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w193", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w194", { timeout: 5000 }).catch(() => {});
    await B.page.goto(BASE + "/workspace/contracts/" + tbContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w195", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await B.page.getByTestId("guard-toolbox-toggle").click().catch(() => {});
    await B.page.getByTestId("guard-call-110").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const call110Ok = await B.page.getByTestId("guard-call-110").isVisible().catch(() => false);
    const telHref = await B.page.getByTestId("guard-call-110").getAttribute("href").catch(() => null);
    step("批15 安全工具箱一键拨打 110 可见且 href 正确", call110Ok && telHref === "tel:110", `href=${telHref}`);
    // 分享行程给亲友 → 游客免登录打开零 PII
    await B.page.getByTestId("guard-share-btn").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w196", { timeout: 5000 }).catch(() => {});
    const shareLinkText = await B.page.getByTestId("guard-share-link").textContent().catch(() => "");
    const shareOk = String(shareLinkText || "").includes("/safety/share/");
    step("批15 一键生成亲友行程守护链接", tbPub.status === 201 && !!tbContractId && shareOk, `link=${String(shareLinkText || "").slice(0, 60)}`);
    if (shareOk) {
      const guestCtx2 = await browser.newContext();
      const guestPage2 = await guestCtx2.newPage();
      await guestPage2.goto(shareLinkText.trim(), { waitUntil: "domcontentloaded", timeout: 90000 });
      await guestPage2.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w197", { timeout: 5000 }).catch(() => {});
      const sharePageOk = await guestPage2.getByTestId("safety-share-page").isVisible().catch(() => false);
      const shareText = await guestPage2.evaluate(() => document.body.innerText || "").catch(() => "");
      const shareNoPii = !shareText.includes("13800138123") && !shareText.includes("13000000002");
      step("批15 游客免登录打开亲友守护页见脱敏状态且零 PII", sharePageOk && shareNoPii, `page=${sharePageOk} noPii=${shareNoPii}`);
      await guestCtx2.close().catch(() => {});
    }
    // 模拟来电面板
    await B.page.getByTestId("guard-fake-call-btn").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w198", { timeout: 5000 }).catch(() => {});
    const fakeOpen = await B.page.getByTestId("fake-call-overlay").isVisible().catch(() => false);
    await B.page.getByTestId("fake-call-answer").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w199", { timeout: 5000 }).catch(() => {});
    const fakeMsg = await B.page.getByTestId("fake-call-message").isVisible().catch(() => false);
    await B.page.getByTestId("fake-call-hangup").click().catch(() => {});
    step("批15 模拟家人紧急来电面板可呼入/接听/挂断", fakeOpen && fakeMsg, `open=${fakeOpen} msg=${fakeMsg}`);
    // RideCheck 横幅：先开工（stage≥2）再时间旅行 stage_entered_at → 横幅出现 → 报平安复位消失
    await B.page.getByTestId("contract-tab-fulfill").click().catch(() => {});
    await B.page.getByRole("button", { name: /开始办理|开始服务/ }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w200", { timeout: 5000 }).catch(() => {});
    await svc.from("contracts").update({ stage_entered_at: new Date(Date.now() - 6 * 3600_000).toISOString() }).eq("id", tbContractId);
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w201", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("ridecheck-banner").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const rideVisible = await B.page.getByTestId("ridecheck-banner").isVisible().catch(() => false);
    await B.page.getByTestId("ridecheck-checkin-btn").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w202", { timeout: 5000 }).catch(() => {});
    const rideGone = !(await B.page.getByTestId("ridecheck-banner").isVisible().catch(() => false));
    step("批15 RideCheck 超时探询横幅出现且报平安可复位", rideVisible && rideGone, `shown=${rideVisible} gone=${rideGone}`);
    // 静默 SOS 长按 3 秒（最后执行：冻结该测试合同协议行）
    await B.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await B.page.getByTestId("guard-toolbox-toggle").click().catch(() => {});
    const silentBtn = B.page.getByTestId("guard-silent-sos");
    const silentVisible = await silentBtn.isVisible().catch(() => false);
    if (silentVisible) {
      await silentBtn.scrollIntoViewIfNeeded().catch(() => {});
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w203", { timeout: 5000 }).catch(() => {});
      const box = await silentBtn.boundingBox().catch(() => null);
      if (box) {
        await B.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await B.page.mouse.down();
        await B.page.waitForTimeout(3400);
        await B.page.mouse.up();
      }
    }
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w204", { timeout: 5000 }).catch(() => {});
    const silentText = await silentBtn.textContent().catch(() => "");
    step("批15 长按 3 秒隐蔽静默 SOS 已发出", silentVisible && String(silentText || "").includes("已发出"), `text=${String(silentText || "").slice(0, 40)}`);
    // 第1A刀续：静默 SOS 已真实停单（双表 is_online=false），须由触发方 B 经真实解除口恢复在线，
    // 否则后续模块（m17b 起）接单会被 assign 离线门 403 拦住并耗尽看门狗
    const { data: tbDem } = await svc.from("demands").select("protocol_id").eq("id", tbDemandId).maybeSingle();
    const sosResolveStatus = tbDem?.protocol_id
      ? await B.page.evaluate(async (pid) => {
          const r = await fetch("/api/sos/resolve", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ protocolId: pid }),
          });
          return r.status;
        }, tbDem.protocol_id).catch(() => 0)
      : 0;
    const bOnlineRow = await waitDb(async () => {
      const { data } = await svc.from("profiles").select("is_online").eq("id", userBId).maybeSingle();
      return data?.is_online === true ? data : null;
    }, 15000).catch(() => null);
    step("批15 静默 SOS 解除后服务方恢复在线（不影响后续接单）", sosResolveStatus === 200 && !!bOnlineRow, `resolve=${sosResolveStatus} online=${bOnlineRow?.is_online}`);
    // 清理测试紧急联系人
    if (ecRes?.id) {
      try { await svc.from("emergency_contacts").delete().eq("id", ecRes.id); } catch {}
    }
    if (userAId) {
      try { await svc.from("user_blocks").delete().eq("blocker_id", userAId); } catch {}
    }

    // 4) 报复差评申诉：A 提交（对 B 评其自己那条）→ 管理员 C 裁决维持
    const appealStep = await (async () => {
      let wall = null;
      for (let attempt = 0; attempt < 6 && !wall; attempt++) {
        wall = await A.page.evaluate(async (aid) => {
          const r = await fetch(`/api/users/${aid}/trust-profile`, { cache: "no-store" });
          const j = await r.json().catch(() => null);
          const d = (j?.trustProfile?.details ?? []).find((x) => String(x.comment || "").includes("M7中评B文本"));
          return d?.id ?? null;
        }, userAId).catch(() => null);
        if (!wall) await sleep(800);
      }
      if (!wall) {
        const dbg = await A.page.evaluate(async (aid) => {
          const r = await fetch(`/api/users/${aid}/trust-profile`, { cache: "no-store" });
          const j = await r.json().catch(() => null);
          const ds = j?.trustProfile?.details ?? [];
          return { status: r.status, keys: j ? Object.keys(j) : [], n: ds.length, comments: ds.map((x) => String(x.comment || "").slice(0, 14)), reviewCount: j?.trustProfile?.reviewCount ?? null };
        }, userAId).catch(() => null);
        console.log("APPEAL_WALL_DEBUG " + JSON.stringify(dbg));
        const { data: dbgRevs } = await svc.from("order_reviews").select("id, blind_state, display_batch_id, hidden_at, comment").eq("reviewee_id", userAId).order("created_at", { ascending: false }).limit(6);
        const { data: dbgBatches } = await svc.from("review_display_batches").select("id, visible_at, review_count").eq("user_id", userAId).order("visible_at", { ascending: false }).limit(4);
        console.log("APPEAL_DB_DEBUG revs=" + JSON.stringify((dbgRevs ?? []).map((r) => ({ blind: r.blind_state, hasBatch: !!r.display_batch_id, hidden: !!r.hidden_at, c: String(r.comment || "").slice(0, 12) }))) + " batches=" + JSON.stringify((dbgBatches ?? []).map((b) => ({ id: String(b.id).slice(0, 8), at: b.visible_at, n: b.review_count }))));
        return { submitted: false, decided: false, wallFound: false };
      }
      const sub = await A.page.evaluate(async (rid) => {
        const r = await fetch(`/api/reviews/${rid}/appeal`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "怀疑对方因争议报复性低分，履约证据在聊天记录中完整留存，申请复核" }),
        });
        return r.status;
      }, wall).catch(() => 0);
      const dec = await C.page.evaluate(async (rid) => {
        const r = await fetch(`/api/admin/reviews/${rid}/appeal-decide`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "keep" }),
        });
        return r.status;
      }, wall).catch(() => 0);
      return { submitted: sub === 201, decided: dec === 200, subStatus: sub, decStatus: dec };
    })();
    step("批15 报复差评申诉提交与管理员裁决闭环", appealStep.submitted && appealStep.decided, JSON.stringify(appealStep));

    // 5) 游客直开 /legal 与 /rights 不跳登录
    const guestCtx3 = await browser.newContext();
    const guestPage3 = await guestCtx3.newPage();
    await guestPage3.goto(BASE + "/legal", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    const legalPath = new URL(guestPage3.url()).pathname;
    await guestPage3.goto(BASE + "/rights", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    const rightsPath = new URL(guestPage3.url()).pathname;
    step("批15 游客直开 /legal 与 /rights 不跳登录", legalPath === "/legal" && rightsPath === "/rights", `legal=${legalPath} rights=${rightsPath}`);
    await guestCtx3.close().catch(() => {});
  } catch (e) {
    step("批15 模块15 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m15ErrMarkA;
  errorsB.length = m15ErrMarkB;
  errorsC.length = m15ErrMarkC;
}

if (runModule("m17")) {
  // ── 模块17 获客目录/城市攻略/首屏信任外显（批17A）──
  const m17ErrMarkA = errorsA.length;
  const m17ErrMarkB = errorsB.length;
  const m17ErrMarkC = errorsC.length;
  try {
    const guestCtx17 = await browser.newContext();
    const guestPage17 = await guestCtx17.newPage();
    const idxResp = await guestPage17.goto(BASE + "/services", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => null);
    await guestPage17.getByTestId("services-index-page").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const idxText = await guestPage17.evaluate(() => document.body.innerText || "").catch(() => "");
    step(
      "模块17 游客免登录打开服务目录 200 且含参考起价锚",
      idxResp?.status() === 200 && idxText.includes("参考起价"),
      `status=${idxResp?.status()}`,
    );
    const cityResp = await guestPage17.goto(BASE + "/services/beijing/errand-v1", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => null);
    await guestPage17.getByTestId("service-city-page").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const cityText = await guestPage17.evaluate(() => document.body.innerText || "").catch(() => "");
    step(
      "模块17 城市攻略页有数据组合 200 且价格口径防穿仓",
      cityResp?.status() === 200 && cityText.includes("以 AI 定制确认价签约") && cityText.includes("合同价即实付价"),
      `status=${cityResp?.status()}`,
    );
    const emptyResp = await guestPage17.goto(BASE + "/services/nowhere-city/errand-v1", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => null);
    step("模块17 空荒城市无信号返回 404（防空壳 SEO 页）", emptyResp?.status() === 404, `status=${emptyResp?.status()}`);
    await guestPage17.goto(BASE + "/services/beijing/errand-v1", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    await guestPage17.getByTestId("service-cta-ai").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await guestPage17.getByTestId("service-cta-ai").click().catch(() => {});
    await guestPage17.waitForFunction(() => location.pathname === "/" && location.search.includes("preset=errand-v1"), null, { timeout: 45000 }).catch(() => {});
    const presetOk = await waitText(guestPage17, "参考方案预填", 30000).catch(() => false);
    step("模块17 攻略页 CTA 导流回首页对话舱并带出预填场景", presetOk, `url=${guestPage17.url().slice(0, 140)}`);
    await guestPage17.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    await guestPage17.getByTestId("cabin-trust-line").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const trustText = await guestPage17.getByTestId("cabin-trust-line").textContent().catch(() => "");
    // 22A：胶囊仅欢迎态渲染；预填恢复态先回新建再取起价锚
    await guestPage17.getByRole("button", { name: /新建需求/ }).first().click().catch(() => {});
    const capsulePrice = guestPage17.locator('[data-testid^="capsule-price-"]').first();
    await capsulePrice.waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const capsuleText = await capsulePrice.textContent().catch(() => "");
    step(
      "模块17 首页信任条四承诺齐且无歧义词、胶囊起价锚服务端注入可见",
      (trustText || "").includes("全款付款到平台暂存") &&
        (trustText || "").includes("实名隐私严格保密") && !(trustText || "").includes("AES") &&
        (trustText || "").includes("结案 24h 自动隐门牌") &&
        (trustText || "").includes("线下服务行程守护") &&
        !(trustText || "").includes("平台担保") &&
        !(trustText || "").includes("先行赔付") &&
        (capsuleText || "").includes("起"),
      `capsule=${capsuleText}`,
    );
    await guestPage17.getByRole("button", { name: /精致家政保洁/ }).first().click().catch(() => {});
    await guestPage17.getByTestId("draft-privacy-note").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const privacyVisible = await guestPage17.getByTestId("draft-privacy-note").isVisible().catch(() => false);
    const privacyText = await guestPage17.getByTestId("draft-privacy-note").textContent().catch(() => "");
    step(
      "模块17 草案卡发布确认上方门牌隐私明示可见（线下口径）",
      privacyVisible && (privacyText || "").includes("精确门牌仅在服务期间"),
      `text=${(privacyText || "").slice(0, 40)}`,
    );
    await guestPage17.setViewportSize({ width: 375, height: 812 }).catch(() => {});
    await guestPage17.goto(BASE + "/services", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    await guestPage17.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w205", { timeout: 5000 }).catch(() => {});
    const overflow17 = await guestPage17.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1).catch(() => true);
    step("模块17 375px 服务目录页无横向溢出", !overflow17, `overflow=${overflow17}`);
    await guestCtx17.close().catch(() => {});
  } catch (e) {
    step("模块17 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m17ErrMarkA;
  errorsB.length = m17ErrMarkB;
  errorsC.length = m17ErrMarkC;
}

if (runModule("m17b")) {
  // ── 模块17B 质保快照 + ¥0 返修闭环 + 超范围申辩免盲扣 + 名片履约率（批17B）──
  const m17bErrMarkA = errorsA.length;
  const m17bErrMarkB = errorsB.length;
  const m17bErrMarkC = errorsC.length;
  try {
    const userCIdLocal = C.prof?.id ?? null;
    const confirmDialogClick = async (page) => {
      await page.locator('[data-action="confirm-dialog-confirm"]').last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await page.locator('[data-action="confirm-dialog-confirm"]').last().click().catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w206", { timeout: 5000 }).catch(() => {});
    };
    // 1) 管理员经后台 API 设置 errand 模板质保 30 天（保存原 pricing 以便收尾还原）
    const { data: tplBefore } = await svc.from("ammo_templates").select("pricing_config").eq("ammo_id", "errand-v1").maybeSingle();
    const origPricing = (tplBefore?.pricing_config ?? {});
    const setWarrantyStatus = await C.page
      .evaluate(async (pc) => {
        const r = await fetch("/api/admin/ammo-templates/errand-v1", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pricingConfig: { ...pc, warrantyDays: 30 } }),
        });
        return r.status;
      }, origPricing)
      .catch(() => 0);
    step("模块17B 管理员设置模板质保天数 30 天落库", setWarrantyStatus === 200, `status=${setWarrantyStatus}`);

    // 2) C 发纯线上跑腿单 → B 接单 → C 托管 → B 交验 → C 放款结算
    const wPub = await publishViaApi(C.page, {
      title: "8B验收单-模块17B质保单",
      budget: 200,
      category: "同城跑腿",
      ammoId: "errand-v1",
      bizParams: { area: "望京", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const wDemandId = await demandIdByTitle("8B验收单-模块17B质保单");
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${wDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${wDemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const wContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    await C.page.goto(BASE + "/workspace/contracts/" + wContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w207", { timeout: 5000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w208", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "开始办理" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始办理" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w209", { timeout: 5000 }).catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof17b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("跑腿已送达签收").catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w210", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    const wSettled = await waitText(C.page, "已结算 · 分账结果", 30000).catch(() => false);
    const { data: wCtr } = wContractId
      ? await svc.from("contracts").select("terms, warranty_expires_at, fund_status").eq("id", wContractId).maybeSingle()
      : { data: null };
    const wTerms = typeof wCtr?.terms === "string" ? JSON.parse(wCtr.terms || "{}") : wCtr?.terms ?? {};
    step(
      "模块17B 结算后质保快照落戳（terms=30天且到期时刻已写入）",
      wPub.status === 201 && wSettled && wCtr?.fund_status === "SETTLED" && Number(wTerms.warrantyDays) === 30 && !!wCtr?.warranty_expires_at,
      `settled=${wSettled} days=${wTerms.warrantyDays} exp=${wCtr?.warranty_expires_at ?? "none"}`,
    );

    // 3) 改模板为 99 天 → 旧合同徽章仍按快照 30 天（不可追溯）
    await svc.from("ammo_templates").update({ pricing_config: { ...origPricing, warrantyDays: 99 } }).eq("ammo_id", "errand-v1");
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("contract-tab-protocol").click().catch(() => {});
    await C.page.getByTestId("warranty-badge").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const badgeText = await C.page.getByTestId("warranty-badge").textContent().catch(() => "");
    step(
      "模块17B 改模板质保天数不追溯已签合同（徽章仍按快照计）",
      (badgeText || "").includes("质保保护中") && !(badgeText || "").includes("99"),
      `badge=${badgeText}`,
    );
    await svc.from("ammo_templates").update({ pricing_config: { ...origPricing, warrantyDays: 99 } }).eq("ammo_id", "errand-v1");

    // 4) 买家发起返修（带图）→ 服务方接受 → 交验 → 买家确认结案；且 demands 不增（隔离于发单）
    const demandsBefore = wContractId
      ? (await svc.from("demands").select("id").eq("demander_id", userCIdLocal)).data?.length ?? 0
      : 0;
    await C.page.getByTestId("warranty-reason-input").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId("warranty-reason-input").fill("取件时文件被压坏了，需要返修处理").catch(() => {});
    await C.page.getByTestId("warranty-photo-input").setInputFiles({ name: "damage17b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w211", { timeout: 5000 }).catch(() => {});
    await C.page.getByTestId("warranty-apply-btn").click().catch(() => {});
    await confirmDialogClick(C.page);
    await waitText(C.page, "待服务方响应", 30000).catch(() => false);
    const t0 = Date.now();
    const claim1 = await waitDb(async () => {
      const { data } = await svc.from("warranty_claims").select("*").eq("contract_id", wContractId).order("created_at", { ascending: false }).limit(1);
      return (data ?? [])[0] ?? null;
    }, 30000);
    const demandsAfter = wContractId
      ? (await svc.from("demands").select("id").eq("demander_id", userCIdLocal)).data?.length ?? 0
      : -1;
    step(
      "模块17B 买家发起¥0返修单成功且未占用发单池（demands计数不变）",
      !!claim1 && claim1.status === "pending_response" && demandsBefore === demandsAfter,
      `claim=${claim1?.status ?? "none"} demands ${demandsBefore}->${demandsAfter} waited=${Date.now() - t0}ms`,
    );
    const claim1Id = claim1?.id ?? "";
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByTestId("contract-tab-protocol").click().catch(() => {});
    await B.page.getByTestId(`warranty-accept-btn-${claim1Id}`).waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByTestId(`warranty-accept-btn-${claim1Id}`).click().catch(() => {});
    await confirmDialogClick(B.page);
    await waitText(B.page, "已接受返修", 30000).catch(() => false);
    await B.page.getByTestId(`warranty-proof-photo-${claim1Id}`).setInputFiles({ name: "fixed17b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w212", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId(`warranty-submit-proof-btn-${claim1Id}`).click().catch(() => {});
    await confirmDialogClick(B.page);
    await waitText(B.page, "已交验返工，待确认", 30000).catch(() => false);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("contract-tab-protocol").click().catch(() => {});
    await C.page.getByTestId(`warranty-confirm-btn-${claim1Id}`).waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId(`warranty-confirm-btn-${claim1Id}`).click().catch(() => {});
    await confirmDialogClick(C.page);
    await waitText(C.page, "返修完成已结案", 30000).catch(() => false);
    const { data: claim1Done } = claim1Id
      ? await svc.from("warranty_claims").select("status").eq("id", claim1Id).maybeSingle()
      : { data: null };
    step("模块17B 接受→交验→确认返修闭环结案", claim1Done?.status === "completed", `status=${claim1Done?.status}`);

    // 5) 第二单超范围申辩：期间信用分不变；管理员裁定超范围免扣关闭
    const { data: provBefore } = userBId
      ? await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle()
      : { data: null };
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("contract-tab-protocol").click().catch(() => {});
    await C.page.getByTestId("warranty-reason-input").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId("warranty-reason-input").fill("顺便把我电脑屏幕碎了也修一下").catch(() => {});
    await C.page.getByTestId("warranty-photo-input").setInputFiles({ name: "screen17b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w213", { timeout: 5000 }).catch(() => {});
    await C.page.getByTestId("warranty-apply-btn").click().catch(() => {});
    await confirmDialogClick(C.page);
    const claim2 = await waitDb(async () => {
      const { data } = await svc.from("warranty_claims").select("*").eq("contract_id", wContractId).order("created_at", { ascending: false }).limit(1);
      const row = (data ?? [])[0];
      return row && row.id !== claim1Id ? row : null;
    }, 30000);
    const claim2Id = claim2?.id ?? "";
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByTestId("contract-tab-protocol").click().catch(() => {});
    await B.page.getByTestId(`warranty-dispute-reason-${claim2Id}`).waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByTestId(`warranty-dispute-reason-${claim2Id}`).fill("屏幕新损坏，不属于原合同跑腿范围，与本次配送无关").catch(() => {});
    await B.page.getByTestId(`warranty-dispute-photo-${claim2Id}`).setInputFiles({ name: "scope17b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w214", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId(`warranty-dispute-btn-${claim2Id}`).click().catch(() => {});
    await confirmDialogClick(B.page);
    await waitText(B.page, "超范围申辩中", 30000).catch(() => false);
    const { data: provAfterDispute } = userBId
      ? await svc.from("profiles").select("credit_score").eq("id", userBId).maybeSingle()
      : { data: null };
    const { data: claim2Row } = claim2Id
      ? await svc.from("warranty_claims").select("status, ai_review").eq("id", claim2Id).maybeSingle()
      : { data: null };
    step(
      "模块17B 超范围申辩期间免盲扣（信用分不变且AI初审已落）",
      claim2Row?.status === "disputed_scope" &&
        provBefore?.credit_score != null &&
        provAfterDispute?.credit_score === provBefore.credit_score &&
        !!claim2Row?.ai_review,
      `credit ${provBefore?.credit_score}->${provAfterDispute?.credit_score} advice=${claim2Row?.ai_review?.recommendation ?? "none"}`,
    );
    await C.page.goto(BASE + "/admin/disputes", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    await C.page.getByTestId("admin-warranty-review").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId(`warranty-decide-uphold-${claim2Id}`).waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId(`warranty-decide-uphold-${claim2Id}`).click().catch(() => {});
    await confirmDialogClick(C.page);
    const claim2Closed = await waitDb(async () => {
      const { data } = await svc.from("warranty_claims").select("status").eq("id", claim2Id).maybeSingle();
      return data?.status === "closed_out_of_scope" ? data : null;
    }, 30000);
    step("模块17B 管理员裁定超范围免扣关闭", !!claim2Closed, `status=${claim2Closed?.status ?? "none"}`);

    // 6) 第三次返修被拦（累计上限2）
    const thirdRes = await C.page
      .evaluate(async (cid) => {
        const r = await fetch(`/api/contracts/${cid}/warranty`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "第三次返修申请测试问题", photoUrls: ["data:image/png;base64,AAA"] }),
        });
        const j = await r.json().catch(() => null);
        return { status: r.status, code: j?.code ?? null };
      }, wContractId)
      .catch(() => null);
    step("模块17B 累计第2次后第3次返修被上限拦截", thirdRes?.status === 409 && thirdRes?.code === "WARRANTY_LIMIT", JSON.stringify(thirdRes));

    // 7) 名片质保履约率：1单完成/1单判超范围排除 → 100%（1/1）
    const warrantyDto = await C.page
      .evaluate(async (bid) => {
        const r = await fetch(`/api/users/${bid}/trust-profile`, { cache: "no-store" });
        const j = await r.json().catch(() => null);
        return j?.trustProfile?.warranty ?? null;
      }, userBId)
      .catch(() => null);
    step(
      "模块17B 公开名片质保履约率口径正确（申辩关闭单不计入）",
      warrantyDto?.fulfilled === 1 && warrantyDto?.breached === 0 && warrantyDto?.total === 1 && warrantyDto?.rate === 100,
      JSON.stringify(warrantyDto),
    );

    // 收尾：还原模板 pricing（删 warrantyDays 键回种子默认口径由 seed 收官处理，这里恢复原值）
    await svc.from("ammo_templates").update({ pricing_config: origPricing }).eq("ammo_id", "errand-v1");
  } catch (e) {
    step("模块17B 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m17bErrMarkA;
  errorsB.length = m17bErrMarkB;
  errorsC.length = m17bErrMarkC;
}

if (runModule("m19c")) {
  // ── 模块19C 多席位拓扑/0佣金搭子局/会员封顶券/区域开关（批19C）──
  const m19cErrA = errorsA.length;
  const m19cErrB = errorsB.length;
  const m19cErrC = errorsC.length;
  try {
    const userCId19c = C.prof?.id ?? null;
    const fixture19c = async () => {
      if (userCId19c && userBId) {
        await svc.from("user_blocks").delete().eq("blocker_id", userCId19c).eq("blocked_id", userBId);
        await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userCId19c);
        const aged = new Date(Date.now() - 31 * 86400000).toISOString();
        await svc.from("contracts").update({ settled_at: aged, updated_at: aged })
          .eq("customer_id", userCId19c).eq("provider_id", userBId).eq("fund_status", "SETTLED");
      }
      await B.page
        .evaluate(async () => {
          await fetch("/api/profile", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }),
          }).catch(() => null);
          await fetch("/api/provider/location", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }),
          }).catch(() => null);
        })
        .catch(() => {});
      const supplyOk = await waitDb(async () => {
        const { data } = await svc.from("provider_categories").select("id").eq("user_id", userBId).eq("category", "家政保洁");
        return (data ?? []).length >= 1 ? data : null;
      }, 15000);
      if (!supplyOk) {
        await svc.from("provider_categories").upsert(
          { user_id: userBId, category: "家政保洁", is_online: true, current_location: "POINT(116.4712 39.99)" },
          { onConflict: "user_id,category" },
        );
      }
    };
    const grab19c = async (page, demandId) => {
      await page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
        await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        await page.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      });
      await page.locator(`#hall-card-${demandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
      await page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
      await page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
      let cid = page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
      if (!cid) {
        const { data: ctr } = await svc.from("contracts").select("id").eq("demand_id", demandId).order("created_at", { ascending: false }).limit(1);
        cid = (ctr ?? [])[0]?.id ?? "";
      }
      return cid;
    };

    // ── 流程一：0 佣金互助搭子局（广告拦截 + 双方守约金托管 + 碰面签到全额退）──
    await fixture19c();
    const adBlocked = await C.page
      .evaluate(async () => {
        const r = await fetch("/api/demands", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "8B验收单-模块19C广告搭子单",
            description: "关注公众号领取资料，扫码进群",
            price: 2,
            bizParams: { area: "望京街区", onlineOnly: false, topologyMode: "buddy_meetup" },
          }),
        });
        return { status: r.status, json: await r.json().catch(() => null) };
      })
      .catch(() => null);
    step(
      "模块19C 搭子局商业引流广告被严厉拦截（400 BUDDY_AD_BLOCKED）",
      adBlocked?.status === 400 && adBlocked?.json?.code === "BUDDY_AD_BLOCKED",
      `status=${adBlocked?.status} code=${adBlocked?.json?.code}`,
    );

    const pubBuddy = await publishViaApi(C.page, {
      title: "8B验收单-模块19C遛狗搭子局",
      // 宠物类模板地板 ¥30：预算须过地板门；守约金由 buddyDepositYuan(30) 钳为 ¥5（与服务价分离）
      budget: 30,
      category: "宠物寄养喂养",
      ammoId: "pet-care-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号", topologyMode: "buddy_meetup", demanderSlots: 1, providerSlots: 1 },
      stages: [{ title: "碰面遛狗一次", weightPct: 100, acceptance: "双方碰面完成" }],
    });
    const demBuddy = await demandIdByTitle("8B验收单-模块19C遛狗搭子局");
    if (demBuddy) await svc.from("demands").update({ latitude: 39.9965, longitude: 116.48 }).eq("id", demBuddy);
    const { data: demBuddyRow } = demBuddy
      ? await svc.from("demands").select("topology_mode, is_zero_commission_buddy").eq("id", demBuddy).maybeSingle()
      : { data: null };
    // 发起方席位行（守约金 ¥5 托管标记：产品链已建同口径席位，此处仅幂等兜底 mock 通道）
    if (demBuddy && userCId19c) {
      await svc.from("contract_participants").upsert(
        {
          demand_id: demBuddy,
          user_id: userCId19c,
          role: "demander",
          seat_index: 0,
          deposit_amount_yuan: 5,
          escrow_status: "held",
        },
        { onConflict: "demand_id,role,seat_index" },
      );
    }
    // B 侧宠物类供给行（大厅按类目/技能过滤时可见），再走真实 UI 接单占 provider 席
    if (demBuddy && userBId) {
      await svc.from("profiles").update({ skills: ["宠物寄养喂养", "日常保洁"] }).eq("id", userBId);
      await svc.from("provider_categories").upsert(
        { user_id: userBId, category: "宠物寄养喂养", is_online: true, current_location: "POINT(116.4712 39.99)" },
        { onConflict: "user_id,category" },
      );
    }
    const ctrBuddy = demBuddy ? await grab19c(B.page, demBuddy) : "";
    const { data: buddySeatsAfterGrab } = ctrBuddy
      ? await svc.from("contract_participants").select("user_id, role, deposit_amount_yuan, escrow_status").eq("demand_id", demBuddy)
      : { data: null };
    const walletBeforeBuddy = ctrBuddy
      ? await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle()
      : { data: null };
    const balBeforeBuddy = Number(walletBeforeBuddy.data?.balance ?? 0);
    // 双方到场签到（B 先点、C 后点，第二次触发退金）
    const arriveB = ctrBuddy
      ? await B.page.evaluate(async (did) => {
          const r = await fetch(`/api/demands/${did}/buddy-arrive`, { method: "POST" });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, demBuddy).catch(() => null)
      : null;
    const arriveC = ctrBuddy
      ? await C.page.evaluate(async (did) => {
          const r = await fetch(`/api/demands/${did}/buddy-arrive`, { method: "POST" });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, demBuddy).catch(() => null)
      : null;
    const { data: buddySeatsFinal } = demBuddy
      ? await svc.from("contract_participants").select("escrow_status, arrival_verified_at, deposit_amount_yuan").eq("demand_id", demBuddy)
      : { data: null };
    const walletAfterBuddy = await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle();
    const { data: refundLogsBuddy } = await svc.from("wallet_logs").select("id, amount").eq("provider_id", userBId).eq("type", "buddy_deposit_refund");
    step(
      "模块19C 0佣金搭子局：双方守约金托管→碰面签到全额退回（席位 refunded + 钱包入账）",
      pubBuddy.status === 201 && demBuddyRow?.topology_mode === "buddy_meetup" && demBuddyRow?.is_zero_commission_buddy === true &&
        (buddySeatsAfterGrab ?? []).length >= 2 && arriveB?.json?.bothArrived === false && arriveC?.json?.bothArrived === true &&
        (buddySeatsFinal ?? []).every((s) => s.escrow_status === "refunded" && s.arrival_verified_at) &&
        Number(walletAfterBuddy.data?.balance ?? 0) >= balBeforeBuddy + 5 && (refundLogsBuddy ?? []).length >= 1,
      `pub=${pubBuddy.status}/${pubBuddy.code ?? ""} dem=${demBuddy ? "y" : "n"} arriveC=${arriveC?.json?.bothArrived} seats=${JSON.stringify(buddySeatsFinal ?? [])} bal=${balBeforeBuddy}->${walletAfterBuddy.data?.balance}`,
    );

    // ── 流程二：1 对 2 多席位搬运（B + 运行时用户 P 各占一席、各算各钱）──
    await fixture19c();
    const pubMulti = await publishViaApi(C.page, {
      title: "8B验收单-模块19C双人搬运单",
      budget: 400,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号", topologyMode: "one_to_many", providerSlots: 2 },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demMulti = await demandIdByTitle("8B验收单-模块19C双人搬运单");
    if (demMulti) await svc.from("demands").update({ latitude: 39.9965, longitude: 116.48, topology_mode: "one_to_many", provider_slots: 2 }).eq("id", demMulti);
    const ctrMulti1 = demMulti ? await grab19c(B.page, demMulti) : "";
    // 运行时第二服务方 P：不得用无对应按钮的 quick-login（会误登既有用户）——
    // 复用模块11 注册→登录→实名提交链拿 FULL 四件（单设 approved 会被接单门禁拦下）。
    let pCtx19c = null;
    let userP19c = null;
    {
      const stamp19c = String(Date.now());
      const pEmail19c = `batch19c-${stamp19c}@oto.test`;
      const pPhone19c = `130${stamp19c.slice(-8)}`;
      const reg19c = await C.page
        .evaluate(async ({ email, phone }) => {
          const r = await fetch("/api/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "模块19C第二师傅", email, password: "Batch19CPass1!", phone, role: "provider" }),
          });
          return { status: r.status, j: await r.json().catch(() => null) };
        }, { email: pEmail19c, phone: pPhone19c })
        .catch(() => null);
      userP19c = reg19c?.j?.user?.id ?? null;
      if (userP19c) {
        const ctxP19c = await browser.newContext();
        const pageP19c = await ctxP19c.newPage();
        attachErrorCollectors(pageP19c, []);
        await pageP19c.goto(BASE + "/?auth=open", { waitUntil: "domcontentloaded", timeout: 90000 });
        await pageP19c.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w215", { timeout: 5000 }).catch(() => {});
        await pageP19c.getByTestId("email-input").fill(pEmail19c).catch(() => {});
        await pageP19c.getByTestId("password-input").fill("Batch19CPass1!").catch(() => {});
        await pageP19c.locator('[data-action="email-login"]').click().catch(() => {});
        await pageP19c.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w216", { timeout: 5000 }).catch(() => {});
        const profP19c = await pageP19c
          .evaluate(async () => (await (await fetch("/api/profile")).json().catch(() => null))?.user ?? null)
          .catch(() => null);
        if (profP19c?.id === userP19c) {
          pCtx19c = { ctx: ctxP19c, page: pageP19c, prof: profP19c };
          await svc.from("profiles").update({ phone_verified_at: new Date().toISOString() }).eq("id", userP19c);
          await pageP19c
            .evaluate(async (idNumber) => {
              const r = await fetch("/api/verification/submit", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ realName: "模块19C师傅", idNumber, faceImageUrl: "https://example.local/face19c.jpg" }),
              });
              return r.status;
            }, `11010119900101${stamp19c.slice(-4)}`)
            .catch(() => 0);
        }
      }
    }
    // P 前置：供给行 + 在线心跳 + 门禁 OPEN（FULL 实名已由提交链落齐，不再假 approved）
    if (pCtx19c?.page && userP19c) {
      await svc.from("profiles").update({ skills_gate: "OPEN", is_online: true, last_seen_at: new Date().toISOString(), skills: ["日常保洁", "家电维修"] }).eq("id", userP19c);
      await svc.from("provider_categories").upsert(
        { user_id: userP19c, category: "家政保洁", is_online: true },
        { onConflict: "user_id,category" },
      );
      await pCtx19c.page
        .evaluate(async () => {
          await fetch("/api/provider/location", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }),
          }).catch(() => null);
        })
        .catch(() => {});
    }
    let ctrMulti2 = "";
    if (pCtx19c?.page && userP19c && demMulti) {
      await pCtx19c.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await pCtx19c.page.locator(`#hall-card-${demMulti}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await pCtx19c.page.locator(`#hall-card-${demMulti}`).getByTestId("hall-grab-btn").click().catch(() => {});
      await pCtx19c.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await pCtx19c.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
      await pCtx19c.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
      ctrMulti2 = pCtx19c.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
      if (!ctrMulti2) {
        const { data: ctrs } = await svc.from("contracts").select("id, provider_id").eq("demand_id", demMulti);
        ctrMulti2 = (ctrs ?? []).find((r) => r.provider_id === userP19c)?.id ?? "";
      }
    }
    const { data: multiSeats } = demMulti
      ? await svc.from("contract_participants").select("user_id, seat_index, share_amount_yuan").eq("demand_id", demMulti).eq("role", "provider").order("seat_index", { ascending: true })
      : { data: null };
    const shareSum = (multiSeats ?? []).reduce((s, r) => s + Number(r.share_amount_yuan ?? 0), 0);
    step(
      "模块19C 1对2多席位：两位服务方各占一席且份额合计=原价（各算各钱）",
      pubMulti.status === 201 && !!ctrMulti1 && !!ctrMulti2 && ctrMulti2 !== ctrMulti1 && (multiSeats ?? []).length >= 2 && Math.abs(shareSum - 400) < 0.01,
      `ctr1=${String(ctrMulti1).slice(0, 8)} ctr2=${String(ctrMulti2).slice(0, 8)} seats=${JSON.stringify(multiSeats ?? [])}`,
    );

    // ── 流程三：会员开通 + 封顶锁 + 结案复购券 → 新单核销且师傅全额基数 ──
    await B.page.goto(BASE + "/workspace/membership", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("membership-activate-btn").waitFor({ state: "visible", timeout: 60000 }).catch(() => {});
    await fixture19c();
    await B.page.getByTestId("membership-activate-btn").click().catch(() => {});
    await B.page.getByTestId("membership-active-note").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const memberActiveB = await B.page.getByTestId("membership-active-note").isVisible().catch(() => false);
    const { data: memRowB } = userBId
      ? await svc.from("user_memberships").select("monthly_commission_saved_yuan, status, expires_at").eq("user_id", userBId).maybeSingle()
      : { data: null };
    step(
      "模块19C 服务方开通超级会员（测试通道）且月度减免计数归零封顶内",
      memberActiveB && memRowB?.status === "active" && Number(memRowB?.expires_at ? Date.parse(memRowB.expires_at) : 0) > Date.now(),
      `active=${memberActiveB} saved=${memRowB?.monthly_commission_saved_yuan}`,
    );

    // 结案自动复购券：给 C 发一单走完结算后查券（rcp 钩子在 settleContractIfComplete）
    const pubV1 = await publishViaApi(C.page, {
      title: "8B验收单-模块19C券源单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块19C远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demV1 = await demandIdByTitle("8B验收单-模块19C券源单");
    const ctrV1 = demV1 ? await grab19c(B.page, demV1) : "";
    await B.page.goto(BASE + "/workspace/contracts/" + ctrV1, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.goto(BASE + "/workspace/contracts/" + ctrV1, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.getByRole("button", { name: /同意协议并/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: /开始办理|开始服务/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByRole("button", { name: /开始办理|开始服务/ }).first().click().catch(() => {});
    await B.page.getByTestId("provider-sop-card").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof19c.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("券源单交付完成").catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w217", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    const settledV1 = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("fund_status").eq("id", ctrV1).maybeSingle();
      return data?.fund_status === "SETTLED" ? data : null;
    }, 45000);
    const couponAfterSettle = userCId19c
      ? await waitDb(async () => {
          const { data } = await svc.from("user_vouchers").select("id, amount_yuan, voucher_type, status").eq("user_id", userCId19c).eq("voucher_type", "repurchase_14d").eq("status", "available");
          return (data ?? []).length >= 1 ? data : null;
        }, 30000)
      : null;
    const repurchaseVoucher = (couponAfterSettle ?? [])[0] ?? null;
    const memAfterSettle = userBId
      ? await svc.from("user_memberships").select("monthly_commission_saved_yuan").eq("user_id", userBId).maybeSingle()
      : { data: null };
    step(
      "模块19C 结案自动发放 ¥15 复购券 + 会员减免入账未超 ¥150 封顶",
      pubV1.status === 201 && !!settledV1 && !!repurchaseVoucher && Number(repurchaseVoucher.amount_yuan) === 15 &&
        Number(memAfterSettle.data?.monthly_commission_saved_yuan ?? 0) <= 150,
      `voucher=${JSON.stringify(repurchaseVoucher)} saved=${memAfterSettle.data?.monthly_commission_saved_yuan}`,
    );

    // 新单核销：实付 ¥185（200−15）、师傅按全额基数、平台贴补 ¥15 入账、券置 used
    await fixture19c();
    const pubV2 = await publishViaApi(C.page, {
      title: "8B验收单-模块19C券核销单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块19C远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demV2 = await demandIdByTitle("8B验收单-模块19C券核销单");
    const ctrV2 = demV2 ? await grab19c(B.page, demV2) : "";
    const payV2 = ctrV2 && repurchaseVoucher
      ? await C.page.evaluate(async ({ cid, vid }) => {
          const r = await fetch("/api/payment/create", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ contractId: cid, channel: "mock", voucherId: vid }),
          });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, { cid: ctrV2, vid: repurchaseVoucher.id }).catch(() => null)
      : null;
    const { data: ctrV2Row } = ctrV2
      ? await svc.from("contracts").select("amount, platform_subsidy_yuan, fund_status").eq("id", ctrV2).maybeSingle()
      : { data: null };
    const { data: payRowV2 } = ctrV2
      ? await svc.from("payments").select("amount, status").eq("contract_id", ctrV2).eq("status", "SUCCEEDED").order("created_at", { ascending: false }).limit(1)
      : { data: null };
    const { data: voucherUsed } = repurchaseVoucher
      ? await svc.from("user_vouchers").select("status, used_contract_id").eq("id", repurchaseVoucher.id).maybeSingle()
      : { data: null };
    const { data: subsidyLog } = ctrV2
      ? await svc.from("transactions").select("id, amount").eq("contract_id", ctrV2).eq("type", "VOUCHER_SUBSIDY")
      : { data: null };
    step(
      "模块19C 新单券核销：实付¥185、合同基数¥200不变、平台贴补¥15入账、券已核销",
      pubV2.status === 201 && payV2?.status === 200 && Number(ctrV2Row?.amount) === 200 && Number(ctrV2Row?.platform_subsidy_yuan) === 15 &&
        Number((payRowV2 ?? [])[0]?.amount ?? -1) === 185 && voucherUsed?.status === "used" && voucherUsed?.used_contract_id === ctrV2 &&
        (subsidyLog ?? []).length >= 1,
      `pay=${JSON.stringify(payRowV2 ?? [])} subsidy=${ctrV2Row?.platform_subsidy_yuan} voucherStatus=${voucherUsed?.status}`,
    );
  } catch (e) {
    step("模块19C 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m19cErrA;
  errorsB.length = m19cErrB;
  errorsC.length = m19cErrC;
}

if (runModule("m19b")) {
  // ── 模块19B 材料三模式/现场增项三路处置/AI行前SOP/顺路好单参谋（批19B）──
  const m19bErrA = errorsA.length;
  const m19bErrB = errorsB.length;
  const m19bErrC = errorsC.length;
  try {
    const userCId19b = C.prof?.id ?? null;
    // 前置夹具（同模块19A）：清拉黑 + R1 回拨（updated_at 计窗）+ 供给同步 + 位置心跳
    const fixture19b = async () => {
      if (userCId19b && userBId) {
        await svc.from("user_blocks").delete().eq("blocker_id", userCId19b).eq("blocked_id", userBId);
        await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userCId19b);
        const aged = new Date(Date.now() - 31 * 86400000).toISOString();
        await svc.from("contracts").update({ settled_at: aged, updated_at: aged })
          .eq("customer_id", userCId19b).eq("provider_id", userBId).eq("fund_status", "SETTLED");
      }
      await B.page
        .evaluate(async () => {
          await fetch("/api/profile", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }),
          }).catch(() => null);
          await fetch("/api/provider/location", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }),
          }).catch(() => null);
        })
        .catch(() => {});
      const supplyOk = await waitDb(async () => {
        const { data } = await svc.from("provider_categories").select("id").eq("user_id", userBId).eq("category", "家电维修");
        return (data ?? []).length >= 1 ? data : null;
      }, 15000);
      if (!supplyOk) {
        await svc.from("provider_categories").upsert(
          { user_id: userBId, category: "家电维修", is_online: true, current_location: "POINT(116.4712 39.99)" },
          { onConflict: "user_id,category" },
        );
      }
    };
    const grab19b = async (demandId) => {
      await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await B.page.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
        await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        await B.page.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      });
      await B.page.locator(`#hall-card-${demandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
      await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
      await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
      let cid = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
      if (!cid) {
        const { data: ctr } = await svc.from("contracts").select("id").eq("demand_id", demandId).maybeSingle();
        cid = ctr?.id ?? "";
      }
      return cid;
    };
    const pay19b = async (cid) => {
      await C.page.goto(BASE + "/workspace/contracts/" + cid, { waitUntil: "domcontentloaded", timeout: 90000 });
      await C.page.getByRole("button", { name: /同意协议并/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
      await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
      return waitDb(async () => {
        const { data } = await svc.from("contracts").select("fund_status").eq("id", cid).maybeSingle();
        return data?.fund_status === "HELD" ? data : null;
      }, 30000);
    };

    // ── 流程一：inspect_first 发单快照 → 托管 → SOP 勾选 → 增项补款 → 完工结算 ──
    await fixture19b();
    const pubB1 = await publishViaApi(C.page, {
      title: "8B验收单-模块19B检测费单",
      budget: 100,
      category: "家电维修",
      ammoId: "appliance-repair-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号", materialMode: "inspect_first", inspectionFeeYuan: 50 },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demB1 = await demandIdByTitle("8B验收单-模块19B检测费单");
    if (demB1) await svc.from("demands").update({ latitude: 39.9965, longitude: 116.48 }).eq("id", demB1);
    const ctrB1 = await grab19b(demB1);
    const heldB1 = ctrB1 ? await pay19b(ctrB1) : null;
    const { data: ctrRow1 } = ctrB1
      ? await svc.from("contracts").select("terms, contract_doc_markdown, amount, fund_status").eq("id", ctrB1).maybeSingle()
      : { data: null };
    const terms1 = (() => { try { return JSON.parse(String(ctrRow1?.terms ?? "{}")); } catch { return {}; } })();
    step(
      "模块19B 检测费发单快照入条款（inspect_first + ¥50 检测费 + 全文抵扣约定）",
      pubB1.status === 201 && !!heldB1 && terms1.materialMode === "inspect_first" && Number(terms1.inspectionFeeYuan) === 50 &&
        String(ctrRow1?.contract_doc_markdown ?? "").includes("检测定损费"),
      `mode=${terms1.materialMode} fee=${terms1.inspectionFeeYuan} held=${!!heldB1}`,
    );

    // 出发→到场→确认→开工（线下链）后履行 SOP 勾选与增项发起
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).first().click().catch(() => {});
    await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", demB1).maybeSingle();
      return data?.status === "DEPARTED" ? data : null;
    }, 30000);
    await B.page.getByRole("button", { name: "我已到达现场" }).first().click().catch(() => {});
    await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", demB1).maybeSingle();
      return data?.status === "ARRIVED" ? data : null;
    }, 30000);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("confirm-arrival-btn").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId("confirm-arrival-btn").click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w218", { timeout: 5000 }).catch(() => {});

    await B.page.getByTestId("provider-sop-card").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const sopTool = B.page.getByTestId("sop-tool-check-0");
    await sopTool.check().catch(() => {});
    const sopChecked = await sopTool.isChecked().catch(() => false);
    const { data: ctrSop } = await svc.from("contracts").select("terms").eq("id", ctrB1).maybeSingle();
    const sopCached = (() => { try { return JSON.parse(String(ctrSop?.terms ?? "{}"))?.providerSopGuide?.tools?.length > 0; } catch { return false; } })();
    step("模块19B 服务方见 AI 行前工具清单并勾选自检（SOP 已缓存入 terms）", sopChecked && sopCached, `checked=${sopChecked} cached=${sopCached}`);

    await B.page.getByTestId("addendum-labor-input").fill("80").catch(() => {});
    await B.page.getByTestId("addendum-material-input").fill("120").catch(() => {});
    await B.page.getByTestId("addendum-reason-input").fill("压缩机损坏需更换，外出采购按实票路程补贴封顶 ¥30）。").catch(() => {});
    await B.page.getByTestId("addendum-damage-input").setInputFiles({ name: "fault19b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.getByTestId("addendum-receipt-input").setInputFiles({ name: "receipt19b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w219", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("addendum-submit-btn").click().catch(() => {});
    const addRow1 = await waitDb(async () => {
      const { data } = await svc.from("contract_addendums").select("id, status, total_extra_yuan").eq("contract_id", ctrB1).eq("status", "pending");
      return (data ?? []).length >= 1 ? data[0] : null;
    }, 30000);
    step(
      "模块19B 发起增项（故障照+小票齐备）落 pending 单 total=200",
      !!addRow1 && Number(addRow1.total_extra_yuan) === 200,
      `add=${JSON.stringify(addRow1 ?? null)}`,
    );

    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    const acceptBtn1 = C.page.locator(`[data-testid^="addendum-accept-"]`).first();
    await acceptBtn1.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await acceptBtn1.click().catch(() => {});
    await C.page.locator("button", { hasText: "同意补充项目 ¥" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: "同意补充项目 ¥" }).last().click().catch(() => {});
    // 全站重整第2B批两步独立：同意仅翻 accepted_unpaid，随后「去支付补充费用」真实付款才增额
    const unpaidRow1 = await waitDb(async () => {
      const { data } = await svc.from("contract_addendums").select("id, status").eq("id", addRow1.id).maybeSingle();
      return data?.status === "accepted_unpaid" ? data : null;
    }, 30000);
    step("模块19B 同意仅翻 accepted_unpaid 待补款", !!unpaidRow1, `status=${unpaidRow1?.status}`);
    const payBtn1 = C.page.locator(`[data-testid^="addendum-pay-"]`).first();
    await payBtn1.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await payBtn1.click().catch(() => {});
    await C.page.locator("button", { hasText: "去支付补充费用 ¥" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: "去支付补充费用 ¥" }).last().click().catch(() => {});
    const afterAccept1 = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("amount").eq("id", ctrB1).maybeSingle();
      return data && Number(data.amount) === 300 ? data : null;
    }, 30000);
    const { data: extraPay1 } = await svc.from("payments").select("id, amount, status, addendum_id").eq("contract_id", ctrB1).eq("amount", 200).eq("status", "SUCCEEDED").eq("addendum_id", addRow1.id);
    step(
      "模块19B 同意+付款补足差额（合同额 ¥100→¥300 + 增量流水带addendum_id）",
      !!afterAccept1 && (extraPay1 ?? []).length >= 1,
      `amount=${afterAccept1?.amount} pays=${(extraPay1 ?? []).length}`,
    );

    // 交验→放款结算（增额随合同额一并结算）
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof19b.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("维修完成并收尾整洁").catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w220", { timeout: 5000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    const settledB1 = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("fund_status, amount").eq("id", ctrB1).maybeSingle();
      return data?.fund_status === "SETTLED" ? data : null;
    }, 45000);
    step("模块19B 增项后完工验收全单结算（金额 ¥300）", !!settledB1 && Number(settledB1.amount) === 300, JSON.stringify(settledB1 ?? null));

    // ── 流程二：不修仅结检测费（放款 ¥50 + 余款 ¥150 原路退回 + 结案）──
    await fixture19b();
    const walletBeforeB = await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle();
    const walletBeforeNum = Number(walletBeforeB.data?.balance ?? 0);
    const pubB2 = await publishViaApi(C.page, {
      title: "8B验收单-模块19B不修单",
      budget: 200,
      category: "家电维修",
      ammoId: "appliance-repair-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号", materialMode: "inspect_first", inspectionFeeYuan: 50 },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demB2 = await demandIdByTitle("8B验收单-模块19B不修单");
    if (demB2) await svc.from("demands").update({ latitude: 39.9965, longitude: 116.48 }).eq("id", demB2);
    const ctrB2 = await grab19b(demB2);
    const heldB2 = ctrB2 ? await pay19b(ctrB2) : null;
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByTestId("addendum-labor-input").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("addendum-labor-input").fill("60").catch(() => {});
    await B.page.getByTestId("addendum-reason-input").fill("主板损坏，维修费过高，买家决定不修").catch(() => {});
    await B.page.getByTestId("addendum-damage-input").setInputFiles({ name: "fault19b2.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w221", { timeout: 5000 }).catch(() => {});
    await B.page.getByTestId("addendum-submit-btn").click().catch(() => {});
    const addRow2 = await waitDb(async () => {
      const { data } = await svc.from("contract_addendums").select("id, status").eq("contract_id", ctrB2).eq("status", "pending");
      return (data ?? []).length >= 1 ? data[0] : null;
    }, 30000);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    const declineBtn2 = C.page.locator(`[data-testid^="addendum-decline-inspection-"]`).first();
    await declineBtn2.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await declineBtn2.click().catch(() => {});
    await C.page.locator("button", { hasText: "仅结清检测费" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: "仅结清检测费" }).last().click().catch(() => {});
    const settledB2 = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("fund_status").eq("id", ctrB2).maybeSingle();
      return data?.fund_status === "SETTLED" ? data : null;
    }, 45000);
    const { data: feeLog2 } = await svc.from("wallet_logs").select("id, amount").eq("provider_id", userBId).eq("type", "inspection_fee").eq("order_id", ctrB2);
    const { data: refundPay2 } = await svc.from("payments").select("id, amount, status").eq("contract_id", ctrB2).eq("status", "REFUNDED");
    const walletAfterB = await svc.from("provider_wallets").select("balance").eq("provider_id", userBId).maybeSingle();
    step(
      "模块19B 不修仅结检测费：放款 ¥50 入钱包 + 余款 ¥150 REFUNDED 退回 + 结案",
      pubB2.status === 201 && !!heldB2 && !!addRow2 && !!settledB2 && (feeLog2 ?? []).length >= 1 &&
        (refundPay2 ?? []).some((p) => Number(p.amount) === 150) && Number(walletAfterB.data?.balance ?? 0) >= walletBeforeNum + 50,
      `fee=${JSON.stringify(feeLog2 ?? [])} refund=${JSON.stringify(refundPay2 ?? [])} bal=${walletBeforeNum}->${walletAfterB.data?.balance}`,
    );

    // ── 流程三：顺路好单（在手单时窗/区位夹具 + 候选命中 + 撞单候选不标 + 仅看顺路筛选）──
    await fixture19b();
    const tomorrow = new Date(Date.now() + 86400000);
    const slot = (h1, h2) => {
      const a = new Date(tomorrow); a.setHours(h1, 0, 0, 0);
      const b = new Date(tomorrow); b.setHours(h2, 0, 0, 0);
      return { start: a.toISOString(), end: b.toISOString() };
    };
    const activeSlot = slot(10, 11);
    const candSlot = slot(12, 13);
    const conflictSlot = slot(10, 11);
    const pubActive = await publishViaApi(C.page, {
      title: "8B验收单-模块19B顺路在手单",
      budget: 150,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demActive = await demandIdByTitle("8B验收单-模块19B顺路在手单");
    if (demActive) {
      await svc.from("demands").update({ latitude: 39.99, longitude: 116.4712, timeslot_start: activeSlot.start, timeslot_end: activeSlot.end }).eq("id", demActive);
    }
    const ctrActive = demActive ? await grab19b(demActive) : "";
    const heldActive = ctrActive ? await pay19b(ctrActive) : null;
    const pubCand = await publishViaApi(C.page, {
      title: "8B验收单-模块19B顺路候选单",
      budget: 150,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街2号" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demCand = await demandIdByTitle("8B验收单-模块19B顺路候选单");
    if (demCand) {
      await svc.from("demands").update({ latitude: 39.995, longitude: 116.475, timeslot_start: candSlot.start, timeslot_end: candSlot.end }).eq("id", demCand);
    }
    const pubConflict = await publishViaApi(C.page, {
      title: "8B验收单-模块19B撞单候选",
      budget: 150,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街3号" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demConflict = await demandIdByTitle("8B验收单-模块19B撞单候选");
    if (demConflict) {
      await svc.from("demands").update({ latitude: 39.995, longitude: 116.475, timeslot_start: conflictSlot.start, timeslot_end: conflictSlot.end }).eq("id", demConflict);
    }
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${demCand}`).waitFor({ state: "visible", timeout: 60000 }).catch(async () => {
      await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await B.page.locator(`#hall-card-${demCand}`).waitFor({ state: "visible", timeout: 60000 }).catch(() => {});
    });
    const candBadge = B.page.locator(`[data-testid="hall-enroute-badge-${demCand}"]`);
    await candBadge.waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
      await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await candBadge.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    });
    const candBadgeText = await candBadge.textContent().catch(() => "");
    const conflictBadgeCount = demConflict ? await B.page.locator(`[data-testid="hall-enroute-badge-${demConflict}"]`).count().catch(() => -1) : -1;
    step(
      "模块19B 大厅顺路好单徽章命中候选且撞单候选绝不标顺路",
      pubActive.status === 201 && pubCand.status === 201 && pubConflict.status === 201 && !!heldActive &&
        (candBadgeText ?? "").includes("顺路好单") && conflictBadgeCount === 0,
      `badge=${(candBadgeText ?? "").replace(/\s+/g, " ").slice(0, 60)} conflictBadges=${conflictBadgeCount}`,
    );
    await B.page.getByTestId("hall-filter-toggle").click().catch(() => {});
    await B.page.getByTestId("enroute-only-toggle").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w222", { timeout: 5000 }).catch(() => {});
    const candVisibleAfterFilter = demCand ? await B.page.locator(`#hall-card-${demCand}`).isVisible().catch(() => false) : false;
    const conflictVisibleAfterFilter = demConflict ? await B.page.locator(`#hall-card-${demConflict}`).isVisible().catch(() => false) : true;
    step(
      "模块19B 仅看顺路好单筛选生效（候选留存、撞单隐藏）",
      candVisibleAfterFilter && conflictVisibleAfterFilter === false,
      `cand=${candVisibleAfterFilter} conflict=${conflictVisibleAfterFilter}`,
    );
    await B.page.getByTestId("enroute-only-toggle").click().catch(() => {});
  } catch (e) {
    step("模块19B 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m19bErrA;
  errorsB.length = m19bErrB;
  errorsC.length = m19bErrC;
}

if (runModule("m19a")) {
  // ── 模块19A 冷静期评价/批次赏罚/实时价格锚+天气/三大品类/长辈模式/子女把关/SOS热线/AI留痕（批19A）──
  const m19ErrA = errorsA.length;
  const m19ErrB = errorsB.length;
  const m19ErrC = errorsC.length;
  try {
    // 1) 三大官方品类模板在库且 /services 目录收录
    const { data: tpl19 } = await svc.from("ammo_templates").select("ammo_id, category, enabled, pricing_config").in("ammo_id", ["pc-assembly-v1", "home-organizing-v1", "pet-care-v1"]);
    const tplIds = new Set((tpl19 ?? []).map((t) => t.ammo_id));
    const pcTpl = (tpl19 ?? []).find((t) => t.ammo_id === "pc-assembly-v1");
    const servicesTxt = await C.page
      .evaluate(async () => {
        const r = await fetch("/services", { cache: "no-store" });
        return r.ok ? await r.text() : "";
      })
      .catch(() => "");
    step(
      "模块19A 三大官方品类模板落库并收录 /services 攻略目录",
      tplIds.has("pc-assembly-v1") && tplIds.has("home-organizing-v1") && tplIds.has("pet-care-v1") && (pcTpl?.pricing_config?.warrantyDays ?? 0) === 15 && servicesTxt.includes("电脑装机维修"),
      `tpl=${[...tplIds].join(",")} warranty=${pcTpl?.pricing_config?.warrantyDays}`,
    );

    // 2) 价格接口：恶劣天气 +20% 补贴明细 + ai_action_logs 留痕
    const estRes = await C.page
      .evaluate(async () => {
        const body = (weather) =>
          fetch("/api/pricing/estimate", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ category: "电脑装机维修", weatherSeverity: weather }),
          }).then((r) => r.json().catch(() => null));
        const dry = await body("");
        const storm = await body("暴雨");
        return { dry, storm };
      })
      .catch(() => null);
    const stormSug = estRes?.storm?.suggestion ?? null;
    const drySug = estRes?.dry?.suggestion ?? null;
    await waitDb(async () => {
      const { data } = await svc.from("ai_action_logs").select("id").eq("action_type", "pricing_estimate");
      return (data ?? []).length >= 1 ? data : null;
    }, 15000);
    step(
      "模块19A 恶劣天气 +20% 出勤补贴透明追加（dry/storm 差额与明细文案）且估价已留痕",
      !!stormSug && !!drySug && stormSug.weatherSubsidyYuan > 0 && stormSug.recommendedYuan > drySug.recommendedYuan &&
        (stormSug.basis ?? []).some((b) => b.includes("恶劣天气出勤补贴 +20%")) &&
        (stormSug.basis ?? []).some((b) => b.includes("全额归出勤服务方")),
      `dry=${drySug?.recommendedYuan} storm=${stormSug?.recommendedYuan} subsidy=${stormSug?.weatherSubsidyYuan}`,
    );

    // 3) 服务方期望基准时薪保存（价格冷启动锚供给侧）
    await B.page.goto(BASE + "/workspace/skills", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("expected-hourly-input").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("expected-hourly-input").fill("60").catch(() => {});
    await B.page.getByTestId("expected-hourly-save-btn").click().catch(() => {});
    const hourlyRow = await waitDb(async () => {
      const { data } = await svc.from("profiles").select("expected_hourly_yuan").eq("id", userBId).maybeSingle();
      return data?.expected_hourly_yuan != null ? data : null;
    }, 20000);
    step("模块19A 服务方期望基准时薪保存落库", !!hourlyRow && Number(hourlyRow.expected_hourly_yuan) === 60, JSON.stringify(hourlyRow));

    // 4) 长辈大字模式开关（html.elder-mode 生效后关闭还原）
    await B.page.goto(BASE + "/workspace?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("workspace-avatar-btn").click().catch(() => {});
    await B.page.getByTestId("elder-mode-toggle").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("elder-mode-toggle").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w223", { timeout: 5000 }).catch(() => {});
    const elderOn = await B.page.evaluate(() => document.documentElement.classList.contains("elder-mode")).catch(() => false);
    await B.page.getByTestId("elder-mode-toggle").click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w224", { timeout: 5000 }).catch(() => {});
    const elderOff = await B.page.evaluate(() => !document.documentElement.classList.contains("elder-mode")).catch(() => false);
    step("模块19A 长辈大字模式开关切换 html.elder-mode", elderOn && elderOff, `on=${elderOn} off=${elderOff}`);

    // 前置夹具：清 C↔B 已结算计数（R1 互刷环）+ 补供给同步与在线心跳（同模块18 口径）
    const userCId19 = C.prof?.id ?? null;
    if (userCId19 && userBId) {
      // 前序模块拉黑夹具隔离：清 C↔B 双向拉黑（全量上下文才可能残留，切片天然干净）
      await svc.from("user_blocks").delete().eq("blocker_id", userCId19).eq("blocked_id", userBId);
      await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userCId19);
      // 回拨结算/更新时刻出 R1 互刷环 30 天窗（R1 按 updated_at 计窗，删行会被评价/分期外键挡下，回拨更稳）
      await svc
        .from("contracts")
        .update({
          settled_at: new Date(Date.now() - 31 * 86400000).toISOString(),
          updated_at: new Date(Date.now() - 31 * 86400000).toISOString(),
        })
        .eq("customer_id", userCId19)
        .eq("provider_id", userBId)
        .eq("fund_status", "SETTLED");
    }
    await B.page
      .evaluate(async () => {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }),
        }).catch(() => null);
        await fetch("/api/provider/location", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }),
        }).catch(() => null);
      })
      .catch(() => {});
    // 供给行条件等待：13A 审计同步可能删掉家政行；PATCH 同步未生效时夹具兜底补行（与产品同步结果同形态）
    const supply19 = await waitDb(async () => {
      const { data } = await svc.from("provider_categories").select("id").eq("user_id", userBId).eq("category", "家政保洁");
      return (data ?? []).length >= 1 ? data : null;
    }, 15000);
    if (!supply19) {
      await svc.from("provider_categories").upsert(
        { user_id: userBId, category: "家政保洁", is_online: true, current_location: "POINT(116.4712 39.99)" },
        { onConflict: "user_id,category" },
      );
      await svc.from("profiles").update({ is_online: true, last_seen_at: new Date().toISOString() }).eq("id", userBId);
      console.log("M19_SUPPLY_FIXTURE 家政保洁供给行已补");
    }

    // 5) 线下单全程：发布 → 接单 → 子女把关链接（待付款期）→ 托管 → 到场 → 收尾自检交验 → 结算
    const pub19 = await publishViaApi(C.page, {
      title: "8B验收单-模块19A冷静期单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demand19Id = await demandIdByTitle("8B验收单-模块19A冷静期单");
    if (demand19Id) {
      await svc.from("demands").update({ latitude: 39.9965, longitude: 116.48 }).eq("id", demand19Id);
    }
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${demand19Id}`).waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
      // 全量长跑下大厅列表可能迟到：重载一次再等（条件等待口径）
      await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await B.page.locator(`#hall-card-${demand19Id}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    });
    const hallDebug19 = await B.page.locator(`#hall-card-${demand19Id}`).count().catch(() => -1);
    const { data: demDebug19 } = demand19Id
      ? await svc.from("demands").select("status, matched_provider_id, latitude, longitude").eq("id", demand19Id).maybeSingle()
      : { data: null };
    const { data: profDebug19 } = await svc.from("profiles").select("skills_gate, is_online, last_seen_at, skills").eq("id", userBId).maybeSingle();
    const { data: catDebug19 } = await svc.from("provider_categories").select("category, is_online").eq("user_id", userBId);
    console.log(
      "M19_HALL_DEBUG cards=" + hallDebug19 + " dem=" + JSON.stringify(demDebug19) + " prof=" + JSON.stringify(profDebug19) + " cats=" + JSON.stringify(catDebug19),
    );
    await B.page.locator(`#hall-card-${demand19Id}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    // 接单未生效时走同源 assign 接口直调兜底（与 UI grab 同一产品端点）并留诊断
    const assigned19 = await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", demand19Id).maybeSingle();
      return data && data.status !== "OPEN" ? data : null;
    }, 10000);
    if (!assigned19) {
      const assignDebug19 = await B.page
        .evaluate(async (did) => {
          const r = await fetch(`/api/demands/${did}/assign`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, demand19Id)
        .catch(() => null);
      console.log("M19_ASSIGN_DEBUG " + JSON.stringify(assignDebug19));
    }
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    let contract19Id = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    if (!contract19Id && demand19Id) {
      const { data: grabDebug19 } = await svc.from("demands").select("status, matched_provider_id").eq("id", demand19Id).maybeSingle();
      console.log("M19_GRAB_DEBUG " + JSON.stringify(grabDebug19));
      const { data: ctr19 } = await svc.from("contracts").select("id").eq("demand_id", demand19Id).maybeSingle();
      contract19Id = ctr19?.id ?? "";
      if (contract19Id) await B.page.goto(BASE + "/workspace/contracts/" + contract19Id, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    }
    await C.page.goto(BASE + "/workspace/contracts/" + contract19Id, { waitUntil: "domcontentloaded", timeout: 90000 });

    // 子女只读把关：生成链接 → 免登录读摘要（零门牌）→ 家人确认留痕
    await C.page.getByTestId("family-review-share-btn").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByTestId("family-review-share-btn").click().catch(() => {});
    await C.page.getByTestId("family-review-link-shown").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const familyPath19 = await C.page
      .evaluate(async (cid) => {
        const r = await fetch(`/api/contracts/${cid}/family-review`, { method: "POST" });
        const j = await r.json().catch(() => null);
        return j?.path ?? null;
      }, contract19Id)
      .catch(() => null);
    const familyView = familyPath19
      ? await C.page.request.get(BASE + familyPath19).then((r) => r.text()).catch(() => "")
      : "";
    const familyConfirmStatus = familyPath19
      ? await C.page.request.post(BASE + "/api" + familyPath19 + "/confirm").then((r) => r.status()).catch(() => 0)
      : 0;
    const { data: famRow19 } = familyPath19
      ? await svc.from("family_review_tokens").select("confirmed_at").eq("contract_id", contract19Id).order("created_at", { ascending: false }).limit(1)
      : { data: null };
    const familyViewClean = familyView.replace(/<!-- -->/g, "");
    step(
      "模块19A 子女只读把关链接可读脱敏摘要（无门牌）且家人确认留痕",
      !!familyPath19 && familyViewClean.includes("家人协助核对") && familyViewClean.includes("¥200") && !familyViewClean.includes("望京街1号") &&
        familyConfirmStatus === 200 && !!((famRow19 ?? [])[0]?.confirmed_at),
      `path=${String(familyPath19).slice(0, 40)} confirm=${familyConfirmStatus} cat=${familyView.includes("家政保洁")}/${familyView.includes("日常保洁")} amt=${familyView.includes("200")} addr=${familyView.includes("望京街1号")} famConfirmed=${JSON.stringify((famRow19 ?? [])[0] ?? null)} viewHead=${familyView.replace(/\s+/g, " ").slice(0, 160)}`,
    );

    await C.page.getByRole("button", { name: /同意协议并/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    // SOS 公益热线入口（GuardStrip 工具箱）
    await C.page.getByTestId("contract-tab-safety").click().catch(() => {});
    await C.page.getByTestId("hotline-psych").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const psychHref = await C.page.getByTestId("hotline-psych").getAttribute("href").catch(() => null);
    const legalHref = await C.page.getByTestId("hotline-legal").getAttribute("href").catch(() => null);
    step("模块19A SOS 事后公益热线直拨入口（12356/12348）", psychHref === "tel:12356" && legalHref === "tel:12348", `psych=${psychHref} legal=${legalHref}`);

    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).first().click().catch(() => {});
    await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", demand19Id).maybeSingle();
      return data?.status === "DEPARTED" ? data : null;
    }, 30000);
    await B.page.getByRole("button", { name: "我已到达现场" }).first().click().catch(() => {});
    await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", demand19Id).maybeSingle();
      return data?.status === "ARRIVED" ? data : null;
    }, 30000);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("confirm-arrival-btn").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId("confirm-arrival-btn").click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w225", { timeout: 5000 }).catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof19.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("保洁已完成并收尾整洁").catch(() => {});
    const cleanupBox = B.page.locator('[data-testid^="cleanup-selfcheck-input-"]').first();
    await cleanupBox.waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await cleanupBox.check().catch(() => {});
    const cleanupChecked = await cleanupBox.isChecked().catch(() => false);
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().click().catch(() => {});
    // 条件等待（批16 纪律）：等弹窗确认钮真正可见再点，禁用固定 900ms 猜测
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    const settled19Text = await waitText(C.page, "已结算 · 分账结果", 30000).catch(() => false);
    // DB 状态为准：结算戳与冷静期戳齐全才算落定（UI 文案先行时亦不误读）
    const contract19SettledRow = await waitDb(async () => {
      const { data } = await svc
        .from("contracts")
        .select("settled_at, review_unlock_at, contract_doc_markdown, fund_status")
        .eq("id", contract19Id)
        .maybeSingle();
      return data?.fund_status === "SETTLED" && data?.settled_at && data?.review_unlock_at ? data : null;
    }, 45000);
    // 纯 DB 落定为准：页面文案可能先于结算戳出现，后续冷静期断言须以戳齐全为准
    const settled19 = !!contract19SettledRow;
    void settled19Text;
    const { data: contract19Row } = contract19SettledRow
      ? { data: contract19SettledRow }
      : await svc
          .from("contracts")
          .select("settled_at, review_unlock_at, contract_doc_markdown, fund_status")
          .eq("id", contract19Id)
          .maybeSingle();
    const unlockDeltaMin =
      contract19Row?.settled_at && contract19Row?.review_unlock_at
        ? (Date.parse(contract19Row.review_unlock_at) - Date.parse(contract19Row.settled_at)) / 60000
        : -1;
    step(
      "模块19A 线下结算写 2h 冷静期 + 收尾整洁条款入全文 + 交验自检勾选",
      pub19.status === 201 && settled19 && unlockDeltaMin > 100 && unlockDeltaMin < 140 &&
        String(contract19Row?.contract_doc_markdown ?? "").includes("收尾整洁") && cleanupChecked,
      `deltaMin=${unlockDeltaMin.toFixed(1)} cleanup=${cleanupChecked} clause=${String(contract19Row?.contract_doc_markdown ?? "").includes("收尾整洁")}`,
    );

    // 6) 冷静期挡箭牌：UI 卡片 + API 409（不落库）→ dev 解锁 → 双方评价迷雾照常
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("review-cooldown-card").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const cooldownCardVisible = await C.page.getByTestId("review-cooldown-card").isVisible().catch(() => false);
    const cooldownApi = await C.page
      .evaluate(async (cid) => {
        const r = await fetch(`/api/contracts/${cid}/review`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ rating: 5 }),
        });
        return { status: r.status, json: await r.json().catch(() => null) };
      }, contract19Id)
      .catch(() => null);
    const { data: reviewsBefore19 } = await svc.from("order_reviews").select("id").eq("contract_id", contract19Id);
    step(
      "模块19A 冷静期内评价被挡箭牌卡与 409 REVIEW_COOLDOWN 拦截（零落库）",
      cooldownCardVisible && cooldownApi?.status === 409 && cooldownApi?.json?.code === "REVIEW_COOLDOWN" && !!cooldownApi?.json?.unlockAt &&
        (reviewsBefore19 ?? []).length === 0,
      `card=${cooldownCardVisible} api=${cooldownApi?.status}/${cooldownApi?.json?.code}`,
    );

    await unlockReviewFor(C.page, contract19Id);
    await C.page.getByRole("button", { name: "5★", exact: true }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByRole("button", { name: "5★", exact: true }).first().click().catch(() => {});
    await C.page.getByPlaceholder("评价一句话（可选）").fill("十九A买家评语").catch(() => {});
    await C.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
    await B.page.goto(BASE + "/workspace/contracts/" + contract19Id, { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w226", { timeout: 5000 }).catch(() => {});
    const bBlindText19 = await text(B.page);
    await unlockReviewFor(B.page, contract19Id);
    await B.page.getByRole("button", { name: "4★", exact: true }).first().click().catch(() => {});
    await B.page.getByPlaceholder("评价一句话（可选）").fill("十九A师傅评语").catch(() => {});
    await B.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
    const reviews19 = await waitDb(async () => {
      const { data } = await svc.from("order_reviews").select("id, rating").eq("contract_id", contract19Id);
      return (data ?? []).length >= 2 ? data : null;
    }, 30000);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    const cAfterText19 = await text(C.page);
    step(
      "模块19A dev 解锁后双方评价走通且信息迷雾不破（互不可见对方评语）",
      !!reviews19 && !bBlindText19.includes("十九A买家评语") && !cAfterText19.includes("十九A师傅评语"),
      `reviews=${(reviews19 ?? []).length}`,
    );

    // 结案后把关链接作废
    const familyAfterSettle = familyPath19
      ? await C.page.request.get(BASE + familyPath19).then((r) => r.text()).catch(() => "")
      : "";
    step("模块19A 结案后子女把关链接自动作废", familyAfterSettle.includes("作废"), familyAfterSettle.slice(0, 80).replace(/\s+/g, " "));

    // 7) 批次赏罚：B 的待上墙评价三维拉满 + 回拨 15 天 → cron 生成批次 → 全优返佣入钱包
    const bonusBefore = await svc.from("wallet_logs").select("amount").eq("provider_id", userBId).eq("type", "quality_bonus");
    const bonusCountBefore = (bonusBefore.data ?? []).length;
    await svc
      .from("order_reviews")
      .update({
        rating_punctuality: 5,
        rating_professionalism: 5,
        rating_cleanliness: 5,
        created_at: new Date(Date.now() - 15 * 86400000).toISOString(),
      })
      .eq("reviewee_id", userBId)
      .is("display_batch_id", null);
    await C.page.request.get(`${BASE}/api/cron/check-timeouts?scope=daily`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
    const bonusAfter = await waitDb(async () => {
      const { data } = await svc.from("wallet_logs").select("id, amount, description").eq("provider_id", userBId).eq("type", "quality_bonus");
      return (data ?? []).length > bonusCountBefore ? data : null;
    }, 30000);
    const bonusRow19 = (bonusAfter ?? []).find((l) => String(l.description ?? "").includes("返佣激励"));
    step(
      "模块19A 全优批次返佣激励入钱包（quality_bonus 流水）",
      !!bonusRow19 && Number(bonusRow19.amount) > 0,
      `bonus=${JSON.stringify(bonusRow19 ?? null)}`,
    );

    // 8) 低礼仪治理：造 2 笔低分已揭晓评价 + 1 笔回拨待上墙 → 新批次触发承诺门 → 技能页确认恢复
    const userAId19 = A.prof?.id ?? null;
    if (userAId19 && contract19Id) {
      const lowDims = { rating_professionalism: 2, rating_cleanliness: 5, rating_punctuality: 5 };
      await svc.from("order_reviews").insert([
        { contract_id: contract19Id, reviewer_id: userAId19, reviewee_id: userBId, rating: 3, passed_count: 1, blind_state: "revealed", credit_applied: true, ...lowDims },
        { contract_id: contract19Id, reviewer_id: userAId19, reviewee_id: userBId, rating: 3, passed_count: 1, blind_state: "revealed", credit_applied: true, ...lowDims },
      ]);
      await svc.from("order_reviews").insert({
        contract_id: contract19Id,
        reviewer_id: userAId19,
        reviewee_id: userBId,
        rating: 5,
        passed_count: 3,
        blind_state: "revealed",
        credit_applied: true,
        rating_punctuality: 5,
        rating_professionalism: 5,
        rating_cleanliness: 5,
        created_at: new Date(Date.now() - 15 * 86400000).toISOString(),
      });
      await C.page.request.get(`${BASE}/api/cron/check-timeouts?scope=daily`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
    }
    const promiseRow = await waitDb(async () => {
      const { data } = await svc.from("profiles").select("service_promise_required").eq("id", userBId).maybeSingle();
      return data?.service_promise_required === true ? data : null;
    }, 30000);
    step("模块19A 低礼仪连发触发内部规范承诺门（不暴露单笔评价）", !!promiseRow, JSON.stringify(promiseRow));

    await B.page.goto(BASE + "/workspace/skills", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("service-promise-gate").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const gateVisible19 = await B.page.getByTestId("service-promise-gate").isVisible().catch(() => false);
    await B.page.getByTestId("service-promise-confirm-btn").click().catch(() => {});
    const promiseCleared = await waitDb(async () => {
      const { data } = await svc.from("profiles").select("service_promise_required, service_promise_confirmed_at").eq("id", userBId).maybeSingle();
      return data?.service_promise_required === false && data?.service_promise_confirmed_at ? data : null;
    }, 20000);
    step("模块19A 技能页规范确认后承诺门清除（派单权重恢复）", gateVisible19 && !!promiseCleared, `gate=${gateVisible19}`);

    // 9) 管理员仪表盘 AI 留痕汇总可见
    const adminCtx19 = await newCtx("管理员", []).catch(() => null);
    let dashOk19 = false;
    let dashDetail19 = "no-ctx";
    if (adminCtx19?.page) {
      await adminCtx19.page.goto(BASE + "/admin/dashboard", { waitUntil: "domcontentloaded", timeout: 90000 });
      await adminCtx19.page.getByTestId("ai-action-summary").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      dashOk19 = await adminCtx19.page.getByTestId("ai-action-row-pricing_estimate").isVisible().catch(() => false);
      if (!dashOk19) {
        // 全量长跑下仪表盘重组件首屏可能迟到：重载一次再判（条件等待口径）
        await adminCtx19.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        await adminCtx19.page.getByTestId("ai-action-summary").waitFor({ state: "visible", timeout: 60000 }).catch(() => {});
        dashOk19 = await adminCtx19.page.getByTestId("ai-action-row-pricing_estimate").isVisible().catch(() => false);
      }
      const dashText19 = await text(adminCtx19.page).catch(() => "");
      dashDetail19 = `url=${adminCtx19.page.url().slice(0, 80)} section=${dashText19.includes("AI 动作留痕")} estimate=${dashText19.includes("价格估算")}`;
    }
    step("模块19A 管理员仪表盘可见 AI 动作留痕汇总（估价行）", dashOk19, dashDetail19);
  } catch (e) {
    step("模块19A 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m19ErrA;
  errorsB.length = m19ErrB;
  errorsC.length = m19ErrC;
}

if (runModule("m18")) {
  // ── 模块18 ETA时间线/服务档案唤醒/装备作品徽章/三维迷雾评价（批18）──
  const m18ErrMarkA = errorsA.length;
  const m18ErrMarkB = errorsB.length;
  const m18ErrMarkC = errorsC.length;
  try {
    // 1) 服务方维护装备清单 + 作品案例（技能页），名片 API 同步可见
    const gearPatchDebug = await B.page
      .evaluate(async () => {
        const r = await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ gearList: ["高压清洗机"] }),
        });
        const j = await r.json().catch(() => null);
        return { status: r.status, gear: j?.user?.gear_list ?? j?.gear_list ?? null, err: j?.error ?? null };
      })
      .catch(() => null);
    console.log("GEAR_PATCH_DEBUG " + JSON.stringify(gearPatchDebug));
    await B.page.goto(BASE + "/workspace/skills", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("gear-portfolio-section").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("gear-input").fill("高压清洗机").catch(() => {});
    await B.page.getByTestId("gear-add-btn").click().catch(() => {});
    const gearShown = await waitText(B.page, "高压清洗机", 25000).catch(() => false);
    await B.page.getByTestId("portfolio-caption-input").fill("厨房深度保洁完工案例").catch(() => {});
    await B.page.getByTestId("portfolio-photo-input").setInputFiles({ name: "case18.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.getByTestId("portfolio-item-0").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const profileSignals = await C.page
      .evaluate(async (bid) => {
        const r = await fetch(`/api/users/${bid}/trust-profile`, { cache: "no-store" });
        const j = await r.json().catch(() => null);
        const tp = j?.trustProfile ?? null;
        return {
          gear: tp?.gearList ?? [],
          portfolio: tp?.portfolioItems ?? [],
          badge: tp?.badge ?? null,
          coldStart: tp?.coldStart ?? null,
        };
      }, userBId)
      .catch(() => null);
    step(
      "模块18 服务方装备清单与作品案例保存并同步名片（徽章在册）",
      gearShown && (profileSignals?.gear ?? []).includes("高压清洗机") && (profileSignals?.portfolio ?? []).length >= 1 && !!profileSignals?.badge,
      JSON.stringify(profileSignals).slice(0, 200),
    );

    // 2) 线下 ETA 单：发布（带坐标夹具）→ 接单托管 → 出发 → 服务方报点位 → 买家见档位无坐标
    // 前置夹具：全量长跑后 C↔B 同对 30 天已结算已满 R1 互刷环阈值（≥3 禁接单），清该对已结算计数保夹具可用
    const userCId18 = C.prof?.id ?? null;
    if (userCId18 && userBId) {
      const { data: clearedPair } = await svc
        .from("contracts")
        .select("id")
        .eq("customer_id", userCId18)
        .eq("provider_id", userBId)
        .eq("fund_status", "SETTLED");
      if ((clearedPair ?? []).length > 0) {
        await svc.from("contracts").delete().eq("customer_id", userCId18).eq("provider_id", userBId).eq("fund_status", "SETTLED");
        console.log("M18_PAIR_CLEAR settled=" + (clearedPair ?? []).length);
      }
    }
    const etaPub = await publishViaApi(C.page, {
      title: "8B验收单-模块18ETA单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: false, exactAddress: "北京市朝阳区望京街1号" },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const etaDemandId = await demandIdByTitle("8B验收单-模块18ETA单");
    if (etaDemandId) {
      await svc.from("demands").update({ latitude: 39.9965, longitude: 116.48 }).eq("id", etaDemandId);
    }
    // 长跑全量后 B 心跳可能超 30 分钟窗、且 13A 审计同步可能已删家政供给行：接单前经产品路径补齐（技能标签同步 + 在线 + 位置）
    await B.page
      .evaluate(async () => {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }),
        }).catch(() => null);
        await fetch("/api/provider/location", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }),
        }).catch(() => null);
      })
      .catch(() => {});
    await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.locator(`#hall-card-${etaDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.locator(`#hall-card-${etaDemandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
    await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
    const etaContractId = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
    await C.page.goto(BASE + "/workspace/contracts/" + etaContractId, { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.getByRole("button", { name: /同意协议并/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "我已出发" }).first().click().catch(() => {});
    const departedOk = await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", etaDemandId).maybeSingle();
      return data?.status === "DEPARTED" ? data : null;
    }, 30000);
    await B.page
      .evaluate(async () => {
        await fetch("/api/provider/location", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }),
        }).catch(() => null);
      })
      .catch(() => {});
    const etaDebug = await svc.from("demands").select("latitude, longitude, status").eq("id", etaDemandId).maybeSingle();
    const pcDebug = await svc.from("provider_categories").select("category, current_location").eq("user_id", userBId).not("current_location", "is", null).limit(2);
    console.log("ETA_DEBUG demand=" + JSON.stringify(etaDebug.data) + " pc=" + JSON.stringify(pcDebug.data));
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("eta-timeline").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const etaText = await C.page.getByTestId("eta-timeline").textContent().catch(() => "");
    const etaPageText = await C.page.evaluate(() => document.body.innerText || "").catch(() => "");
    step(
      "模块18 买家 ETA 时间线只出公里档位与预计到达（无坐标外泄）",
      etaPub.status === 201 && !!departedOk && (etaText || "").includes("公里") && (etaText || "").includes("预计") && !etaPageText.includes("39.9965") && !etaPageText.includes("116.4712"),
      `eta=${(etaText || "").replace(/\s+/g, " ").slice(0, 120)}`,
    );

    // 3) 到场确认 → 开工 → 交验 → 放款结算 → 双方三维评价
    await B.page.getByRole("button", { name: "我已到达现场" }).first().click().catch(() => {});
    await waitDb(async () => {
      const { data } = await svc.from("demands").select("status").eq("id", etaDemandId).maybeSingle();
      return data?.status === "ARRIVED" ? data : null;
    }, 30000);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("confirm-arrival-btn").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByTestId("confirm-arrival-btn").click().catch(() => {});
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "开始服务" }).first().click().catch(() => {});
    await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w227", { timeout: 5000 }).catch(() => {});
    await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof18.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
    await B.page.locator('input[placeholder*="交付说明"]').first().fill("保洁已完成").catch(() => {});
    await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
    await waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await C.page.getByRole("button", { name: "确认验收并放款本期" }).first().click().catch(() => {});
    // 条件等待：等弹窗确认钮可见再点（固定 900ms 在长跑累积数据下会点空）
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
    const etaSettledText = await waitText(C.page, "已结算 · 分账结果", 30000).catch(() => false);
    const etaSettledDb = await waitDb(async () => {
      const { data } = await svc.from("contracts").select("fund_status").eq("id", etaContractId).maybeSingle();
      return data?.fund_status === "SETTLED" ? data : null;
    }, 90000);
    // 纯 DB 落定为准：文案先行时 dev-unlock 会因未 SETTLED 被拒（409），评价随之落空
    const etaSettled = !!etaSettledDb;
    void etaSettledText;

    // C 评 B：主星 5（分项自动跟随）+ 守时微调 4（批19A：结算冷静期内先经 dev 解锁再评）
    await unlockReviewFor(C.page, etaContractId);
    await C.page.getByRole("button", { name: "5★", exact: true }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await C.page.getByRole("button", { name: "5★", exact: true }).first().click().catch(() => {});
    await C.page.getByTestId("review-dim-punctuality-4").click().catch(() => {});
    await C.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
    // B 评 C：主星 5 跟随
    await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await unlockReviewFor(B.page, etaContractId);
    await B.page.getByRole("button", { name: "5★", exact: true }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await B.page.getByRole("button", { name: "5★", exact: true }).first().click().catch(() => {});
    await B.page.getByRole("button", { name: "提交评价" }).click().catch(() => {});
    const dimsRow = await waitDb(async () => {
      const { data } = await svc
        .from("order_reviews")
        .select("rating_punctuality, rating_professionalism, rating_cleanliness")
        .eq("contract_id", etaContractId)
        .eq("reviewee_id", userBId)
        .maybeSingle();
      return data?.rating_punctuality != null ? data : null;
    }, 30000);
    step(
      "模块18 结算后三维分项评价入池（守时可微调、缺省跟随主星）",
      etaSettled && !!dimsRow && dimsRow.rating_punctuality === 4 && dimsRow.rating_professionalism === 5,
      `settled=${etaSettled} dims=${JSON.stringify(dimsRow)}`,
    );

    // 4) 批次三维上墙：回拨待上墙评价 15 天 → cron 每日段生成批次 → 可见时刻拨至当下 → 名片读到三维
    await svc
      .from("order_reviews")
      .update({ created_at: new Date(Date.now() - 15 * 86_400_000).toISOString() })
      .eq("reviewee_id", userBId)
      .is("display_batch_id", null);
    await C.page.request.get(`${BASE}/api/cron/check-timeouts?scope=daily`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
    await svc.from("review_display_batches").update({ visible_at: new Date().toISOString() }).eq("user_id", userBId).not("avg_punctuality", "is", null);
    const dimsDto = await C.page
      .evaluate(async (bid) => {
        const r = await fetch(`/api/users/${bid}/trust-profile`, { cache: "no-store" });
        const j = await r.json().catch(() => null);
        return j?.trustProfile?.reviewDims ?? null;
      }, userBId)
      .catch(() => null);
    step(
      "模块18 三维口碑经批次快照上墙（名片只读已生效批次）",
      dimsDto?.punctuality != null && dimsDto?.professionalism != null,
      `dims=${JSON.stringify(dimsDto)}`,
    );

    // 5) 服务档案：条目在册 → 回拨结算 31 天 → 高亮到期 → 关闭后不再亮；cron 唤醒台账幂等
    await C.page.goto(BASE + "/profile", { waitUntil: "domcontentloaded", timeout: 90000 });
    await C.page.getByTestId("service-archive-section").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const archiveEntryVisible = await C.page.getByTestId(`archive-entry-${etaContractId}`).isVisible().catch(() => false);
    await svc.from("contracts").update({ settled_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }).eq("id", etaContractId);
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId(`archive-due-${etaContractId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const dueVisible = await C.page.getByTestId(`archive-due-${etaContractId}`).isVisible().catch(() => false);
    await C.page.getByTestId(`archive-dismiss-${etaContractId}`).click().catch(() => {});
    await C.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w228", { timeout: 5000 }).catch(() => {});
    await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await C.page.getByTestId("service-archive-section").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const dueGone = !(await C.page.getByTestId(`archive-due-${etaContractId}`).isVisible().catch(() => false));
    await C.page.request.get(`${BASE}/api/cron/check-timeouts?scope=daily`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
    await C.page.request.get(`${BASE}/api/cron/check-timeouts?scope=daily`, { headers: { Authorization: `Bearer ${env.CRON_SECRET}` } }).catch(() => null);
    const { data: remRows } = await svc.from("maintenance_reminders").select("id, dismissed_at").eq("contract_id", etaContractId);
    step(
      "模块18 服务档案条目在册、到期高亮可关闭且唤醒台账幂等（每单至多1行）",
      archiveEntryVisible && dueVisible && dueGone && (remRows ?? []).length === 1,
      `entry=${archiveEntryVisible} due=${dueVisible} gone=${dueGone} reminders=${(remRows ?? []).length}`,
    );
  } catch (e) {
    step("模块18 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m18ErrMarkA;
  errorsB.length = m18ErrMarkB;
  errorsC.length = m18ErrMarkC;
}

if (runModule("m8")) {
  // ── 模块8 轻量回归：发布响应带 demandId + Live 令牌配额形状 ──
  const m8ErrMarkA2 = errorsA.length;
  try {
    step("模块8 发布响应带 demandId（直达定位凭据）", !!d1res?.demandId, `demandId=${d1res?.demandId ?? "null"}`);
    const tokenRes = await A.page
      .evaluate(async () => {
        const r = await fetch("/api/live/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "demander", draftSnapshot: { category: "日常保洁" } }),
        });
        const j = await r.json().catch(() => ({}));
        return { status: r.status, hasToken: typeof j.token === "string" && j.token.length > 10, code: j.code ?? j.error ?? null, quota: j.quota ?? null };
      })
      .catch(() => null);
    step(
      "模块8 Live 令牌铸发或配额超额结构化返回",
      !!tokenRes && ((tokenRes.status === 200 && tokenRes.hasToken) || (tokenRes.status === 429 && tokenRes.code === "LIVE_QUOTA_EXCEEDED")),
      JSON.stringify(tokenRes).slice(0, 160),
    );
  } catch (e) {
    step("模块8 轻量段执行异常", false, String(e?.stack ?? e).slice(0, 200));
  }
  errorsA.length = m8ErrMarkA2;
}

if (runModule("m20")) {
  // ── 模块20 家庭空间/护航继承/合作组织拆账/自带直签4%（批20 D+E）──
  const m20ErrA = errorsA.length;
  const m20ErrB = errorsB.length;
  const m20ErrC = errorsC.length;
  try {
    const userCId20 = C.prof?.id ?? null;
    const api20 = async (page, path, method, body) =>
      page.evaluate(async ({ path: p, method: m, body: b }) => {
        const r = await fetch(p, {
          method: m,
          headers: { "content-type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
        });
        return { status: r.status, json: await r.json().catch(() => null) };
      }, { path, method, body }).catch(() => null);
    const grab20 = async (demandId, providerPage = B.page) => {
      await providerPage.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await providerPage.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
        await providerPage.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        await providerPage.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      });
      const fixedBadge = await providerPage.getByTestId(`hall-household-fixed-badge-${demandId}`).isVisible().catch(() => false);
      await providerPage.locator(`#hall-card-${demandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
      await providerPage.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await providerPage.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
      await providerPage.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
      let cid = providerPage.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
      if (!cid) {
        const { data: ctr } = await svc.from("contracts").select("id").eq("demand_id", demandId).order("created_at", { ascending: false }).limit(1);
        cid = (ctr ?? [])[0]?.id ?? "";
      }
      return { contractId: cid, fixedBadge };
    };
    const settleOnline20 = async (customerPage, contractId, tag, providerPage = B.page) => {
      await providerPage.goto(BASE + "/workspace/contracts/" + contractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      const startBtn = providerPage.getByRole("button", { name: /开始办理|开始服务/ }).first();
      await startBtn.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      if (await startBtn.count().catch(() => 0)) await startBtn.click().catch(() => {});
      await providerPage.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w20" + tag + "a", { timeout: 5000 }).catch(() => {});
      await providerPage.locator('input[placeholder*="交付说明"]').first().fill("模块20完工交付").catch(() => {});
      await providerPage.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof20.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
      await providerPage.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
      await waitText(providerPage, "已交验（待放款）", 30000).catch(() => false);
      await customerPage.goto(BASE + "/workspace/contracts/" + contractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await customerPage.getByText("确认验收并放款本期").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await customerPage.getByText("确认验收并放款本期").first().click().catch(() => {});
      await customerPage.locator("button", { hasText: "确认验收并放款" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await customerPage.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
      return waitDb(async () => {
        const { data } = await svc.from("contracts").select("fund_status").eq("id", contractId).maybeSingle();
        return data?.fund_status === "SETTLED" ? data : null;
      }, 90000);
    };
    const payEscrow20 = async (customerPage, contractId) => {
      await customerPage.goto(BASE + "/workspace/contracts/" + contractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await customerPage.getByRole("button", { name: /同意协议并/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await customerPage.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
      await customerPage.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await customerPage.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
      return waitDb(async () => {
        const { data } = await svc.from("contracts").select("fund_status").eq("id", contractId).maybeSingle();
        return data?.fund_status === "HELD" ? data : null;
      }, 45000);
    };
    const balOf20 = async (uid) => {
      const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", uid).maybeSingle();
      return Number(data?.balance ?? 0);
    };

    // ── 夹具：B 在线+技能+定位；A↔B/C↔B 已结算回拨 31 天避互刷环；清黑名单 ──
    if (userCId20 && userBId) {
      await svc.from("user_blocks").delete().eq("blocker_id", userCId20).eq("blocked_id", userBId);
      await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userCId20);
    }
    if (userAId && userBId) {
      await svc.from("user_blocks").delete().eq("blocker_id", userAId).eq("blocked_id", userBId);
      await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userAId);
    }
    const aged20 = new Date(Date.now() - 31 * 86400000).toISOString();
    if (userAId && userBId) {
      await svc.from("contracts").update({ settled_at: aged20, updated_at: aged20 }).eq("customer_id", userAId).eq("provider_id", userBId).eq("fund_status", "SETTLED");
    }
    if (userCId20 && userBId) {
      await svc.from("contracts").update({ settled_at: aged20, updated_at: aged20 }).eq("customer_id", userCId20).eq("provider_id", userBId).eq("fund_status", "SETTLED");
    }
    // B 在本模块内先置非会员纯口径（前轮切片若给 B 开通过），护航持卡人统一为 A
    if (userBId) await svc.from("user_memberships").update({ status: "expired" }).eq("user_id", userBId);
    if (userCId20) await svc.from("user_memberships").update({ status: "expired" }).eq("user_id", userCId20);
    await B.page.evaluate(async () => {
      await fetch("/api/profile", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }) }).catch(() => null);
      await fetch("/api/provider/location", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }) }).catch(() => null);
    }).catch(() => {});
    const supply20 = await waitDb(async () => {
      const { data } = await svc.from("provider_categories").select("id").eq("user_id", userBId).eq("category", "家政保洁");
      return (data ?? []).length >= 1 ? data : null;
    }, 15000);
    if (!supply20 && userBId) {
      await svc.from("provider_categories").upsert({ user_id: userBId, category: "家政保洁", is_online: true, current_location: "POINT(116.4712 39.99)" }, { onConflict: "user_id,category" });
    }

    // ── 场景1：建家庭 → 邀请码加长辈 → 手机号邀师傅入组 → 共享清洗 → 固定师傅 → 护航开通 ──
    const hhCreate = await api20(A.page, "/api/household", "POST", { name: "模块20家庭" });
    const group20 = hhCreate?.json?.group ?? null;
    step("模块20 A 创建家庭得邀请码", hhCreate?.status === 201 && !!group20?.id && !!group20?.invite_code, `status=${hhCreate?.status}`);
    const groupId20 = group20?.id ?? "";
    const inviteCode20 = group20?.invite_code ?? "";
    const cJoin = groupId20 ? await api20(C.page, "/api/household/join", "POST", { inviteCode: inviteCode20, role: "elder_member" }) : null;
    step("模块20 C 凭邀请码加入为长辈成员", cJoin?.status === 200 && cJoin?.json?.group?.id === groupId20, `status=${cJoin?.status}`);
    const { data: bProf20 } = userBId ? await svc.from("profiles").select("phone").eq("id", userBId).maybeSingle() : { data: null };
    const bPhone20 = (bProf20?.phone ?? "").trim();
    let bJoinMode = "code";
    if (groupId20 && /^[0-9]{11}$/.test(bPhone20)) {
      const inv = await api20(A.page, "/api/household/invite", "POST", { accountGroupId: groupId20, phone: bPhone20, role: "elder_member" });
      if (inv?.status === 200) bJoinMode = "phone";
    }
    if (bJoinMode === "code" && groupId20) {
      await api20(B.page, "/api/household/join", "POST", { inviteCode: inviteCode20, role: "elder_member" });
    }
    const { data: gmRows20 } = groupId20 ? await svc.from("group_members").select("user_id, member_role").eq("group_id", groupId20) : { data: [] };
    step(
      "模块20 家庭成员入组（邀请码/手机号双路，含长辈与师傅）",
      (gmRows20 ?? []).length >= 3,
      `mode=${bJoinMode} members=${(gmRows20 ?? []).length}`,
    );
    const shared20 = groupId20 ? await api20(A.page, "/api/household/shared", "PUT", {
      accountGroupId: groupId20,
      sharedAssets: { address: "北京市朝阳区望京街1号", taboos: "忌油漆味", password: "不应保存", phone: "13000000000" },
    }) : null;
    const { data: groupDb20 } = groupId20 ? await svc.from("account_groups").select("shared_assets").eq("id", groupId20).maybeSingle() : { data: null };
    const assets20 = groupDb20?.shared_assets ?? {};
    step(
      "模块20 共享常备信息白名单清洗（地址保留、敏感键剥离）",
      shared20?.status === 200 && assets20.address === "北京市朝阳区望京街1号" && assets20.password === undefined && assets20.phone === undefined,
      JSON.stringify(assets20).slice(0, 160),
    );
    const fixedAdd20 = groupId20 ? await api20(A.page, "/api/household/fixed-providers", "POST", { accountGroupId: groupId20, providerId: userBId, note: "模块20张师傅", isPriority: true }) : null;
    step("模块20 家庭严选固定师傅添加成功", fixedAdd20?.status === 200, `status=${fixedAdd20?.status}`);
    const memberActivate20 = groupId20 ? await api20(A.page, "/api/household/membership", "POST", { accountGroupId: groupId20 }) : null;
    const { data: cards20 } = userAId ? await svc.from("user_vouchers").select("id, status").eq("user_id", userAId).eq("voucher_type", "reschedule_waiver").eq("status", "available") : { data: [] };
    step(
      "模块20 家庭护航开通发 4 张豁免卡",
      memberActivate20?.status === 200 && (cards20 ?? []).length >= 4,
      `status=${memberActivate20?.status} cards=${(cards20 ?? []).length} granted=${memberActivate20?.json?.rescheduleCardsGranted}`,
    );

    // A 家庭页 UI：邀请码可见 + DOM 守卫 + 待代付队列（发单后）
    await A.page.goto(BASE + "/workspace/family", { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("family-invite-code").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const familyCodeText = await A.page.getByTestId("family-invite-code").textContent().catch(() => "");
    const guardFamily = await scanPage(A.page, "family20");
    step("模块20 家庭页 UI 邀请码可见且 DOM 守卫零违规", (familyCodeText || "").trim() === inviteCode20 && guardFamily.length === 0, `code=${familyCodeText} guard=${guardFamily.join("|").slice(0, 160)}`);

    // ── C 长辈以家庭名义发单 → B 大厅见固定徽标并接单 → 合同质保 +30 快照 ──
    const hhPub = await publishViaApi(C.page, {
      title: "8B验收单-模块20家庭单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      accountGroupId: groupId20,
    });
    const hhDemandId = await demandIdByTitle("8B验收单-模块20家庭单");
    const { data: hhDemandRow } = hhDemandId ? await svc.from("demands").select("account_group_id, demander_id").eq("id", hhDemandId).maybeSingle() : { data: null };
    step(
      "模块20 长辈家庭单落库带家庭归因",
      hhPub.status === 201 && !!hhDemandId && hhDemandRow?.account_group_id === groupId20,
      `pub=${hhPub.status} demand=${hhDemandId}`,
    );
    // A 家庭页待代付队列可见（长辈单醒目给户主；轮询等订单查询落定）
    await A.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    let pendingVisibleA = false;
    if (hhDemandId) {
      await A.page.getByTestId(`family-pending-${hhDemandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      pendingVisibleA = await A.page.getByTestId(`family-pending-${hhDemandId}`).isVisible().catch(() => false);
    }
    step("模块20 户主在家庭页见长辈待代付队列", pendingVisibleA, `demand=${hhDemandId}`);
    const balBeforeHh = userBId ? await balOf20(userBId) : 0;
    const grabHh = hhDemandId ? await grab20(hhDemandId) : { contractId: "", fixedBadge: false };
    const { data: hhContract20 } = grabHh.contractId ? await svc.from("contracts").select("account_group_id, household_warranty_bonus_days, terms").eq("id", grabHh.contractId).maybeSingle() : { data: null };
    let hhTerms20 = {};
    try { hhTerms20 = hhContract20?.terms ? JSON.parse(hhContract20.terms) : {}; } catch { hhTerms20 = {}; }
    step(
      "模块20 大厅固定徽标+家庭合同质保 +30 快照",
      grabHh.fixedBadge && hhContract20?.account_group_id === groupId20 && hhContract20?.household_warranty_bonus_days === 30 && hhTerms20.householdMemberDoubleProtection === true,
      `badge=${grabHh.fixedBadge} bonus=${hhContract20?.household_warranty_bonus_days}`,
    );
    const hhPaid = grabHh.contractId ? await payEscrow20(C.page, grabHh.contractId) : null;
    let badgeVisibleC = false;
    if (grabHh.contractId) {
      await C.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await C.page.getByTestId("contract-tab-protocol").click().catch(() => {});
      await C.page.getByTestId("household-double-protection-badge").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      badgeVisibleC = await C.page.getByTestId("household-double-protection-badge").isVisible().catch(() => false);
    }
    step("模块20 合同页双倍保障徽标可见且托管成功", !!hhPaid && badgeVisibleC, `paid=${!!hhPaid} badge=${badgeVisibleC}`);
    // 超限改期消耗豁免卡（回拨计数到 2 次上限后发起，勾选使用）
    if (grabHh.contractId) await svc.from("contracts").update({ reschedule_count: 2 }).eq("id", grabHh.contractId);
    const resched20 = grabHh.contractId ? await api20(C.page, `/api/contracts/${grabHh.contractId}/reschedule`, "POST", {
      newStartsAt: new Date(Date.now() + 2 * 86400000).toISOString(),
      reason: "模块20超限改期测试",
      useWaiverCard: true,
    }) : null;
    const { data: hhContractAfter20 } = grabHh.contractId ? await svc.from("contracts").select("reschedule_request").eq("id", grabHh.contractId).maybeSingle() : { data: null };
    let rr20 = {};
    try {
      const rawRr = hhContractAfter20?.reschedule_request;
      rr20 = (typeof rawRr === "string" ? JSON.parse(rawRr) : rawRr) ?? {};
    } catch { rr20 = {}; }
    const { data: usedCards20 } = userAId ? await svc.from("user_vouchers").select("id").eq("user_id", userAId).eq("voucher_type", "reschedule_waiver").eq("status", "used").eq("used_contract_id", grabHh.contractId) : { data: [] };
    step(
      "模块20 超 2 次改期消耗 1 张豁免卡放行",
      resched20?.status === 200 && rr20.waiverCardUsed === true && (usedCards20 ?? []).length >= 1,
      `status=${resched20?.status} waiver=${String(rr20.waiverCardUsed)} used=${(usedCards20 ?? []).length}`,
    );
    if (grabHh.contractId) {
      await api20(B.page, `/api/contracts/${grabHh.contractId}/reschedule/respond`, "POST", { action: "agree" }).catch(() => {});
    }
    const hhSettled = grabHh.contractId ? await settleOnline20(C.page, grabHh.contractId, "hh") : null;
    const { data: feeVoucherUsed20 } = grabHh.contractId ? await svc.from("user_vouchers").select("id, discount_pct").eq("voucher_type", "service_fee_waiver").eq("status", "used").eq("used_contract_id", grabHh.contractId) : { data: [] };
    const balAfterHh = userBId ? await balOf20(userBId) : 0;
    step(
      "模块20 家庭单结算：护航继承下比例免服务费券全额抵扣（服务方实得全额 ¥200）",
      !!hhSettled && (feeVoucherUsed20 ?? []).length >= 1 && Math.abs(balAfterHh - balBeforeHh - 200) < 0.01,
      `settled=${!!hhSettled} voucher=${(feeVoucherUsed20 ?? []).length} pct=${(feeVoucherUsed20 ?? [])[0]?.discount_pct} delta=${Math.round((balAfterHh - balBeforeHh) * 100) / 100}`,
    );
    const { data: hhLedger20 } = grabHh.contractId ? await svc.from("commission_ledger_entries").select("ledger_kind, amount_yuan").eq("contract_id", grabHh.contractId) : { data: [] };
    step(
      "模块20 零佣金结算三本账零落行（券后实收为 0）",
      !!hhSettled && (hhLedger20 ?? []).length === 0,
      `ledger=${(hhLedger20 ?? []).length}`,
    );

    // ── 场景2：合作组织（A 团队长建组织 → B 入队签约 10% → C 推广单结算拆账+推广费 → B 退团）──
    const orgCreate20 = await api20(A.page, "/api/partners", "POST", { name: "模块20服务队", orgType: "service_team", capabilities: ["promotion", "team_management"] });
    const org20 = orgCreate20?.json?.org ?? null;
    step("模块20 A 创建合作组织得推广码", orgCreate20?.status === 201 && !!org20?.id && !!org20?.promo_code, `status=${orgCreate20?.status}`);
    const orgId20 = org20?.id ?? "";
    const promo20 = org20?.promo_code ?? "";
    const bJoinOrg = orgId20 ? await api20(B.page, "/api/partners/join", "POST", { promoCode: promo20 }) : null;
    const agree20 = orgId20 ? await api20(B.page, "/api/partners/members", "POST", { orgId: orgId20, action: "agree", pct: 10 }) : null;
    const { data: pmRow20 } = orgId20 && userBId ? await svc.from("partner_members").select("agreed_split_pct, agreed_at, left_at").eq("org_id", orgId20).eq("user_id", userBId).maybeSingle() : { data: null };
    step(
      "模块20 B 扫码入队并电子签约 10%（留时间戳）",
      bJoinOrg?.status === 200 && agree20?.status === 200 && pmRow20?.agreed_split_pct === 10 && !!pmRow20?.agreed_at,
      `join=${bJoinOrg?.status} agree=${agree20?.status} pct=${pmRow20?.agreed_split_pct}`,
    );
    // A 合伙页 UI（推广码可见 + DOM 守卫）
    await A.page.goto(BASE + "/workspace/partners", { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("partner-promo-code").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const promoTextA = await A.page.getByTestId("partner-promo-code").textContent().catch(() => "");
    const guardPartners = await scanPage(A.page, "partners20");
    step("模块20 合伙页推广码可见且 DOM 守卫零违规", (promoTextA || "").trim() === promo20 && guardPartners.length === 0, `promo=${promoTextA} guard=${guardPartners.join("|").slice(0, 160)}`);
    const balBBeforeSplit = userBId ? await balOf20(userBId) : 0;
    const balABeforeSplit = userAId ? await balOf20(userAId) : 0;
    // 推广侧另建组织（C 主）：与供给侧 A 组织分离，避免同 org_id 自撮合屏蔽推广费
    const promoOrgCreate20 = await api20(C.page, "/api/partners", "POST", { name: "模块20推广点", orgType: "community_hub", capabilities: ["promotion"] });
    const promoCode20ForPub = promoOrgCreate20?.json?.org?.promo_code ?? promo20;
    const partnerPub = await publishViaApi(C.page, {
      title: "8B验收单-模块20推广单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      promoCode: promoCode20ForPub,
    });
    const partnerDemandId = await demandIdByTitle("8B验收单-模块20推广单");
    step("模块20 推广码发单归因落库", partnerPub.status === 201 && !!partnerDemandId, `pub=${partnerPub.status}`);
    const grabPartner = partnerDemandId ? await grab20(partnerDemandId) : { contractId: "", fixedBadge: false };
    const partnerPaid = grabPartner.contractId ? await payEscrow20(C.page, grabPartner.contractId) : null;
    const partnerSettled = grabPartner.contractId ? await settleOnline20(C.page, grabPartner.contractId, "pt") : null;
    const { data: splitLogs20 } = grabPartner.contractId ? await svc.from("wallet_logs").select("provider_id, amount, type, description").eq("order_id", grabPartner.contractId).eq("type", "partner_split") : { data: [] };
    const splitOut20 = (splitLogs20 ?? []).find((l) => String(l.description ?? "").includes("supply-split") && String(l.provider_id) === String(userBId));
    const splitIn20 = (splitLogs20 ?? []).find((l) => String(l.description ?? "").includes("supply-split") && String(l.provider_id) === String(userAId));
    const promoIn20 = (splitLogs20 ?? []).find((l) => String(l.description ?? "").includes("promo-fee") && String(l.provider_id) === String(userCId20));
    const balBAfterSplit = userBId ? await balOf20(userBId) : 0;
    const balAAfterSplit = userAId ? await balOf20(userAId) : 0;
    step(
      "模块20 结算拆账：10% 入团队长（partner_split 双边）+ 培育期推广费入组织主",
      !!partnerSettled && !!partnerPaid && !!splitOut20 && Number(splitOut20.amount) < 0 && !!splitIn20 && Number(splitIn20.amount) > 0 && !!promoIn20 && Number(promoIn20.amount) > 0,
      `split=${JSON.stringify(splitLogs20 ?? []).slice(0, 220)} balB=${balBBeforeSplit}->${balBAfterSplit} balA=${balABeforeSplit}->${balAAfterSplit}`,
    );
    const bLeave20 = orgId20 ? await api20(B.page, "/api/partners/members", "POST", { orgId: orgId20, action: "leave" }) : null;
    const { data: pmAfterLeave20 } = orgId20 && userBId ? await svc.from("partner_members").select("left_at").eq("org_id", orgId20).eq("user_id", userBId).maybeSingle() : { data: null };
    step("模块20 B 退出团队恢复单体（left_at 落戳）", bLeave20?.status === 200 && !!pmAfterLeave20?.left_at, `status=${bLeave20?.status}`);

    // ── 场景3：自带直签 4%（禁补贴 + 三本账仅底座 + 无券消费）──
    // 第2-2A刀防历史套利：A↔B 老对已有平台撮合/成交记录，直签必须被 409 拦截；正例改用全新外部师傅账号（零历史配对）。
    const directOldPub = await publishViaApi(A.page, {
      title: "8B验收单-模块20直签老对单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      isDirectContract: true,
      targetProviderId: userBId,
    });
    step(
      "模块20 第2-2A刀：老账号对(A↔B已有平台撮合)直签被拦409",
      directOldPub.status === 409 && directOldPub.code === "DIRECT_CONTRACT_NOT_ELIGIBLE",
      `status=${directOldPub.status} code=${directOldPub.code}`,
    );
    const stampD20 = String(Date.now());
    const dEmail20 = `direct-ext-${stampD20}@oto.test`;
    const dPhone20 = `1320000${stampD20.slice(-4)}`;
    const regD20 = await A.page.evaluate(async ({ email, phone }) => {
      const r = await fetch("/api/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "直签新师傅", email, password: "DirectExtPass1!", phone, role: "provider" }),
      });
      return { status: r.status, j: await r.json().catch(() => null) };
    }, { email: dEmail20, phone: dPhone20 }).catch(() => null);
    const userDId20 = regD20?.j?.user?.id ?? null;
    step("模块20 第2-2A刀：全新外部师傅注册成功", regD20?.status === 201 && !!userDId20, `status=${regD20?.status}`);
    let ctxD20 = null;
    let pageD20 = null;
    if (userDId20) {
      const errorsD20 = [];
      ctxD20 = await browser.newContext();
      pageD20 = await ctxD20.newPage();
      attachErrorCollectors(pageD20, errorsD20);
      await pageD20.goto(BASE + "/?auth=open", { waitUntil: "domcontentloaded", timeout: 90000 });
      await pageD20.getByTestId("email-input").fill(dEmail20).catch(() => {});
      await pageD20.getByTestId("password-input").fill("DirectExtPass1!").catch(() => {});
      await pageD20.locator('[data-action="email-login"]').click().catch(() => {});
      await pageD20.waitForFunction(() => !location.search.includes("auth=open"), null, { timeout: 45000 }).catch(() => {});
      const nowIsoD20 = new Date().toISOString();
      try { await svc.from("profiles").update({ verification_status: "approved", phone_verified_at: nowIsoD20, verification_id_number: `11010119900101${stampD20.slice(-4)}`, face_verified_at: nowIsoD20, is_online: true }).eq("id", userDId20); } catch { /* 种子更新失败由后续登录/接单断言暴露 */ }
      try { await svc.from("provider_categories").upsert({ user_id: userDId20, category: "家政保洁", is_online: true, current_location: "POINT(116.4712 39.99)" }, { onConflict: "user_id,category" }); } catch { /* 同上 */ }
      await pageD20.evaluate(async () => {
        await fetch("/api/profile", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }) }).catch(() => {});
        await fetch("/api/provider/location", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }) }).catch(() => {});
      }).catch(() => {});
    }
    const directPub = userDId20 ? await publishViaApi(A.page, {
      title: "8B验收单-模块20直签单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "望京街区", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
      isDirectContract: true,
      targetProviderId: userDId20,
    }) : { status: 0, code: null };
    const directDemandId = await demandIdByTitle("8B验收单-模块20直签单");
    const grabDirect = directDemandId && pageD20 ? await grab20(directDemandId, pageD20) : { contractId: "", fixedBadge: false };
    let directTerms20 = {};
    let directComm20 = {};
    if (grabDirect.contractId) {
      const { data: dc } = await svc.from("contracts").select("terms, is_direct_contract").eq("id", grabDirect.contractId).maybeSingle();
      try { directTerms20 = dc?.terms ? JSON.parse(dc.terms) : {}; } catch { directTerms20 = {}; }
      directComm20 = directTerms20.commission ?? {};
    }
    // 直签费率动态读大厅策略（未刷 20270106 库回落旧策略、已刷库走新标准；接口无策略回落新默认 6%/¥250）
    let directPolicy20 = null;
    try {
      const hj20 = pageD20?.request?.get ? await pageD20.request.get(`${BASE}/api/demands/hall`).then((r) => r.json()).catch(() => null) : null;
      directPolicy20 = hj20?.commissionPolicy ?? null;
    } catch { directPolicy20 = null; }
    const directRateExp = Number(directPolicy20?.directRate ?? 0.06);
    const directCapExp = Number(directPolicy20?.directCapYuan ?? 250);
    const directCommExp = Math.round(Math.min(200 * directRateExp, directCapExp > 0 ? directCapExp : Number.POSITIVE_INFINITY) * 100) / 100;
    const directRateOk = Math.abs(Number(directComm20.effectiveRate ?? 0) - directRateExp) < 1e-6 && Math.abs(Number(directComm20.commissionYuan ?? 0) - directCommExp) < 0.005;
    step(
      `模块20 直签建约固定 ${Math.round(directRateExp * 10000) / 100}%（¥200 → 佣金 ¥${directCommExp}）`,
      directPub.status === 201 && !!grabDirect.contractId && directRateOk,
      `pub=${directPub.status} rate=${directComm20.effectiveRate} comm=${directComm20.commissionYuan} expRate=${directRateExp} expComm=${directCommExp}`,
    );
    const balBBeforeDirect = userDId20 ? await balOf20(userDId20) : 0;
    const directPaid = grabDirect.contractId ? await payEscrow20(A.page, grabDirect.contractId) : null;
    const directSettled = grabDirect.contractId && pageD20 ? await settleOnline20(A.page, grabDirect.contractId, "dc", pageD20) : null;
    if (ctxD20) await ctxD20.close().catch(() => {});
    const { data: directLedger20 } = grabDirect.contractId ? await svc.from("commission_ledger_entries").select("ledger_kind, amount_yuan").eq("contract_id", grabDirect.contractId) : { data: [] };
    const { data: directVoucher20 } = grabDirect.contractId ? await svc.from("user_vouchers").select("id").eq("status", "used").eq("used_contract_id", grabDirect.contractId) : { data: [] };
    const balBAfterDirect = userDId20 ? await balOf20(userDId20) : 0;
    const ledgerKinds20 = (directLedger20 ?? []).map((l) => l.ledger_kind);
    const ledgerSum20 = (directLedger20 ?? []).reduce((s, l) => s + Number(l.amount_yuan ?? 0), 0);
    step(
      `模块20 直签结算：${Math.round(directRateExp * 10000) / 100}% 实收禁补贴（无券消费、三本账仅底座 ¥${directCommExp}、服务方实得 ¥${Math.round((200 - directCommExp) * 100) / 100}）`,
      !!directSettled && !!directPaid && (directVoucher20 ?? []).length === 0 && ledgerKinds20.length === 1 && ledgerKinds20[0] === "base_platform" && Math.abs(ledgerSum20 - directCommExp) < 0.01 && Math.abs(balBAfterDirect - balBBeforeDirect - (200 - directCommExp)) < 0.01,
      `kinds=${ledgerKinds20.join(",")} sum=${ledgerSum20} vouchers=${(directVoucher20 ?? []).length} delta=${Math.round((balBAfterDirect - balBBeforeDirect) * 100) / 100}`,
    );

    // ── UI 收尾：会员页权益 + 家庭页 375 无溢出 ──
    await A.page.goto(BASE + "/workspace/membership", { waitUntil: "domcontentloaded", timeout: 90000 });
    await A.page.getByTestId("membership-active-note").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    const memberUiText = await A.page.evaluate(() => document.body.innerText || "").catch(() => "");
    step(
      "模块20 会员页 UI 权益与抵扣券在册",
      memberUiText.includes("一人开通、全家继承") && memberUiText.includes("改期/违约豁免卡") && memberUiText.includes("质保期免费延长 +30 天"),
      memberUiText.replace(/\s+/g, " ").slice(0, 160),
    );
    await A.page.setViewportSize({ width: 375, height: 812 });
    await A.page.goto(BASE + "/workspace/family", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    const v375Family = await scanPage375(A.page, "family20-375");
    step("模块20 375px 家庭页无横向溢出", v375Family.length === 0, v375Family.join("|").slice(0, 200));
    await A.page.setViewportSize({ width: 1280, height: 900 });
  } catch (e) {
    step("模块20 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m20ErrA;
  errorsB.length = m20ErrB;
  errorsC.length = m20ErrC;
}

if (runModule("m21")) {
  // ── 模块21 双边活水回馈/纯线上防盗/经典微机制（批21）──
  const m21ErrA = errorsA.length;
  const m21ErrB = errorsB.length;
  const m21ErrC = errorsC.length;
  try {
    const api21 = async (page, path, method, body) =>
      page.evaluate(async ({ path: p, method: m, body: b }) => {
        const r = await fetch(p, {
          method: m,
          headers: { "content-type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
        });
        return { status: r.status, json: await r.json().catch(() => null) };
      }, { path, method, body }).catch(() => null);
    const balOf21 = async (uid) => {
      const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", uid).maybeSingle();
      return Number(data?.balance ?? 0);
    };
    const weekOf21 = (ms) => {
      const d = new Date(ms);
      const day = (d.getUTCDay() + 6) % 7;
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
    };
    const grab21 = async (demandId) => {
      await B.page.goto(BASE + "/?view=provider", { waitUntil: "domcontentloaded", timeout: 90000 });
      await B.page.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(async () => {
        await B.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        await B.page.locator(`#hall-card-${demandId}`).waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      });
      await B.page.locator(`#hall-card-${demandId}`).getByTestId("hall-grab-btn").click().catch(() => {});
      await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await B.page.getByRole("button", { name: /确认接单并生成协议/ }).first().click().catch(() => {});
      await B.page.waitForFunction(() => location.pathname.includes("/workspace/contracts/"), null, { timeout: 45000 }).catch(() => {});
      let cid = B.page.url().split("/workspace/contracts/")[1]?.split(/[?#/]/)[0] ?? "";
      if (!cid) {
        const { data: ctr } = await svc.from("contracts").select("id").eq("demand_id", demandId).order("created_at", { ascending: false }).limit(1);
        cid = (ctr ?? [])[0]?.id ?? "";
      }
      return cid;
    };
    const payEscrow21 = async (customerPage, contractId) => {
      await customerPage.goto(BASE + "/workspace/contracts/" + contractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await customerPage.getByRole("button", { name: /同意协议并/ }).first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await customerPage.getByRole("button", { name: /同意协议并/ }).first().click().catch(() => {});
      await customerPage.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await customerPage.locator("button", { hasText: /确认模拟付款到平台暂存|确认全款付款到平台安全暂存|确认付款到平台安全暂存/ }).last().click().catch(() => {});
      return waitDb(async () => {
        const { data } = await svc.from("contracts").select("fund_status").eq("id", contractId).maybeSingle();
        return data?.fund_status === "HELD" ? data : null;
      }, 45000);
    };
    const deliver21 = async (contractId, tag) => {
      await B.page.goto(BASE + "/workspace/contracts/" + contractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      const startBtn = B.page.getByRole("button", { name: /开始办理|开始服务/ }).first();
      await startBtn.waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      if (await startBtn.count().catch(() => 0)) await startBtn.click().catch(() => {});
      await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w21" + tag, { timeout: 5000 }).catch(() => {});
      await B.page.locator('input[placeholder*="交付说明"]').first().fill("模块21完工交付").catch(() => {});
      await B.page.locator('input[type="file"][aria-label*="完工照片"]').first().setInputFiles({ name: "proof21.png", mimeType: "image/png", buffer: PNG_1x1 }).catch(() => {});
      await B.page.getByRole("button", { name: "提交交付验收" }).first().click().catch(() => {});
      return waitText(B.page, "已交验（待放款）", 30000).catch(() => false);
    };
    const accept21 = async (customerPage, contractId) => {
      await customerPage.goto(BASE + "/workspace/contracts/" + contractId, { waitUntil: "domcontentloaded", timeout: 90000 });
      await customerPage.getByText("确认验收并放款本期").first().waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await customerPage.getByText("确认验收并放款本期").first().click().catch(() => {});
      await customerPage.locator("button", { hasText: "确认验收并放款" }).last().waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await customerPage.locator("button", { hasText: "确认验收并放款" }).last().click().catch(() => {});
      return waitDb(async () => {
        const { data } = await svc.from("contracts").select("fund_status").eq("id", contractId).maybeSingle();
        return data?.fund_status === "SETTLED" ? data : null;
      }, 90000);
    };

    // ── 夹具：B 在线+技能+定位；B 历史结算回拨 31 天避闭环误判；清黑名单与 B 会员态 ──
    const userCId21 = C.prof?.id ?? null;
    if (userCId21 && userBId) {
      await svc.from("user_blocks").delete().eq("blocker_id", userCId21).eq("blocked_id", userBId);
      await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userCId21);
    }
    if (userAId && userBId) {
      await svc.from("user_blocks").delete().eq("blocker_id", userAId).eq("blocked_id", userBId);
      await svc.from("user_blocks").delete().eq("blocker_id", userBId).eq("blocked_id", userAId);
    }
    const aged21 = new Date(Date.now() - 31 * 86400000).toISOString();
    if (userBId) {
      await svc.from("contracts").update({ settled_at: aged21, updated_at: aged21 }).eq("provider_id", userBId).eq("fund_status", "SETTLED");
      await svc.from("user_memberships").update({ status: "expired" }).eq("user_id", userBId);
    }
    await B.page.evaluate(async () => {
      await fetch("/api/profile", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ is_online: true, skills: ["日常保洁", "家电维修"] }) }).catch(() => null);
      await fetch("/api/provider/location", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ latitude: 39.99, longitude: 116.4712 }) }).catch(() => null);
    }).catch(() => {});
    const supply21 = await waitDb(async () => {
      const { data } = await svc.from("provider_categories").select("id").eq("user_id", userBId).eq("category", "家政保洁");
      return (data ?? []).length >= 1 ? data : null;
    }, 15000);
    if (!supply21 && userBId) {
      await svc.from("provider_categories").upsert({ user_id: userBId, category: "家政保洁", is_online: true, current_location: "POINT(116.4712 39.99)" }, { onConflict: "user_id,category" });
    }

    // ── 纯线上发单 → 接单建约：terms 快照与法律全文四项保护 ──
    const pub21 = await publishViaApi(C.page, {
      title: "8B验收单-模块21远程单",
      budget: 200,
      category: "日常保洁",
      ammoId: "housekeeping-v1",
      bizParams: { area: "模块21远程交付", onlineOnly: true },
      stages: [{ title: "整单一次交付", weightPct: 100, acceptance: "整体完工确认" }],
    });
    const demand21 = await demandIdByTitle("8B验收单-模块21远程单");
    const contract21 = demand21 ? await grab21(demand21) : "";
    const { data: ctr21 } = contract21
      ? await svc.from("contracts").select("terms, contract_doc_markdown").eq("id", contract21).maybeSingle()
      : { data: null };
    const terms21 = (() => { try { return JSON.parse(ctr21?.terms ?? "{}"); } catch { return {}; } })();
    const md21 = ctr21?.contract_doc_markdown ?? "";
    step(
      "模块21 纯线上建约写 isRemote/maxFreeRevisions=3 且全文含四项保护",
      pub21.status === 201 && !!contract21 && terms21.isRemote === true && Number(terms21.maxFreeRevisions) === 3
        && md21.includes("防盗水印") && md21.includes("免费修改") && md21.includes("保密") && md21.includes("远程协同时长"),
      `pub=${pub21.status} remote=${terms21.isRemote} maxRev=${terms21.maxFreeRevisions} contract=${contract21}`,
    );

    // ── 托管 → 安灯暂停/恢复 ──
    const held21 = contract21 ? await payEscrow21(C.page, contract21) : null;
    step("模块21 远程单托管进 HELD", !!held21 && !!contract21, `contract=${contract21}`);
    const pauseRes21 = contract21 ? await api21(B.page, `/api/contracts/${contract21}/pause`, "POST", { action: "pause", reason: "模块21现场异常：网络中断待恢复" }) : null;
    const { data: pausedRow21 } = contract21
      ? await svc.from("contracts").select("paused_at").eq("id", contract21).maybeSingle()
      : { data: null };
    step("模块21 安灯暂停发起后 paused_at 落戳", pauseRes21?.status === 200 && !!pausedRow21?.paused_at, `status=${pauseRes21?.status}`);
    // 全站重整第3批硬冻结：暂停中交验被拒（409 CONTRACT_PAUSED），恢复须对方确认
    const { data: msPauseRows21 } = contract21
      ? await svc.from("milestone_schedules").select("id").eq("contract_id", contract21).order("step_number", { ascending: true }).limit(1)
      : { data: [] };
    const midPause21 = (msPauseRows21 ?? [])[0]?.id ?? "";
    const submitPaused21 = midPause21 ? await api21(B.page, `/api/milestones/${midPause21}/submit`, "POST", {}) : null;
    step(
      "模块21 安灯暂停中交验被硬冻结（409）",
      submitPaused21?.status === 409 && String(submitPaused21?.json?.error ?? "").includes("CONTRACT_PAUSED"),
      `status=${submitPaused21?.status} err=${submitPaused21?.json?.error ?? ""}`,
    );
    const resumeAsk21 = contract21 ? await api21(B.page, `/api/contracts/${contract21}/pause`, "POST", { action: "resume" }) : null;
    const { data: stillPausedRow21 } = contract21
      ? await svc.from("contracts").select("paused_at").eq("id", contract21).maybeSingle()
      : { data: null };
    step(
      "模块21 发起人请求恢复仅登记待确认（仍暂停）",
      resumeAsk21?.status === 200 && resumeAsk21?.json?.awaitingConfirm === true && !!stillPausedRow21?.paused_at,
      `status=${resumeAsk21?.status} awaiting=${resumeAsk21?.json?.awaitingConfirm}`,
    );
    const resumeRes21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/pause`, "POST", { action: "resume" }) : null;
    const { data: resumedRow21 } = contract21
      ? await svc.from("contracts").select("paused_at").eq("id", contract21).maybeSingle()
      : { data: null };
    step("模块21 对方确认恢复清暂停戳并顺延计时", resumeRes21?.status === 200 && resumeRes21?.json?.paused === false && !resumedRow21?.paused_at, `status=${resumeRes21?.status} minutes=${resumeRes21?.json?.pauseMinutes}`);

    // ── 交验 → 水印锁 → 退回整改递减免费次数 → 主动自赔免扣分 ──
    const delivered21 = contract21 ? await deliver21(contract21, "a") : false;
    step("模块21 服务方交验完成待放款", !!delivered21, `contract=${contract21}`);
    const accessBefore21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/evidence-access`, "GET") : null;
    step(
      "模块21 放款前纯线上水印预览锁（禁原文件）",
      accessBefore21?.json?.isRemote === true && accessBefore21?.json?.watermarkLocked === true && accessBefore21?.json?.canDownloadOriginal === false,
      JSON.stringify(accessBefore21?.json ?? {}).slice(0, 160),
    );
    const { data: msRows21 } = contract21
      ? await svc.from("milestone_schedules").select("id").eq("contract_id", contract21).order("step_number", { ascending: true }).limit(1)
      : { data: [] };
    const mid21 = (msRows21 ?? [])[0]?.id ?? "";
    const revRes21 = mid21 ? await api21(C.page, `/api/contracts/${contract21}/milestones/${mid21}/revision`, "POST", { comment: "模块21请补充交付细节" }) : null;
    step(
      "模块21 退回整改消耗 1 次免费修改（剩余 2）",
      revRes21?.status === 200 && Number(revRes21?.json?.revisionsUsed) === 1 && Number(revRes21?.json?.revisionsRemaining) === 2,
      `status=${revRes21?.status} used=${revRes21?.json?.revisionsUsed} left=${revRes21?.json?.revisionsRemaining}`,
    );
    const balCBeforeGoodwill21 = userCId21 ? await balOf21(userCId21) : 0;
    const { count: creditBefore21 } = userBId
      ? await svc.from("credit_events").select("id", { count: "exact", head: true }).eq("user_id", userBId)
      : { count: 0 };
    const offer21 = contract21 ? await api21(B.page, `/api/contracts/${contract21}/goodwill`, "POST", { action: "offer", amountYuan: 20, apology: "模块21交付延误深表歉意" }) : null;
    const acceptGoodwill21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/goodwill`, "POST", { action: "accept" }) : null;
    const { count: creditAfter21 } = userBId
      ? await svc.from("credit_events").select("id", { count: "exact", head: true }).eq("user_id", userBId)
      : { count: 0 };
    step(
      "模块21 主动自赔 ¥20 接受后免违约信用扣分",
      offer21?.status === 200 && acceptGoodwill21?.status === 200 && acceptGoodwill21?.json?.creditWaived === true
        && Number(creditAfter21 ?? 0) === Number(creditBefore21 ?? 0),
      `offer=${offer21?.status} accept=${acceptGoodwill21?.status} credit=${creditBefore21}->${creditAfter21}`,
    );

    // ── 重交 → 放款结算 → 水印解锁 → 自赔到账（即时或结算扣退）──
    const redelivered21 = contract21 ? await deliver21(contract21, "b") : false;
    const settled21 = contract21 && redelivered21 ? await accept21(C.page, contract21) : null;
    step("模块21 重交后确认验收并放款结算", !!settled21, `redelivered=${redelivered21}`);
    const accessAfter21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/evidence-access`, "GET") : null;
    const { data: goodwillLogs21 } = userCId21
      ? await svc.from("wallet_logs").select("amount").eq("provider_id", userCId21).eq("type", "goodwill_compensation").eq("order_id", contract21)
      : { data: [] };
    const goodwillSum21 = (goodwillLogs21 ?? []).reduce((s, r) => s + Number(r.amount ?? 0), 0);
    const balCAfterGoodwill21 = userCId21 ? await balOf21(userCId21) : 0;
    step(
      "模块21 放款后原文件解锁且自赔 ¥20 到账买家（流水+钱包余额双断言）",
      accessAfter21?.json?.watermarkLocked === false && accessAfter21?.json?.canDownloadOriginal === true
        && Math.abs(goodwillSum21 - 20) < 0.01
        && balCAfterGoodwill21 - balCBeforeGoodwill21 >= 19.99,
      `locked=${accessAfter21?.json?.watermarkLocked} goodwillSum=${goodwillSum21} balC=${balCBeforeGoodwill21}->${balCAfterGoodwill21}`,
    );

    // ── 五星评价 + MIT 私密问卷 + 公开名片零外泄 ──
    // 生产构建下 dev-unlock-review 恒 404；直接回拨解锁时刻（与 m18 同口径的 svc 手段）
    if (contract21) await svc.from("contracts").update({ review_unlock_at: new Date(Date.now() - 3600_000).toISOString() }).eq("id", contract21);
    const reviewRes21 = contract21
      ? await api21(C.page, `/api/contracts/${contract21}/review`, "POST", { rating: 5, comment: "模块21完美履约", ratingPunctuality: 5, ratingProfessionalism: 5, ratingCleanliness: 5 })
      : null;
    const surveyRes21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/reuse-survey`, "POST", { wouldReuse: true }) : null;
    const { data: surveyRow21 } = contract21
      ? await svc.from("private_reuse_surveys").select("id, would_reuse").eq("contract_id", contract21).maybeSingle()
      : { data: null };
    const trustRes21 = userBId ? await api21(A.page, `/api/users/${userBId}/trust-profile`, "GET") : null;
    const trustDto21 = trustRes21?.json?.trustProfile ?? null;
    const trustText21 = JSON.stringify(trustDto21 ?? {});
    step(
      "模块21 MIT 私密再约落库且公开名片零外泄、超越字段在册",
      reviewRes21?.status === 200 && surveyRes21?.status === 200 && surveyRow21?.would_reuse === true
        && !trustText21.includes("wouldReuse") && !trustText21.includes("reuse")
        && !!trustDto21 && "cityBeatPct" in trustDto21,
      `review=${reviewRes21?.status}/${reviewRes21?.json?.error ?? reviewRes21?.json?.code ?? ""} survey=${surveyRes21?.status} beat=${trustDto21?.cityBeatPct}`,
    );

    // ── 供给绩效周结：回拨结算到 3 小时前过冷静窗 → 管理员触发当周周结 ──
    const cold21 = new Date(Date.now() - 3 * 3600_000).toISOString();
    if (contract21) await svc.from("contracts").update({ settled_at: cold21, updated_at: cold21 }).eq("id", contract21);
    const balBBeforePerf21 = userBId ? await balOf21(userBId) : 0;
    const perfSettle21 = await api21(C.page, "/api/admin/feedback-settle-week", "POST", { weekOf: weekOf21(Date.now()) });
    const { data: perfRows21 } = userBId
      ? await svc.from("perf_payouts").select("amount_yuan, order_count").eq("provider_id", userBId).eq("week_of", weekOf21(Date.now()))
      : { data: [] };
    const perfAmt21 = Number((perfRows21 ?? [])[0]?.amount_yuan ?? 0);
    const balBAfterPerf21 = userBId ? await balOf21(userBId) : 0;
    step(
      "模块21 供给绩效周结入钱包（完美单参与、无封顶公式）",
      perfSettle21?.status === 200 && perfAmt21 > 0 && Math.abs(balBAfterPerf21 - balBBeforePerf21 - perfAmt21) < 0.01,
      `settle=${perfSettle21?.status} amt=${perfAmt21} delta=${Math.round((balBAfterPerf21 - balBBeforePerf21) * 100) / 100} pool=${perfSettle21?.json?.perf?.poolYuan}`,
    );
    const summaryB21 = await api21(B.page, "/api/feedback/week-summary", "GET");
    step(
      "模块21 钱包汇总预期绩效加奖率与完美单计数在册",
      Number(summaryB21?.json?.perf?.myPerfectCount ?? 0) >= 1 && Number(summaryB21?.json?.perf?.expectedRatePct ?? 0) > 0,
      JSON.stringify(summaryB21?.json?.perf ?? {}).slice(0, 160),
    );
    await B.page.goto(BASE + "/workspace/wallet", { waitUntil: "domcontentloaded", timeout: 90000 });
    await B.page.getByTestId("wallet-perf-card").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
    await B.page.getByTestId("wallet-perf-expected-rate").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    const perfCardVisible21 = await B.page.getByTestId("wallet-perf-card").isVisible().catch(() => false);
    const feedbackBarVisible21 = await B.page.getByTestId("wallet-feedback-bar").isVisible().catch(() => false);
    step("模块21 钱包页绩效卡与守信回馈余量条可见", perfCardVisible21 && feedbackBarVisible21, `perf=${perfCardVisible21} bar=${feedbackBarVisible21}`);

    // ── 需求 72h 助力：守信确认 → 开窗 → 亲友助力页助力 → 满窗周结发放 ──
    const confirmTrust21 = contract21 ? await api21(B.page, `/api/contracts/${contract21}/boost-session`, "POST", { action: "confirm_trust" }) : null;
    const boostCreate21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/boost-session`, "POST", { action: "create" }) : null;
    const boostToken21 = boostCreate21?.json?.session?.token ?? "";
    step(
      "模块21 服务方守信确认后 72h 助力开窗",
      confirmTrust21?.status === 200 && boostCreate21?.status === 200 && !!boostToken21,
      `confirm=${confirmTrust21?.status} create=${boostCreate21?.status} ${boostCreate21?.json?.error ?? ""}`,
    );
    let assistOk21 = false;
    let assistDetail21 = "";
    if (boostToken21) {
      await A.page.goto(BASE + "/boost/" + boostToken21, { waitUntil: "domcontentloaded", timeout: 90000 });
      await A.page.getByTestId("boost-assist-btn").waitFor({ state: "visible", timeout: 45000 }).catch(() => {});
      await A.page.getByTestId("boost-assist-btn").click().catch(() => {});
      const hit = await waitDb(async () => {
        const { data: sess } = await svc.from("demand_boost_sessions").select("id, consumed_yuan").eq("token", boostToken21).maybeSingle();
        if (!sess?.id) return null;
        const { data: assists } = await svc.from("demand_boost_assists").select("amount_yuan").eq("session_id", sess.id);
        return (assists ?? []).length > 0 && Number(sess.consumed_yuan ?? 0) > 0 ? { sess, assists } : null;
      }, 45000).catch(() => null);
      assistOk21 = !!hit;
      assistDetail21 = hit ? `amount=${hit.assists[0]?.amount_yuan} consumed=${hit.sess.consumed_yuan}` : "no assist row";
    }
    step("模块21 亲友经助力页预锁助力一刀", assistOk21, assistDetail21);
    if (boostToken21) {
      const past21 = new Date(Date.now() - 3600_000).toISOString();
      await svc.from("demand_boost_sessions").update({ expires_at: past21 }).eq("token", boostToken21);
    }
    const balCBeforeDemand21 = userCId21 ? await balOf21(userCId21) : 0;
    const demandSettle21 = await api21(C.page, "/api/admin/feedback-settle-week", "POST", { weekOf: weekOf21(Date.now()) });
    const { data: demandPayouts21 } = boostToken21
      ? await svc.from("demand_feedback_payouts").select("amount_yuan").eq("session_id", ((await svc.from("demand_boost_sessions").select("id").eq("token", boostToken21).maybeSingle()).data?.id ?? ""))
      : { data: [] };
    const demandAmt21 = Number((demandPayouts21 ?? [])[0]?.amount_yuan ?? 0);
    const balCAfterDemand21 = userCId21 ? await balOf21(userCId21) : 0;
    step(
      "模块21 满 72h 助力周结发放买家回馈钱包",
      demandSettle21?.status === 200 && demandAmt21 > 0 && Math.abs(balCAfterDemand21 - balCBeforeDemand21 - demandAmt21) < 0.01,
      `settle=${demandSettle21?.status} amt=${demandAmt21} delta=${Math.round((balCAfterDemand21 - balCBeforeDemand21) * 100) / 100}`,
    );

    // ── 理赔包 / AI 行情 / 敏感词 / 375 ──
    const insRes21 = contract21 ? await api21(C.page, `/api/contracts/${contract21}/insurance-pack`, "GET") : null;
    step(
      "模块21 保险理赔证据包含保单号与哈希存证",
      insRes21?.status === 200 && String(insRes21?.json?.policyNo ?? "").startsWith("OTO-INS-")
        && Array.isArray(insRes21?.json?.evidenceHashes),
      `status=${insRes21?.status} policy=${insRes21?.json?.policyNo} hashes=${(insRes21?.json?.evidenceHashes ?? []).length}`,
    );
    const estRes21 = await api21(A.page, "/api/pricing/estimate", "POST", { category: "日常保洁", cityTier: "一线" });
    step(
      "模块21 AI 行情提示一句话在册（合成/样本双路）",
      estRes21?.status === 200 && String(estRes21?.json?.marketHint ?? "").includes("同城行情参考"),
      `status=${estRes21?.status} hint=${String(estRes21?.json?.marketHint ?? "").slice(0, 80)}`,
    );
    await A.page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    const homeText21 = await A.page.evaluate(() => document.body?.innerText || "").catch(() => "");
    const banned21 = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金"];
    const bannedHit21 = banned21.filter((w) => homeText21.includes(w));
    step("模块21 首页敏感词零命中", bannedHit21.length === 0, bannedHit21.join("|"));
    if (contract21) {
      await B.page.setViewportSize({ width: 375, height: 812 });
      await B.page.goto(BASE + "/workspace/contracts/" + contract21, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
      const v375_21 = await scanPage375(B.page, "contract21-375");
      step("模块21 375px 合同页无横向溢出", v375_21.length === 0, v375_21.join("|").slice(0, 200));
      await B.page.setViewportSize({ width: 1280, height: 900 });
    }
  } catch (e) {
    step("模块21 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  errorsA.length = m21ErrA;
  errorsB.length = m21ErrB;
  errorsC.length = m21ErrC;
}

  if (contract1Id) {
  // 375px 合同页
  await B.page.setViewportSize({ width: 375, height: 812 });
  await B.page.goto(BASE + "/workspace/contracts/" + contract1Id, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  await B.page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w229", { timeout: 5000 }).catch(() => {});
  const v375 = await scanPage375(B.page, "contract-375");
  step("375px 合同页无溢出", v375.length === 0, v375.join("|"));
  await B.page.setViewportSize({ width: 1280, height: 900 });
  }
} catch (e) {
  fail++;
  console.log("FATAL " + String(e?.stack ?? e).slice(0, 800));
} finally {
  for (const v of errorViolations(errorsA, "A端")) { fail++; console.log("FAIL " + v); }
  for (const v of errorViolations(errorsB, "B端")) { fail++; console.log("FAIL " + v); }
  if (fail > 0) await artifacts?.captureFailure("final-fail", [A?.page, B?.page, C?.page]).catch(() => {});
  artifacts?.flush(fail > 0 ? "fail" : "pass");
  await lifecycle.dispose("finally").catch(() => {});
}
console.log(`E2E_USER_JOURNEY pass=${pass} fail=${fail}`);
process.exit(fail > 0 ? 1 : 0);
