/**
 * 8B E2E-1 · AI 对话舱全交互确定性考卷（mock interpret，真实浏览器点击）。
 * 用法：node scripts/e2e-user-cabin.mjs [--only=<section,...>] [--list] [--help] [--fresh-setup]（服务未起时 lifecycle 自动单实例拉起）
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
import { createAuthedContext, createGuestContext, loginViaEmailForm, resolveAccount } from "./lib/e2e-auth.mjs";
import { ensureServer, createLifecycle, reclaimStaleTestChrome } from "./lib/e2e-lifecycle.mjs";
import { createArtifacts } from "./lib/e2e-artifacts.mjs";
import { captureSeedSnapshots, cleanupRunData } from "./lib/e2e-db-cleanup.mjs";

const BASE = getE2eBaseUrl();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function step(name, cond, extra = "") {
  lifecycle?.touch(name);
  artifacts?.recordStep(name, !!cond);
  if (cond) { pass++; console.log(`PASS ${name} ${extra}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}
/** UI 第 2 刀：草案卡低频明细默认收进「价格明细与更多约定」抽屉，交互前先真实展开（幂等）。 */
async function expandPpcAdvanced(p) {
  const t = p.getByTestId("ppc-advanced-toggle");
  const visible = await t.isVisible().catch(() => false);
  if (!visible) return;
  const expanded = await t.getAttribute("aria-expanded").catch(() => null);
  if (expanded !== "true") await t.click().catch(() => {});
}

function loadEnv(p) {
  const m = {};
  if (!existsSync(p)) return m;
  // 9 批修复：CRLF 文件必须按 /\r?\n/ 切分（旧写法 split("\n") 整行正则失配 → svc 恒 null、清理从未执行）
  for (const l of readFileSync(p, "utf8").split(/\r?\n/)) {
    const x = l.match(/^([A-Z_]+)=(.*)$/);
    if (x) m[x[1]] = x[2].trim();
  }
  return m;
}
const env = { ...loadEnv(".env"), ...loadEnv(".env.local") };
const svc = env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;

const SECTION_KEYS = ["guest", "register", "main", "appeal", "tiers", "toggles", "habit", "onboarding", "scan375", "llm"];
const SECTION_DEPS = { guest: [], register: [], main: [], appeal: [], tiers: [], toggles: [], habit: [], onboarding: [], scan375: [], llm: [] };
function printCabinHelp() {
  console.log([
    "usage: node scripts/e2e-user-cabin.mjs [--only=<section,...>] [--list] [--help] [--fresh-setup]",
    "  no args = FULL run (all sections, 83 assertions; budget shell timeout 600000-900000ms)",
    `  sections: ${SECTION_KEYS.join(",")}`,
    "  non-guest/register sections need the logged-in main page (auth cache reused)",
    "  env: E2E_TIMEOUT_MS / E2E_MODULE_TIMEOUT_MS / E2E_STEP_STALL_MS / E2E_MANAGE_SERVER=1 / E2E_FRESH_BUILD=1 / E2E_START_MODE=next|standalone / E2E_REAL_LLM=1",
  ].join("\n"));
}
const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) { printCabinHelp(); process.exit(0); }
if (argv.includes("--list")) { for (const s of SECTION_KEYS) console.log(`${s} deps=${(SECTION_DEPS[s] ?? []).join(",") || "-"}`); process.exit(0); }
const unknownArgs = argv.filter((a) => !a.startsWith("--only=") && a !== "--fresh-setup");
if (unknownArgs.length) { console.error(`[cabin] unknown arg(s): ${unknownArgs.join(", ")}`); printCabinHelp(); process.exit(2); }
const ONLY_SET = (() => {
  const raw = (argv.find((a) => a.startsWith("--only=")) ?? "").slice(7);
  if (!raw) return null;
  const out = new Set();
  for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!SECTION_KEYS.includes(part)) { console.error(`[cabin] unknown section: ${part}`); printCabinHelp(); process.exit(2); }
    out.add(part);
    for (const d of SECTION_DEPS[part] ?? []) out.add(d);
  }
  return out;
})();
const FULL_RUN = !ONLY_SET;
const NEED_MAIN = FULL_RUN || [...ONLY_SET].some((s) => s !== "guest" && s !== "register");
if (FULL_RUN) console.warn("[cabin] WARN no --only: FULL run (all sections). Prefer --only=<section> slices for daily work.");
else console.log(`[cabin] --only slice: ${[...ONLY_SET].join(",")} needMain=${NEED_MAIN}`);
let lifecycle = null;
let artifacts = null;
function runSection(key) {
  const on = !ONLY_SET || ONLY_SET.has(key);
  if (on) { lifecycle?.beginModule(key); artifacts?.beginModule(key); }
  return on;
}
const TIME_Q = "希望什么时候上门？比如：明天上午 10 点";
const AREA_Q = "服务地址在哪里？比如：幸福家园小区";

function guided(vals = {}) {
  return [
    { key: "itemInfo", question: "是什么物品？", options: ["普通物品", "贵重物品", "其他"], required: true, value: vals.itemInfo ?? "", widget: "chips" },
    { key: "weight", question: "物品多重？", options: ["5kg以内", "5-15kg", "15kg以上"], required: true, value: vals.weight ?? "", widget: "chips" },
    { key: "fragileConfirm", question: "易碎吗？", options: ["易碎轻拿轻放", "不怕磕碰"], required: false, value: vals.fragile ?? "", widget: "toggle" },
    { key: "contactMethod", question: "取件联系谁、怎么交接？", options: ["当面交接", "放驿站/前台", "电话联系我"], required: true, value: vals.contact ?? "", widget: "chips" },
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
  if (text.includes("易碎品") || text.includes("易碎轻拿轻放")) {
    return {
      ...common,
      draft: scrambled,
      missing: [],
      question: null,
      guidedFields: guided({ itemInfo: "其他", weight: "5kg以内", fragile: "易碎轻拿轻放", pickup: "公司前台" }),
    };
  }
  if (text.includes("上门按摩做全身推拿") || text.includes("对技师有什么偏好") || text.includes("需要多长时间") || text.includes("技师：女性技师优先") || text.includes("技师：男性技师优先") || text.includes("多长时间：")) {
    // 8C Problem2 锁：address 题声明 chips 但 options 为空 —— 必须强制渲染真输入框（绝不空白卡）。
    // 11 批：故意混入三条同槽位重复项（全身spa×3）与可改时长/性别偏好，验证归一去重与保留。
    const durVal = text.includes("：360") ? "360" : "90分钟";
    const genderVal = text.includes("技师：女性技师优先") || text.includes("关于「对技师有什么偏好」：女性技师优先") ? "女性技师优先" : text.includes("技师：男性技师优先") || text.includes("关于「对技师有什么偏好」：男性技师优先") ? "男性技师优先" : "";
    return {
      draft: { category: "上门按摩", time: "今天", area: "", budgetYuan: 150, note: "全身推拿90分钟，女性技师优先" },
      missing: ["area"],
      question: "请提供详细地址（小区/门牌号）",
      photoFacts: [],
      source: "llm",
      domainProfile: { scene: "上门按摩", focusTags: ["技师资质", "服务安全"] },
      guidedFields: [
        { key: "serviceItem", question: "想做哪个项目？", options: ["全身推拿", "全身SPA"], required: true, value: "全身spa", widget: "chips" },
        { key: "projectName", question: "具体服务项目是什么？", options: [], required: true, value: "全身spa", widget: "chips" },
        { key: "serviceType", question: "想做的项目", options: [], required: true, value: "全身spa", widget: "chips" },
        { key: "duration", question: "需要多长时间？", options: ["45分钟", "90分钟"], required: true, value: durVal, widget: "chips" },
        { key: "contraindication", question: "有伤病或禁忌部位吗？", options: ["没有", "腰部不适"], required: false, value: "", widget: "toggle" },
        { key: "healthNote", question: "最近身体有什么要注意的？", options: [], required: false, value: "", widget: "text" },
        { key: "therapistPref", question: "对技师有什么偏好？", options: ["不限", "女性技师优先", "男性技师优先"], required: false, value: genderVal, widget: "chips" },
        { key: "address", question: "请提供详细地址（小区/门牌号）", options: [], required: true, value: "", widget: "chips" },
      ],
      suggestedStages: [{ title: "技师上门与服务", weightPct: 100, acceptance: "完成推拿服务" }],
      liveProtocolPreview: {
        title: "上门按摩服务协议",
        responsibilities: ["技师持证上门按约服务"],
        acceptanceRules: ["技师上门与服务（100%）：完成推拿服务"],
        breachNotes: ["爽约按规则赔付"],
      },
    };
  }
  return { ...common, draft: base, missing: ["time", "area"], question: TIME_Q, guidedFields: guided() };
}

const startedAt = new Date().toISOString();
let seedSnapshots = null;
let dbCleanupDone = false;
reclaimStaleTestChrome();
const serverHandle = await ensureServer({ baseUrl: BASE });
const sliceMode = !!ONLY_SET;
lifecycle = createLifecycle({
  name: "cabin", baseUrl: BASE,
  timeoutMs: Number(process.env.E2E_TIMEOUT_MS || (sliceMode ? 540000 : 900000)),
  moduleTimeoutMs: Number(process.env.E2E_MODULE_TIMEOUT_MS || (sliceMode ? 360000 : 0)),
  stallMs: Number(process.env.E2E_STEP_STALL_MS || 180000),
  onTimeout: async () => { await artifacts?.captureFailure("watchdog", [page].filter(Boolean)).catch(() => {}); },
});
artifacts = createArtifacts("cabin");
lifecycle.installSignals();
lifecycle.start();
lifecycle.setUrlProvider(() => page?.url?.() || BASE);
lifecycle.register(serverHandle.stop);
lifecycle.register(finalizeDbCleanup);

const browser = await chromium.launch(getDefaultLaunchOptions());
lifecycle.register(async () => { await browser.close().catch(() => {}); });
const bag = [];
let page = null;
let m12cErrMark = -1;
async function ensureMainPage() {
  if (page) return page;
  const r = await createAuthedContext(browser, BASE, "A", { bag, attach: (p, b) => attachErrorCollectors(p, b) });
  page = r.page;
  artifacts?.attach(page, "main");
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  return page;
}

/** 幂等收尾清理：子→父全表按窗口删除 + 种子快照还原（finally 与信号/watchdog 共用一份）。 */
async function finalizeDbCleanup() {
  if (dbCleanupDone) return;
  dbCleanupDone = true;
  if (!svc) { fail++; console.log("FAIL 清理未执行（svc 不可用，env 解析异常）"); return; }
  try {
    const res = await cleanupRunData(svc, { startedAt, titlePrefixes: ["同城跑腿", "模块4地板测试单"], extraEmails: [module1RegEmail].filter(Boolean), snapshots: seedSnapshots });
    console.log(`CLEANUP deleted=${res.deletedTotal} errors=${res.errors.length} residue=${Object.keys(res.residue).length}`);
    for (const e of res.errors) console.log("CLEANUP_ERR " + e);
    if (Object.keys(res.residue).length) console.log("[cabin] cleanup residue=" + JSON.stringify(res.residue));
    if (!res.ok) { fail++; console.log("FAIL 清理残留/错误（见 CLEANUP_ERR 与 residue）"); }
  } catch (e) {
    fail++;
    console.log("CLEANUP FAIL: " + String(e?.message ?? e).slice(0, 200));
  }
}
let publishedDemandId = null;
let module1RegEmail = null;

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
  seedSnapshots = svc ? await captureSeedSnapshots(svc).catch(() => null) : null;
  // ── 模块1 游客：拆墙后可见完整对话舱，胶囊本地预设零成本冷启动，登录保留草案 ──
  if (runSection("guest")) {
  {
    const { ctx: guestCtx, page: gp } = await createGuestContext(browser, { bag, attach: (p, b) => attachErrorCollectors(p, b) });
    artifacts?.attach(gp, "guest");
    const gWait = async (fn, label, timeout = 45000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        try { if (await fn()) return true; } catch { /* 跳转中 */ }
        await gp.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w1", { timeout: 5000 }).catch(() => {});
      }
      console.log(`GUEST_WAIT_TIMEOUT ${label}`);
      return false;
    };
    const gText = async () => gp.evaluate(() => document.body.innerText).catch(() => "");
    await gp.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
    await gp.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w2", { timeout: 5000 }).catch(() => {});
    const guestHomeOk = await gWait(async () => (await gp.getByTestId("guest-login-btn").isVisible().catch(() => false)) && (await gp.getByLabel("需求输入").isVisible().catch(() => false)), "guest-home-visible");
    step("模块1 游客首页见登录钮且对话舱不再被登录墙吞掉", guestHomeOk);
    await gp.getByRole("button", { name: /精致家政保洁/ }).first().click().catch(() => {});
    const presetOk = await gWait(async () => (await gText()).includes("家政保洁"), "guest-preset-draft", 30000);
    step("模块1 游客点情境胶囊本地预设出草案（0 Token 冷启动）", presetOk);
    await gp.getByLabel("需求输入").fill("文件很贵重请小心").catch(() => {});
    await gp.keyboard.press("Enter").catch(() => {});
    const typedOk = await gWait(async () => (await gText()).includes("文件很贵重请小心"), "guest-typed-echo", 45000);
    step("模块1 游客可打字对话 1 句（配额内真实解读）", typedOk);
    // 第4刀裁决：gemini-4-live 入口默认环境门控隐藏（未开 NEXT_PUBLIC_GEMINI_LIVE_ENABLED 时按钮不存在）；
    // 门控开启时仍走「点通话→登录抽屉」，关闭时改点登录钮达成同一登录续接链路（期望与产品口径对齐）。
    const liveBtnVisible = await gp.getByLabel("实时通话").isVisible().catch(() => false);
    if (liveBtnVisible) {
      await gp.getByLabel("实时通话").click().catch(() => {});
    } else {
      await gp.getByTestId("guest-login-btn").click().catch(() => {});
    }
    const sheetOk = await gWait(async () => gp.getByTestId("auth-tab-login").isVisible().catch(() => false), "guest-live-login-sheet", 30000);
    step("模块1 游客点实时通话（门控开启时）或登录钮温柔弹出登录抽屉", sheetOk);
    await loginViaEmailForm(gp, resolveAccount("A")).catch(() => {});
    await gp.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w3", { timeout: 5000 }).catch(() => {});
    const restored = await gWait(async () => {
      const t = await gText();
      const stillGuest = await gp.getByTestId("guest-login-btn").count().catch(() => 0);
      return t.includes("家政保洁") && stillGuest === 0;
    }, "guest-draft-restored", 45000);
    step("模块1 登录后草案完整保留（sessionStorage 续接）", restored);
    // 游客态 /api/profile 的 401 是未登录预期响应（抽屉温柔提示的代价），只剔该类控制台资源错误；pageerror/其他 console 仍全额计入
    for (let i = bag.length - 1; i >= 0; i--) {
      if (/Failed to load resource:.*401/.test(bag[i])) bag.splice(i, 1);
    }
    await guestCtx.close().catch(() => {});
  }
  }

  // ── 模块1 注册 Tab：协议勾选门禁 + 邮箱注册全链 ──
  if (runSection("register")) {
  {
    const { ctx: regCtx, page: rp } = await createGuestContext(browser, { bag, attach: (p, b) => attachErrorCollectors(p, b) });
    artifacts?.attach(rp, "register");
    module1RegEmail = `module1reg${Date.now()}@oto.test`;
    await rp.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
    await rp.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w4", { timeout: 5000 }).catch(() => {});
    await rp.getByTestId("guest-login-btn").click().catch(() => {});
    await rp.getByTestId("auth-tab-register").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await rp.getByTestId("auth-tab-register").click().catch(() => {});
    await rp.getByTestId("register-name-input").fill("模块1测试用户").catch(() => {});
    await rp.getByTestId("register-email-input").fill(module1RegEmail).catch(() => {});
    await rp.getByTestId("register-password-input").fill("Check123!").catch(() => {});
    const disabledBefore = await rp.getByTestId("register-submit").isDisabled().catch(() => false);
    step("模块1 未勾选协议时注册按钮禁用", disabledBefore === true);
    await rp.getByTestId("auth-agree").click().catch(() => {});
    await rp.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w5", { timeout: 5000 }).catch(() => {});
    const enabledAfter = await rp.getByTestId("register-submit").isEnabled().catch(() => false);
    step("模块1 勾选协议后注册按钮可用", enabledAfter === true);
    await rp.getByTestId("register-submit").click().catch(() => {});
    const regOk = await rp.waitForFunction(() => {
      const t = document.body.innerText;
      return !document.querySelector('[data-testid="guest-login-btn"]') && t.includes("今天想办什么事");
    }, null, { timeout: 45000 }).then(() => true).catch(() => false);
    step("模块1 邮箱注册全链落地登录态", regOk);
    await regCtx.close().catch(() => {});
  }
  }

  // 登录 A（auth 缓存 / 邮箱表单，生产可用）
  if (NEED_MAIN) await ensureMainPage();

  // 确定性 mock（只拦 interpret，发布走真实接口；单片 section 也需要）
  if (page) {
  await page.route("**/api/publish/interpret", async (route) => {
    const body = route.request().postDataJSON();
    const txt = String(body?.text ?? "").trim();
    if (txt === "同城跑腿") {
      // 切换判定走真实服务端（确定性逻辑不依赖 LLM 返回细节）
      await route.continue();
      return;
    }
    if (txt.includes("当面交接")) {
      // 未答保留确定性场景：本轮服务端列表故意不含取件地址题（模拟 LLM 换题），
      // 客户端合并必须把上一轮必填未答项保留回来（与服务端保留逻辑双层同口径）。
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          draft: { category: "同城跑腿", time: "今天上午10点", area: "别处", budgetYuan: 999, note: "" },
          missing: [],
          question: "易碎吗？请确认一下",
          photoFacts: [],
          source: "llm",
          domainProfile: { scene: "同城跑腿", focusTags: ["取送双址核销"] },
          guidedFields: guided({ contact: "当面交接" }).filter((g) => g.key !== "pickupAddress"),
          suggestedStages: STAGES,
          liveProtocolPreview: PREVIEW,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(mockBody(txt)),
    });
  });
  }

  if (runSection("main")) {
  // ── 模块2 地址双保险 + 接单模式：精确门牌输入、存常用地址、纯线上开关、报价模式手切 ──
  {
    await page.getByRole("button", { name: /精致家政保洁/ }).first().click().catch(() => {});
    const panelVisible = await page.getByTestId("address-panel").waitFor({ state: "visible", timeout: 30000 }).then(() => true).catch(() => false);
    step("模块2 对话舱右侧见地址面板", panelVisible);
    await page.getByTestId("exact-address-input").fill("幸福家园3号楼2单元802室").catch(() => {});
    await page.getByLabel("常用地址备注名").fill("家").catch(() => {});
    await page.getByTestId("save-address-btn").click().catch(() => {});
    const addrSaved = await waitFor(async () => (await bodyText()).includes("已存入常用地址簿"), "module2-save-address", 20000);
    step("模块2 精确门牌存入常用地址簿（仅本人可见）", addrSaved);
    const publicMasked = await waitFor(async () => (await bodyText()).includes("幸福家园附近"), "module2-public-mask", 15000);
    step("模块2 面板只回显脱敏商圈（幸福家园附近）", publicMasked);
    await page.getByTestId("online-only-toggle").click().catch(() => {});
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w6", { timeout: 5000 }).catch(() => {});
    const onlinePressed = await page.getByTestId("online-only-toggle").getAttribute("aria-checked").catch(() => null);
    step("模块2 纯线上开关可切换（免地址与距离）", onlinePressed === "true", `aria=${onlinePressed}`);
    await page.getByTestId("online-only-toggle").click().catch(() => {});
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w7", { timeout: 5000 }).catch(() => {});
    // 草案卡在生成草案前只显示占位：先点一枚情境胶囊长出草案，模式控件随之出现
    await page.getByRole("button", { name: /精致家政保洁/ }).first().click().catch(() => {});
    await page.getByTestId("ppc-advanced-toggle").waitFor({ state: "visible", timeout: 60000 }).catch(() => {});
    await expandPpcAdvanced(page);
    await page.getByTestId("quote-mode-b").waitFor({ state: "visible", timeout: 60000 }).catch(() => {});
    await page.getByTestId("quote-mode-b").click().catch(() => {});
    const bOk = await waitFor(async () => page.evaluate(() => document.querySelector('[data-testid="quote-mode-b"]')?.getAttribute("aria-checked") === "true").catch(() => false), "module2-quote-mode-b", 20000);
    const bChecked = bOk ? "true" : await page.evaluate(() => document.querySelector('[data-testid="quote-mode-b"]')?.getAttribute("aria-checked") ?? document.querySelector('[data-testid="quote-mode-b"]')?.outerHTML?.slice(0, 120) ?? "missing").catch(() => null);
    step("模块2 接单模式可手动切到多人报价比选（AI 建议位在场）", bChecked === "true", `aria=${bChecked}`);
    await page.getByTestId("quote-mode-a1").click().catch(() => {});

    // 模块4 时长缩放地板：360 分钟 ¥55 应被服务端硬卡
    const floorBagMark = bag.length;
    const floorRes = await page.evaluate(async () => {
      const r = await fetch("/api/demands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "模块4地板测试单",
          budget: 55,
          category: "上门按摩",
          bizParams: { domainFocus: { guided: { duration: "360 分钟" } } },
        }),
      });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, code: j.code ?? null, floorYuan: j.floorYuan ?? null };
    }).catch(() => ({ status: 0, code: null, floorYuan: null }));
    step("模块4 360分钟低价被缩放地板硬卡禁止发布", floorRes.status === 403 && floorRes.code === "PRICE_BELOW_FLOOR", `status=${floorRes.status} floor=${floorRes.floorYuan}`);
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w8", { timeout: 5000 }).catch(() => {});
    bag.length = floorBagMark; // 预期 403 门禁拦截不计入页面错误
  }


  // ── 8C 中途切换品类（老板截图原样复现 → 真实服务端 switch_demand 清洗）──
  await page.getByRole("button", { name: /新建需求/ }).first().click().catch(() => {});
  // 第4B刀：按摩胶囊已下线，深流程改打字输入同一句（mock 分流按句面关键词，与胶囊无关）
  await page.getByLabel("需求输入").fill("上门按摩做全身推拿90分钟，女性技师优先，预算150元").catch(() => {});
  await page.keyboard.press("Enter").catch(() => {});
  const sw1 = await waitFor(async () => (await bodyText()).includes("上门按摩") && (await bodyText()).includes("请提供详细地址"), "按摩草案");
  step("切换前：按摩草案生成", sw1);
  const addrInputCount = await page.locator("[data-testid='guided-fields'] input").count().catch(() => 0);
  step("8C 空白卡封杀：详细地址题渲染真输入框", addrInputCount > 0, `inputs=${addrInputCount}`);

  // ── 11 批：槽位去重 / 性别偏好保留 / 时长等比定价 / 附加要求涨价 / 合规拦截 / 隐私禁拍 ──
  const readRecPrice = async () => {
    const bt = await page.evaluate(() => document.querySelector("[data-testid='price-basis']")?.textContent ?? "").catch(() => "");
    const m = bt.match(/建议价 ¥(\d+)/);
    return m ? Number(m[1]) : null;
  };
  const spaRows = await page.locator("[data-testid='protocol-preview'] button", { hasText: "全身spa" }).count().catch(() => -1);
  step("11批 三行全身spa 归一为一行", spaRows === 1, `rows=${spaRows}`);
  const privacyTxt = await page.evaluate(() => document.querySelector("[data-testid='privacy-no-photo']")?.textContent ?? "").catch(() => "");
  const photoSwitchBtns = await page.locator("[data-testid='protocol-preview'] button", { hasText: "完工对比照片" }).count().catch(() => -1);
  step("11批 按摩隐私禁拍：无对比照开关+打卡核销提示", privacyTxt.includes("不拍对比照片") && photoSwitchBtns === 0, `switches=${photoSwitchBtns}`);
  await expandPpcAdvanced(page);
  step("11批 条款多行文本域（不截断）", (await page.locator("textarea[aria-label='交付要求1']").count().catch(() => 0)) > 0);

  // 性别偏好在「其余待选」收拢条里找得回并可选
  await page.getByRole("button", { name: /其余待选\/可选偏好/ }).click();
  await page.getByRole("button", { name: "女性技师优先", exact: true }).first().click();
  const genderOk = await waitFor(async () => (await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "")).includes("女性技师优先"), "性别偏好确认", 60000);
  step("11批 技师性别偏好不丢失（收拢条可选并确认）", genderOk);

  // 展开参考价依据，记录改时长前的建议价
  await page.locator("[data-testid='price-suggestion'] button").first().click().catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w9", { timeout: 5000 }).catch(() => {});
  const recBefore = await readRecPrice();
  step("11批 改时长前建议价可读", recBefore !== null && recBefore > 0, `¥${recBefore}`);

  // 时长改 360：点已确认胶囊原地改 → 参考价等比上浮、依据写明 360 分钟（6 小时）
  await page.getByRole("button", { name: "修改已确认项：需要多长时间？" }).click().catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w10", { timeout: 5000 }).catch(() => {});
  await page.getByLabel("修改需要多长时间？").fill("360");
  await page.keyboard.press("Enter");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w11", { timeout: 5000 }).catch(() => {});
  const recAfter360 = await readRecPrice();
  const basisAfter360 = await page.evaluate(() => document.querySelector("[data-testid='price-basis']")?.textContent ?? "").catch(() => "");
  step("11批 360分钟参考价显著上浮且依据写明时长", recBefore !== null && recAfter360 !== null && recAfter360 >= recBefore * 3 && basisAfter360.includes("360 分钟（6 小时）"), `¥${recBefore}→¥${recAfter360}`);

  // 加合法交付要求 → 参考价继续上浮且依据点名
  await page.getByRole("button", { name: /加一条交付要求/ }).click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w12", { timeout: 5000 }).catch(() => {});
  const lastResp = page.locator("textarea[aria-label^='交付要求']").last();
  await lastResp.fill("自带精油和毛巾");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w13", { timeout: 5000 }).catch(() => {});
  const recWithExtra = await readRecPrice();
  const basisWithExtra = await page.evaluate(() => document.querySelector("[data-testid='price-basis']")?.textContent ?? "").catch(() => "");
  step("11批 合法附加要求涨价并点名依据", recAfter360 !== null && recWithExtra !== null && recWithExtra > recAfter360 && basisWithExtra.includes("自带耗材/精油"), `¥${recWithExtra}`);

  // 12 批三级：私密场景着装偏好只给琥珀温和提醒（无红色横幅、不扣涉黄帽子）且不加价
  await lastResp.fill("要求穿特殊丝袜服务");
  const softShown = await waitFor(async () => (await page.locator("[data-testid='compliance-notice']").count().catch(() => 0)) > 0, "合规软提醒", 30000);
  step("12批 私密着装偏好软提醒（非涉黄拦截）", softShown && (await page.locator("[data-testid='compliance-warning']").count().catch(() => 0)) === 0);
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w14", { timeout: 5000 }).catch(() => {});
  const recBad = await readRecPrice();
  step("12批 偏好条目不涨价", recBad !== null && recAfter360 !== null && recBad <= recAfter360, `¥${recBad}`);
  await lastResp.fill("自带精油和毛巾");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w15", { timeout: 5000 }).catch(() => {});
  step("12批 改回合规后软提醒消失", (await page.locator("[data-testid='compliance-notice']").count().catch(() => 0)) === 0);

  // 公开商业场景着装放行 + 估价接口三级（APIRequestContext 直打，共享登录 Cookie 且不产生页面控制台噪声）+ 审计入库断言
  const estChecks = await (async () => {
    const post = async (body) => {
      const r = await page.request.post(`${BASE}/api/pricing/estimate`, { data: body });
      const j = await r.json().catch(() => null);
      return { status: r.status(), j };
    };
    const pub = await post({ category: "摄影活动", extras: ["cosplay服装造型"], guidedValues: {} });
    const priv = await post({ category: "上门按摩", extras: ["要求穿特殊丝袜服务"], guidedValues: {} });
    const base = await post({ category: "上门按摩", extras: [], guidedValues: {} });
    const hard = await post({ category: "上门按摩", extras: ["提供性服务"], guidedValues: {} });
    return { pub: pub.status, priv: priv.status, hard: hard.status, hardBody: JSON.stringify(hard.j).slice(0, 160), privRec: priv.j?.suggestion?.recommendedYuan ?? null, baseRec: base.j?.suggestion?.recommendedYuan ?? null };
  })().catch(() => null);
  step("12批 公开场景估价放行/私密偏好放行不加价/违法400", !!estChecks && estChecks.pub === 200 && estChecks.priv === 200 && estChecks.hard === 400 && estChecks.privRec === estChecks.baseRec, JSON.stringify(estChecks));
  if (svc) {
    await sleep(1200);
    const { data: auditRows } = await svc.from("compliance_audit_logs").select("id,tier,source").eq("source", "pricing.estimate").gte("created_at", startedAt).limit(5);
    step("12批 合规命中审计入库", (auditRows ?? []).length >= 2, `rows=${(auditRows ?? []).length}`);
  }

  // 对话输入违法红线：点发送当场被合规气泡拦截（不生成草案轮次）
  const chatIn2 = page.locator("input[aria-label='需求输入']");
  await chatIn2.fill("提供上门性服务陪睡");
  await page.getByRole("button", { name: "发送" }).click();
  const chatBlocked = await waitFor(async () => (await bodyText()).includes("平台合规"), "对话合规拦截", 30000);
  step("12批 对话输入违法红线被拦截提示", chatBlocked);
  await chatIn2.fill("").catch(() => {});
  // 9 批：分期默认关，先拨开开关展开编辑器再测布局，测完拨回关（不影响后续 R1 默认关断言）
  await expandPpcAdvanced(page);
  await page.getByTestId("staged-toggle").click().catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w16", { timeout: 5000 }).catch(() => {});
  const stageLayout = await page.evaluate(() => {
    const row = document.querySelector("[data-testid='stage-row']");
    if (!row) return null;
    const title = row.querySelector("input[aria-label='阶段1名称']");
    const weight = row.querySelector("input[aria-label*='权重']");
    if (!title || !weight) return null;
    const tr = title.getBoundingClientRect();
    const wr = weight.getBoundingClientRect();
    return { titleBottom: tr.bottom, weightTop: wr.top, titleWidth: tr.width };
  }).catch(() => null);
  await page.getByTestId("staged-toggle").click().catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w17", { timeout: 5000 }).catch(() => {});
  step("8C 分期标题独立首行不被挤压截断", !!stageLayout && stageLayout.titleBottom <= stageLayout.weightTop + 2 && stageLayout.titleWidth >= 200, JSON.stringify(stageLayout));
  const chatInput = page.locator("input[aria-label='需求输入']");
  await chatInput.fill("同城跑腿");
  await page.getByRole("button", { name: "发送" }).click();
  const sw2 = await waitFor(async () => (await bodyText()).includes("切换为「同城跑腿」"), "switch_demand 承接气泡", 60000);
  step("切换承接气泡", sw2);
  let tSw = await bodyText();
  step("切换后类目=同城跑腿且服务地点非品类名", tSw.includes("同城跑腿") && !tSw.includes("服务地点\n同城跑腿") && !tSw.includes("服务地点: 同城跑腿"));
  const stageTitles = await page.evaluate(() =>
    [...document.querySelectorAll("input[aria-label^='阶段'][aria-label$='名称']")].map((i) => i.value),
  ).catch(() => []);
  step("旧分期「技师上门」已清除", !stageTitles.some((t) => t.includes("技师")));
  // 根治第2刀：取件地址槽在聚焦外（步序3），断言改读「聚焦区 + 草案卡交付清单」组合口径并等待渲染落位
  const guidedAfterSwitch = await waitFor(async () => {
    const t = await page.evaluate(() => {
      const a = document.querySelector("[data-testid='guided-fields']")?.textContent ?? "";
      const b = document.querySelector("[data-testid='protocol-preview']")?.textContent ?? "";
      return a + "\n" + b;
    }).catch(() => "");
    return !t.includes("请提供详细地址（小区/门牌号）") && t.includes("取件地址") ? t : "";
  }, "切换后跑腿引导", 30000);
  step("旧引导「请提供详细地址」已清除（切换后为跑腿引导）", !!guidedAfterSwitch);
  // 一键新建重置
  await page.getByRole("button", { name: /新建需求/ }).first().click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w18", { timeout: 5000 }).catch(() => {});
  tSw = await bodyText();
  step("↺新建需求清空草案", tSw.includes("今天想办什么事"));

  // 1) 示例胶囊 → 微件渲染（chips + toggle + 真文本输入框）
  await page.getByText("精致家政保洁").first().click();
  const r1 = await waitFor(async () => (await bodyText()).includes("是什么物品？"), "R1 guided");
  step("R1 引导渲染", r1);
  const chips = await page.locator("[data-testid='guided-fields'] button").allInnerTexts().catch(() => []);
  step("R1 chips 含 其他/5kg以内", chips.some((t) => t.trim() === "其他") && chips.some((t) => t.trim() === "5kg以内"), JSON.stringify(chips.slice(0, 8)));
  const textInput = page.locator("[data-widget='text'] input").first();
  // 10 批聚焦：首屏只聚焦步序最前的核心约束题（物品/重量），文本题在答完前两题后进入聚焦（下方步骤断言）
  step("R1 聚焦首题为核心约束(物品)", (await page.evaluate(() => document.querySelector("[data-testid='guided-progress']")?.textContent ?? "").catch(() => "")).includes("第 2/5 步"));
  step("R1 选择题末尾【✎ 其他】入口", chips.some((t) => t.includes("其他 / 自定义填写")));

  // 发布门禁：未齐时禁用且缺项清单可见（含时间与必填引导）
  let t = await bodyText();
  const confirmBtn = page.getByRole("button", { name: /确认协议草案并发布匹配/ }).first();
  step("R1 发布禁用+缺项清单", (await confirmBtn.isDisabled().catch(() => true)) && t.includes("什么物品") && t.includes("期望时间"));

  // 9 批分期默认关闭：单期摘要在场、无百分比输入框；拨开才展开编辑面板，拨回再收起
  await expandPpcAdvanced(page);
  const stagedSwitch = page.getByTestId("staged-toggle");
  step("分期开关默认关(单期摘要)", (await stagedSwitch.getAttribute("aria-checked").catch(() => "?")) === "false" && (await bodyText()).includes("整单完工一次验收放款"));
  step("关分期时无占比输入框", (await page.locator("[data-testid='stage-row'] input[type='number']").count().catch(() => 0)) === 0);
  await stagedSwitch.click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w19", { timeout: 5000 }).catch(() => {});
  step("拨开分期出现占比输入框", (await page.locator("[data-testid='stage-row'] input[type='number']").count().catch(() => 0)) > 0);
  await stagedSwitch.click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w20", { timeout: 5000 }).catch(() => {});
  step("拨回关闭恢复单期摘要", (await page.locator("[data-testid='single-stage-summary']").count().catch(() => 0)) > 0);

  // 10 批缺失芯片直达：点清单「期望时间」→ 右侧时间字段立刻打开编辑并聚焦（蓝框高亮 2 秒在样式层）
  await page.locator("[data-testid='missing-checklist'] button", { hasText: "期望时间" }).first().click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w21", { timeout: 5000 }).catch(() => {});
  const timeFocused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "").catch(() => "");
  step("点缺失期望时间芯片直达聚焦编辑", timeFocused.includes("修改期望时间"), timeFocused);
  // 关掉编辑（Esc 还原），后续手改步骤重新打开填写
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w22", { timeout: 5000 }).catch(() => {});

  // 2) 草案卡手改三件（此时先于芯片，防止被 AI 覆盖的证据链完整）
  await page.getByRole("button", { name: "修改期望时间" }).click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w23", { timeout: 5000 }).catch(() => {});
  await page.getByLabel("修改期望时间").fill("明天下午三点");
  await page.keyboard.press("Enter");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w24", { timeout: 5000 }).catch(() => {});
  await page.getByRole("button", { name: "修改服务地点" }).click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w25", { timeout: 5000 }).catch(() => {});
  await page.getByLabel("修改服务地点").fill("国贸A座");
  await page.keyboard.press("Enter");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w26", { timeout: 5000 }).catch(() => {});
  if ((await page.getByLabel("预算金额").count().catch(() => 0)) === 0) {
    await page.getByRole("button", { name: "修改预算" }).click();
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w27", { timeout: 5000 }).catch(() => {});
  }
  await page.getByLabel("预算金额").fill("55");
  await page.keyboard.press("Enter");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w28", { timeout: 5000 }).catch(() => {});
  await expandPpcAdvanced(page);
  t = await bodyText();
  step("手改 时间/地点/预算 生效", t.includes("明天下午三点") && t.includes("国贸A座") && t.includes("¥55"));
  step("AI 参考价区可见", (await page.locator("[data-testid='price-suggestion']").count().catch(() => 0)) > 0 && t.includes("AI 参考价"));

  // 10 批低预算守护：改到 ¥16 → 黄色预警 + 一键调价按钮；点调价后预算回到建议价
  await page.getByRole("button", { name: "修改预算" }).click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w29", { timeout: 5000 }).catch(() => {});
  await page.getByLabel("预算金额").fill("16");
  await page.keyboard.press("Enter");
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w30", { timeout: 5000 }).catch(() => {});
  t = await bodyText();
  const dbgPrice = await page.evaluate(() => document.querySelector("[data-testid='price-suggestion']")?.textContent ?? "(none)").catch(() => "?");
  console.log("LOWBUDGET_DEBUG price=" + JSON.stringify(String(dbgPrice).slice(0, 300)) + " has16=" + t.includes("¥16"));
  step("低预算黄色预警出现", t.includes("低于同类需求常见参考价"));
  await page.getByRole("button", { name: /一键调整为参考价/ }).click().catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w31", { timeout: 5000 }).catch(() => {});
  t = await bodyText();
  step("一键调价到建议价 ¥45", t.includes("¥45"));

  // 3) 连点两个芯片：乐观确认不丢失 + 追问不复读 + 手改不被覆盖
  await page.getByRole("button", { name: "其他", exact: true }).click();
  const c1 = await waitFor(async () => (await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "")).includes("其他"), "其他乐观确认");
  step("点「其他」乐观确认不丢失", c1);
  t = await bodyText();
  const adjacentDup = await page.evaluate(() => {
    const box = document.querySelector("[data-testid='chat-scroll']");
    if (!box) return false;
    const texts = [...box.querySelectorAll(":scope > div")].map((d) => (d.textContent || "").trim());
    for (let i = 1; i < texts.length; i++) if (texts[i] && texts[i] === texts[i - 1]) return true;
    return false;
  }).catch(() => true);
  step("R2 复读被压制（相邻 AI 气泡不重复）", !adjacentDup, `timeQ=${await bubbleCount(TIME_Q)}`);
  const timeDiag = await page.evaluate(() => {
    const inp = document.querySelector("input[aria-label='修改期望时间']");
    const btn = document.querySelector("button[aria-label='修改期望时间']");
    return `input=${inp ? JSON.stringify(inp.value) : "-"} btn=${btn ? JSON.stringify(btn.textContent.trim()) : "-"}`;
  }).catch(() => "?");
  step("R2 后手改仍在（时间/地点/预算）", t.includes("明天下午三点") && t.includes("国贸A座") && t.includes("¥45"), `time=${t.includes("明天下午三点")} area=${t.includes("国贸A座")} budget45=${t.includes("¥45")} ${timeDiag}`);

  await page.getByRole("button", { name: "5kg以内", exact: true }).click();
  const c2 = await waitFor(async () => (await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "")).includes("5kg以内"), "5kg乐观确认");
  step("点「5kg以内」乐观确认不丢失", c2);
  t = await bodyText();
  const barText = await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "");
  step("双芯片并存于已确认标签栏（其他仍在）", barText.includes("其他") && barText.includes("5kg以内"));

  // 10 批未答保留：此时聚焦轮到易碎+联系方式，点「当面交接」走真实服务端轮次后取件地址不得蒸发
  await page.getByRole("button", { name: "当面交接", exact: true }).first().click();
  const retained = await waitFor(async () => {
    const bar = await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "");
    const focus = await page.evaluate(() => document.querySelector("[data-testid='guided-fields']")?.textContent ?? "").catch(() => "");
    const busyNow = (await bodyText()).includes("AI 正在理解");
    return bar.includes("当面交接") && focus.includes("从哪里取件") && !busyNow;
  }, "未答保留", 180000);
  if (!retained) {
    const dbgBar = await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "");
    const dbgFocus = await page.evaluate(() => document.querySelector("[data-testid='guided-fields']")?.textContent ?? "").catch(() => "");
    console.log(`RETAIN_DEBUG bar=${JSON.stringify(dbgBar.slice(0, 160))} focus=${JSON.stringify(dbgFocus.slice(0, 200))} busy=${(await bodyText()).includes("AI 正在理解")}`);
  }
  step("未答引导保留不蒸发（交接方式确认后取件地址仍在聚焦）", retained);
  const areaQSeen = await waitFor(async () => (await bodyText()).includes(AREA_Q), "R3 追问轮换 AREA_Q", 30000);
  step("R3 追问轮换（AREA_Q 已出现）", areaQSeen);

  // 4) text 题真实聚焦打字回车（等忙碌结束、输入框启用后点击）
  await waitFor(async () => !(await textInput.isDisabled().catch(() => true)), "text 输入启用", 60000);
  await textInput.click();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("placeholder")?.includes("直接回答") ?? false).catch(() => false);
  step("text 输入框真聚焦", focused);
  await textInput.fill("公司前台");
  await page.keyboard.press("Enter");
  const c3 = await waitFor(async () => (await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "")).includes("公司前台"), "text 题确认");
  step("text 题回车写入草案", c3);

  // 5) toggle 点选
  await page.getByRole("button", { name: "易碎轻拿轻放", exact: true }).click();
  const c4 = await waitFor(async () => (await page.evaluate(() => document.querySelector("[data-testid='confirmed-bar']")?.textContent ?? "").catch(() => "")).includes("易碎轻拿轻放"), "toggle 确认");
  step("toggle 确认", c4);
  t = await bodyText();
  step("全程手改未被覆盖", t.includes("明天下午三点") && t.includes("国贸A座") && t.includes("¥45"), `time=${t.includes("明天下午三点")} area=${t.includes("国贸A座")} budget45=${t.includes("¥45")}`);

  // 6) 切视角 + 刷新暂存保留
  await page.getByRole("tab", { name: "服务方", exact: true }).first().click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w32", { timeout: 5000 }).catch(() => {});
  await page.getByRole("tab", { name: "下单人", exact: true }).first().click();
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w33", { timeout: 5000 }).catch(() => {});
  t = await bodyText();
  step("切视角草稿保留", t.includes("明天下午三点") && t.includes("其他"));
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w34", { timeout: 5000 }).catch(() => {});
  await waitFor(async () => (await bodyText()).includes("明天下午三点"), "reload-restore", 30000);
  t = await bodyText();
  step("刷新后草稿保留（sessionStorage）", t.includes("明天下午三点") && t.includes("5kg以内"));

  // ── 模块8 Live 桥确定性验证（非生产测试桥触发同一 onPatch/冻结回调）──
  const m8ErrMark = bag.length;
  try {
    const bridgeOk = await waitFor(async () => page.evaluate(() => !!window.__otoCabinLive).catch(() => false), "live-bridge", 30000);
    step("模块8 测试桥就绪（dev）", bridgeOk);
    if (bridgeOk) {
      // 手改锁：预算已手改 ¥45，Live patch 999 不得覆盖且给出建议条
      await page.evaluate(() => window.__otoCabinLive.patch({ budgetYuan: 999 })).catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w35", { timeout: 5000 }).catch(() => {});
      t = await bodyText();
      const suggVisible = await page.getByTestId("patch-suggestion").isVisible().catch(() => false);
      step("模块8 Live patch 不覆盖手改预算并给保留提示", t.includes("¥45") && suggVisible, `sugg=${suggVisible}`);
      await page.getByTestId("patch-suggestion-apply").click().catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w36", { timeout: 5000 }).catch(() => {});
      t = await bodyText();
      step("模块8 点采纳后预算变为 AI 建议值", t.includes("¥999"), t.slice(t.indexOf("预算"), t.indexOf("预算") + 40));

      // 新字段：线上/模式/商圈/精确地址/360 分钟时长 → 参考价联动
      await expandPpcAdvanced(page);
      const priceBefore = await page.evaluate(() => document.querySelector("[data-testid='price-suggestion']")?.textContent ?? "").catch(() => "");
      await page.evaluate(() =>
        window.__otoCabinLive.patch({
          onlineOnly: true,
          quoteMode: "B",
          publicArea: "望京商圈",
          exactAddress: "望京SOHO T2 1508",
          durationMinutes: 360,
        }),
      ).catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w37", { timeout: 5000 }).catch(() => {});
      const exactVal = await page.getByTestId("exact-address-input").inputValue().catch(() => "");
      const onlineChecked = await page.getByTestId("online-only-toggle").getAttribute("aria-checked").catch(() => "");
      const priceAfter = await page.evaluate(() => document.querySelector("[data-testid='price-suggestion']")?.textContent ?? "").catch(() => "");
      step(
        "模块8 Live 新字段落位（线上开关/时长参考价联动；精确地址落库在发布后核）",
        onlineChecked === "true" && priceBefore !== priceAfter,
        `exactHiddenWhenOnline=${exactVal} online=${onlineChecked} priceChanged=${priceBefore !== priceAfter}`,
      );

      // 合规入口：违法口述被剔除不进草案
      await page.evaluate(() => window.__otoCabinLive.patch({ specialNotes: "出售毒品" })).catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w38", { timeout: 5000 }).catch(() => {});
      t = await bodyText();
      step("模块8 Live 合规硬拦：违法口述不进草案", !t.includes("出售毒品"));

      // 定格留存：冻结帧进舱 photos 并提示随单展示
      const imgsBefore = await page.evaluate(() => [...document.querySelectorAll("img")].filter((i) => (i.getAttribute("src") || "").startsWith("data:image/")).length).catch(() => 0);
      await page.evaluate((u) => window.__otoCabinLive.freeze(u), "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=").catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w39", { timeout: 5000 }).catch(() => {});
      const imgsAfter = await page.evaluate(() => [...document.querySelectorAll("img")].filter((i) => (i.getAttribute("src") || "").startsWith("data:image/")).length).catch(() => 0);
      t = await bodyText();
      step("模块8 定格留存现场照进舱并提示随单展示", imgsAfter > imgsBefore && (t.includes("保存 1 张现场照") || t.includes("定格成功")), `imgs=${imgsBefore}->${imgsAfter}`);
    }
  } catch (e) {
    step("模块8 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  bag.length = m8ErrMark;

  // 7) DOM 守卫（首页登录态）
  const v1 = await scanPage(page, "cabin-home");
  step("DOM 守卫 首页零违规", v1.length === 0, v1.join(" | ").slice(0, 400));

  // 8) 发布按钮此刻应可用并真实发单
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w40", { timeout: 5000 }).catch(() => {});
  const missingDbg = await page.evaluate(() => document.querySelector("[data-testid='missing-checklist']")?.textContent ?? "(no checklist)").catch(() => "?");
  console.log("MISSING_CHECKLIST=" + String(missingDbg).slice(0, 300));
  const enabled = !(await page.getByRole("button", { name: /确认协议草案并发布匹配/ }).first().isDisabled().catch(() => true));
  if (!enabled) {
    const dbgPub = await page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes("确认协议草案并发布匹配"));
      const warn = document.querySelector("[data-testid='compliance-warning']")?.textContent ?? "";
      const price = document.querySelector("[data-testid='price-suggestion']")?.textContent ?? "";
      return `btnDisabled=${btn ? btn.disabled : "?"} warn=${JSON.stringify(warn.slice(0, 120))} price=${JSON.stringify(price.slice(0, 160))}`;
    }).catch(() => "?");
    console.log("PUBLISH_DEBUG " + dbgPub);
  }
  step("补齐后发布按钮启用", enabled);
  // 双击发布防重：同 tick 连点两次，只应落库一条
  // 模块8：发布前重新定格留存（上方 reload 后 photos 已重置，此刻留存随单进 photoThumbs）
  await page.evaluate((u) => window.__otoCabinLive?.freeze(u), "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=").catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w41", { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((x) => (x.textContent || "").includes("确认协议草案并发布匹配"));
    if (b) { b.click(); b.click(); }
  }).catch(() => {});
  const pub = await waitFor(async () => (await bodyText()).includes("已成功发布"), "已成功发布", 30000);
  step("真实发布落库成功", pub);
  if (svc) {
    await sleep(1500);
    const { data: dupCheck } = await svc.from("demands").select("id").eq("title", "同城跑腿").gte("created_at", startedAt);
    step("双击只落一单", (dupCheck ?? []).length === 1, `count=${(dupCheck ?? []).length}`);
  }
  if (svc) {
    const { data } = await svc.from("demands").select("id").eq("title", "同城跑腿").gte("created_at", startedAt).order("created_at", { ascending: false }).limit(1);
    publishedDemandId = data?.[0]?.id ?? null;
    step("DB 可查本次单", !!publishedDemandId, String(publishedDemandId));
    // 模块8 发布直达与落库字段：成功卡按钮定位高亮新卡 + bizParams 含线上/模式/留存缩略图
    try {
      const { data: demRow } = await svc.from("demands").select("protocol_id").eq("id", publishedDemandId).maybeSingle();
      const { data: protoRow } = demRow?.protocol_id
        ? await svc.from("protocols").select("category_fields").eq("id", demRow.protocol_id).maybeSingle()
        : { data: null };
      const bp = (protoRow?.category_fields ?? {}).bizParams;
      step(
        "模块8 发布落库含 onlineOnly/quoteMode/photoThumbs（纯线上按设计不落精确门牌）",
        bp?.onlineOnly === true && (bp?.quoteMode === "B" || bp?.quoteMode === "A2") && bp?.exactAddress === undefined && Array.isArray(bp?.photoThumbs) && bp.photoThumbs.length > 0,
        JSON.stringify({ onlineOnly: bp?.onlineOnly, quoteMode: bp?.quoteMode, exact: bp?.exactAddress ?? null, thumbs: Array.isArray(bp?.photoThumbs) ? bp.photoThumbs.length : -1 }),
      );
    } catch (e) {
      step("模块8 发布落库字段核查异常", false, String(e).slice(0, 160));
    }
    await page.getByTestId("published-view-btn").waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
    await page.getByTestId("published-view-btn").click().catch(() => {});
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w42", { timeout: 5000 }).catch(() => {});
    const cardInView = await waitFor(async () => page.evaluate((id) => {
        const el = document.querySelector(`[data-demand-card="${id}"]`);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top < window.innerHeight && r.bottom > 0;
      }, publishedDemandId).catch(() => false), "published-card-in-view", 30000);
    step("模块8 发布成功一键直达定位并高亮新需求卡", cardInView);
  }
  }

  if (runSection("appeal")) {
  // ── 模块10 合规申诉入口（硬拦后一键提交复核）──
  const m10ErrMark = bag.length;
  try {
    // 22A：上一段发布成功直达已离开首页（/workspace/orders），本段先回首页再操作输入舱
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    let appealOk = false;
    for (let attempt = 0; attempt < 2 && !appealOk; attempt++) {
      // 全量序下先回干净欢迎态（上一段发布成功卡会盖住输入舱导致 fill/click 反复等待触发看门狗）
      await page.getByRole("button", { name: /新建需求/ }).first().click().catch(() => {});
      const appealInput = page.getByTestId("chat-input").first();
      await appealInput.waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      await appealInput.scrollIntoViewIfNeeded().catch(() => {});
      // fill 直达受控输入（不依赖点击命中点，避开吸顶层遮挡焦点丢失）
      await appealInput.fill("提供上门性服务").catch(() => {});
      // 22A：等发送钮 enabled（水合+受控态就绪）后点发送钮，防抢跑空发（独立切片冷启动尤甚）
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("button")].find((x) => x.getAttribute("aria-label") === "发送"); return !!b && !b.disabled; }, null, { timeout: 30000 }).catch(() => {});
      await page.getByRole("button", { name: "发送" }).first().click().catch(() => appealInput.press("Enter").catch(() => page.keyboard.press("Enter")));
      try {
        await page.getByTestId("compliance-appeal-btn").waitFor({ state: "visible", timeout: 15000 });
        await page.getByTestId("compliance-appeal-btn").click();
        appealOk = await waitFor(async () => (await bodyText()).includes("申诉已提交"), "申诉提交", 20000);
      } catch {}
    }
    if (!appealOk) {
      const diag = await page.evaluate(() => ({
        inputVal: document.querySelector("[data-testid='chat-input']")?.value ?? null,
        active: document.activeElement?.tagName ?? null,
        appeal: !!document.querySelector("[data-testid='compliance-appeal-btn']"),
        snippet: (document.body.innerText || "").slice(0, 300),
      })).catch(() => null);
      console.log("APPEAL_DIAG=" + JSON.stringify(diag).slice(0, 600));
    }
    step("模块10 合规拦截后可一键提交申诉复核", appealOk);
  } catch (e) {
    step("模块10 申诉段执行异常", false, String(e?.stack ?? e).slice(0, 200));
  }
  bag.length = m10ErrMark;
  }

  if (runSection("tiers")) {
  // ── 模块9 情绪价值三档 + 夜间因子（按摩单草案）──
  const m9ErrMark = bag.length;
  try {
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    await page.getByRole("button", { name: /新建需求/ }).first().click().catch(() => {});
    // 根治第3刀：会话恢复会带回上一段场景（可能纯线上），先切回居家场景再点居家胶囊
    await page.getByText("居家生活服务").first().click({ timeout: 5000 }).catch(() => {});
  // 第4B刀：按摩胶囊已下线，三档体验价段改打字输入同一句触发按摩草案（mock 分流按句面）
  await page.getByLabel("需求输入").fill("上门按摩做全身推拿90分钟，女性技师优先，预算150元").catch(() => {});
  await page.keyboard.press("Enter").catch(() => {});
    let tiersOk = false;
    let tierAmount = "";
    try {
      await page.getByTestId("ppc-advanced-toggle").waitFor({ state: "visible", timeout: 25000 }).catch(() => {});
      await expandPpcAdvanced(page);
      await page.getByTestId("experiential-tiers").waitFor({ state: "visible", timeout: 25000 });
      // 估价可能在解读回包后刷新一轮：等档位金额读数稳定再捕获，避免点选竞态
      let prevTier = "";
      for (let i = 0; i < 12; i++) {
        const curTier = (await page.getByTestId("tier-资深口碑档").textContent().catch(() => "")) ?? "";
        if (curTier && curTier === prevTier) break;
        prevTier = curTier;
        await page.waitForTimeout(400).catch(() => {});
      }
      tiersOk = !!prevTier;
      tierAmount = prevTier;
    } catch {}
    step("模块9 按摩单见三档体验参考价", tiersOk && tierAmount.includes("资深口碑档"), tierAmount.replace(/\s+/g, " ").slice(0, 60));
    if (tiersOk) {
      await page.getByTestId("tier-资深口碑档").click().catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w43", { timeout: 5000 }).catch(() => {});
      if ((await page.getByLabel("预算金额").count().catch(() => 0)) === 0) {
        await page.getByRole("button", { name: "修改预算" }).click().catch(() => {});
        await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w44", { timeout: 5000 }).catch(() => {});
      }
      const budgetVal = await page.getByLabel("预算金额").inputValue().catch(() => "");
      const amtMatch = tierAmount.match(/¥(\d+)/);
      step("模块9 点选资深口碑档预算即采用档位金额", !!amtMatch && budgetVal === amtMatch[1], `budget=${budgetVal} tier=${tierAmount}`);
    }
    // 夜间因子（服务端确定性估价对照）
    const nightCmp = await page
      .evaluate(async () => {
        const one = async (isNight) => {
          const r = await fetch("/api/pricing/estimate", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ category: "上门按摩", guidedValues: { duration: "60分钟" }, isNight }),
          });
          const j = await r.json().catch(() => null);
          return j?.suggestion?.recommendedYuan ?? null;
        };
        return { day: await one(false), night: await one(true) };
      })
      .catch(() => null);
    step("模块9 夜间因子涨价对照", !!nightCmp && nightCmp.night > nightCmp.day, JSON.stringify(nightCmp));
  } catch (e) {
    step("模块9 段执行异常", false, String(e?.stack ?? e).slice(0, 240));
  }
  bag.length = m9ErrMark;
  }

  // 375px 首页
  if (page) await page.setViewportSize({ width: 375, height: 812 });
  if (runSection("toggles")) {
  // ── 模块12 舱内进阶开关可见性（预授权/周期/定向横幅不存在于普通单）──
  m12cErrMark = bag.length;
  try {
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w45", { timeout: 5000 }).catch(() => {});
    // 22A：欢迎态先点灵感胶囊开聊展开草案卡，再打开高级约定抽屉
    await page.getByRole("button", { name: /新建需求/ }).first().click().catch(() => {});
    await page.getByText("居家生活服务").first().click({ timeout: 5000 }).catch(() => {});
  await page.getByRole("button", { name: /精致家政保洁/ }).first().click().catch(() => {});
    await page.getByTestId("advanced-drawer-toggle").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await page.getByTestId("advanced-drawer-toggle").click().catch(() => {});
    const preToggle = page.getByTestId("preauth-toggle");
    await preToggle.scrollIntoViewIfNeeded().catch(() => {});
    const preVisible = await preToggle.isVisible().catch(() => false);
    await preToggle.check().catch(() => {});
    const recToggle = page.getByTestId("recurring-toggle");
    await recToggle.check().catch(() => {});
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w46", { timeout: 5000 }).catch(() => {});
    const freqVisible = await page.getByTestId("recurring-freq").isVisible().catch(() => false);
    const cyclesVisible = await page.getByTestId("recurring-cycles").isVisible().catch(() => false);
    step("模块12 舱草案卡预授权与周期开关可见可开", preVisible && freqVisible && cyclesVisible, `pre=${preVisible} freq=${freqVisible} cycles=${cyclesVisible}`);
  } catch (e) {
    step("模块12 舱开关段执行异常", false, String(e?.stack ?? e).slice(0, 200));
  }
  }
  if (runSection("habit")) {
  // ── 模块13 舱内习惯记忆：本地画像预填时段（老用户回首页被温柔记起）──
  try {
    // 本考卷前段手改已把云端习惯学成别的值：双写云端+本地为目标值再重载（确定性 setup）
    await page.evaluate(async () => {
      try {
        await fetch("/api/profile", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ habitMemory: { timePref: "周日下午2点" } }) });
      } catch {}
      try { localStorage.setItem("deal-profile-v1", JSON.stringify({ timePref: "周日下午2点", updatedAt: Date.now() })); } catch {}
      try { sessionStorage.removeItem("oto:cabin:v1"); } catch {}
    }).catch(() => {});
    await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w47", { timeout: 5000 }).catch(() => {});
    const habitBodyOk = (await bodyText()).includes("周日下午2点");
    // 冷启动时预览卡尚未渲染时间行：以草案快照 draft.time 为准（习惯预填的确定性落点）
    const habitDraftOk = await page.evaluate(() => {
      try {
        const snap = JSON.parse(sessionStorage.getItem("oto:cabin:v1") || "{}");
        return snap?.draft?.time === "周日下午2点";
      } catch { return false; }
    }).catch(() => false);
    const habitDiag = await page.evaluate(() => ({
      saved: (() => { try { return localStorage.getItem("deal-profile-v1"); } catch { return null; } })(),
      snapTime: (() => { try { return JSON.parse(sessionStorage.getItem("oto:cabin:v1") || "{}")?.draft?.time ?? null; } catch { return null; } })(),
    })).catch(() => null);
    if (!habitBodyOk && !habitDraftOk) console.log("HABIT_DIAG=" + JSON.stringify(habitDiag).slice(0, 500));
    step("模块13 老用户习惯记忆默认生效（本地画像预填时段）", habitBodyOk || habitDraftOk, `body=${habitBodyOk} draft=${habitDraftOk}`);
    await page.evaluate(() => { try { localStorage.removeItem("deal-profile-v1"); } catch {} }).catch(() => {});
  } catch (e) {
    step("模块13 舱习惯记忆段执行异常", false, String(e?.stack ?? e).slice(0, 200));
  }
  }
  if (runSection("onboarding")) {
  // ── 模块14 舱迎宾清单按完成度呈现 + 帮助入口 ──
  try {
    await page.goto(BASE + "/?view=demander", { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w48", { timeout: 5000 }).catch(() => {});
    const doneVisible = await page.getByTestId("onboarding-done-bar").isVisible().catch(() => false);
    let checklistVisible = await page.getByTestId("onboarding-checklist").isVisible().catch(() => false);
    if (!doneVisible && !checklistVisible) {
      // 22A：清单默认收拢为胶囊，先展开再断言
      await page.getByTestId("onboarding-toggle").click().catch(() => {});
      checklistVisible = await page.getByTestId("onboarding-checklist").isVisible().catch(() => false);
    }
    // 22A：帮助入口收进头像菜单
    await page.getByTestId("workspace-avatar-btn").click().catch(() => {});
    const navHelpVisible = await page.getByTestId("nav-help").isVisible().catch(() => false);
    const footerHelpVisible = await page.getByTestId("footer-help").isVisible().catch(() => false);
    step(
      "模块14 迎宾清单按完成度收拢或展开且帮助入口可达（含页脚）",
      (doneVisible || checklistVisible) && navHelpVisible && footerHelpVisible,
      `done=${doneVisible} checklist=${checklistVisible} help=${navHelpVisible} footer=${footerHelpVisible}`,
    );
  } catch (e) {
    step("模块14 舱迎宾段执行异常", false, String(e?.stack ?? e).slice(0, 200));
  }
  if (m12cErrMark >= 0) bag.length = m12cErrMark;
  }

  if (runSection("scan375")) {
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w49", { timeout: 5000 }).catch(() => {});
  const v375 = await scanPage375(page, "cabin-home-375");
  step("375px 首页无溢出", v375.length === 0, v375.join("|"));
  await page.setViewportSize({ width: 1280, height: 900 });
  }

  if (runSection("llm")) {
  // 可选真实大模型冒烟（非阻断）
  if (process.env.E2E_REAL_LLM === "1") {
    try {
      await page.unroute("**/api/publish/interpret");
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForFunction((sid) => { let txt = ""; try { txt = document.body?.innerText || ""; } catch { txt = ""; } const k = "__otoStable_" + sid; const prev = window[k]; const now = Date.now(); if (!prev || prev.t !== txt) { window[k] = { t: txt, since: now }; return false; } return now - prev.since >= 350; }, "w50", { timeout: 5000 }).catch(() => {});
      await page.getByRole("button", { name: /新建需求/ }).first().click().catch(() => {});
  await page.getByText("陪同看病就医").first().click().catch(() => {});
      await waitFor(async () => (await bodyText()).includes("陪") , "real llm", 60000);
      console.log("REAL_LLM_SMOKE=done(non-blocking)");
    } catch (e) {
      console.log("REAL_LLM_SMOKE warn: " + String(e).slice(0, 160));
    }
  }
  }
} catch (e) {
  fail++;
  console.log("FATAL " + String(e?.stack ?? e).slice(0, 600));
} finally {
  const errs = errorViolations(bag, "cabin");
  for (const v of errs) { fail++; console.log("FAIL " + v); }
  if (fail > 0) await artifacts?.captureFailure("final-fail", [page].filter(Boolean)).catch(() => {});
  artifacts?.flush(fail > 0 ? "fail" : "pass");
  await lifecycle.dispose("finally").catch(() => {});
}
console.log(`E2E_USER_CABIN pass=${pass} fail=${fail}`);
process.exit(fail > 0 ? 1 : 0);
