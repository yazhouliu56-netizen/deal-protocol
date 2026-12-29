/**
 * E2E 登录助手（Phase 2.2/2.3）：Playwright storageState 登录缓存 + 生产可用邮箱登录。
 * - 缓存落 `.runtime/e2e-auth/<hash>.json`（已被 .gitignore 的 /.runtime/ 覆盖），只存 storageState，
 *   绝不打印/落盘明文密码与 token；文件含 version/baseUrl/email/expiresAt 校验字段。
 * - 命中缓存先验 token 过期时间，再开页以 /api/profile 复核身份；失效自动走
 *   `/?auth=open` 邮箱表单重登并回写缓存。`--fresh-setup` 或 E2E_FRESH_SETUP=1 强制重登。
 * - 生产环境快捷登录按钮不存在（NODE_ENV 门禁），故一律走邮箱登录表单；dev 同样可用。
 * - 每个 context 注入 `window.__otoE2E__ = true`，供舱桥等测试桥在生产构建中识别测试上下文。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const AUTH_CACHE_VERSION = 1;

const ACCOUNTS = {
  A: { email: "demander.local@oto.test", password: "LocalTest123!" },
  B: { email: "provider.local@oto.test", password: "LocalTest456!" },
  C: { email: "admin.local@oto.test", password: "LocalAdmin123!" },
};

export function resolveAccount(which) {
  if (!which) return null;
  if (which === "管理员") return { key: "C", ...ACCOUNTS.C };
  if (ACCOUNTS[which]) return { key: which, ...ACCOUNTS[which] };
  const byEmail = Object.entries(ACCOUNTS).find(([, v]) => v.email === String(which).toLowerCase());
  if (byEmail) return { key: byEmail[0], ...byEmail[1] };
  return { key: String(which), email: String(which).toLowerCase(), password: "" };
}

export function isFreshSetup() {
  return process.argv.includes("--fresh-setup") || process.env.E2E_FRESH_SETUP === "1";
}

function normBase(baseUrl) {
  return String(baseUrl).replace(/\/+$/, "");
}

export function authCachePath(baseUrl, email) {
  const h = createHash("sha256").update(`${normBase(baseUrl)}|${email}|v${AUTH_CACHE_VERSION}`).digest("hex").slice(0, 24);
  return path.join(process.cwd(), ".runtime", "e2e-auth", `${h}.json`);
}

/** 从 supabase cookie 里解出 access token 的 expires_at（秒），解不出返回 null。 */
function tokenExpiryMs(cookies) {
  for (const c of cookies ?? []) {
    if (!/-auth-token$/.test(c.name ?? "")) continue;
    let raw = String(c.value ?? "");
    try {
      if (raw.startsWith("base64-")) raw = Buffer.from(raw.slice(7), "base64url").toString("utf8");
      const j = JSON.parse(raw);
      const hit = (o) => {
        if (!o || typeof o !== "object") return null;
        if (typeof o.expires_at === "number") return o.expires_at;
        for (const v of Object.values(o)) { const r = hit(v); if (r) return r; }
        return null;
      };
      const exp = hit(j);
      if (exp) return exp * 1000;
    } catch { /* 非 JSON 形态则跳过 */ }
  }
  return null;
}

function readCache(baseUrl, account) {
  const p = authCachePath(baseUrl, account.email);
  if (!existsSync(p)) return null;
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    if (j.version !== AUTH_CACHE_VERSION) return null;
    if (normBase(j.baseUrl) !== normBase(baseUrl)) return null;
    if (String(j.email ?? "").toLowerCase() !== account.email) return null;
    if (!j.storageState?.cookies?.length) return null;
    if (Number(j.expiresAt ?? 0) <= Date.now()) return null;
    const exp = tokenExpiryMs(j.storageState.cookies);
    if (exp && exp - 30_000 <= Date.now()) return null;
    return j;
  } catch {
    return null;
  }
}

function writeCache(baseUrl, account, storageState) {
  const exp = tokenExpiryMs(storageState?.cookies);
  const expiresAt = exp ? exp - 30_000 : Date.now() + 30 * 60_000;
  const payload = {
    version: AUTH_CACHE_VERSION,
    baseUrl: normBase(baseUrl),
    email: account.email,
    savedAt: new Date().toISOString(),
    expiresAt,
    storageState,
  };
  mkdirSync(path.dirname(authCachePath(baseUrl, account.email)), { recursive: true });
  writeFileSync(authCachePath(baseUrl, account.email), JSON.stringify(payload), "utf8");
  return expiresAt;
}

export async function initE2eContext(ctx) {
  await ctx.addInitScript(() => { window.__otoE2E__ = true; window.__otoE2E_FEATURES__ = true; }).catch(() => {});
  return ctx;
}

async function fetchProfile(page) {
  return page.evaluate(async () => {
    try {
      const r = await fetch("/api/profile", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      return j?.user ?? null;
    } catch { return null; }
  }).catch(() => null);
}

function profileMatches(prof, account) {
  if (!prof?.id) return false;
  const em = String(prof.email ?? "").toLowerCase();
  return !em || em === account.email;
}

/** 登录窗口内的 401 资源错误是未登录预期响应（轮询 /api/profile），从 bag 剔除不计门禁；其他错误原样保留。 */
function trimLogin401s(bag, start) {
  if (!Array.isArray(bag)) return;
  for (let i = bag.length - 1; i >= start; i--) {
    if (/Failed to load resource:.*401/.test(bag[i])) bag.splice(i, 1);
  }
}

export async function verifyProfile(page, account, timeoutMs = 30000, pollMs = 600) {
  const t0 = Date.now();
  let prof = null;
  while (Date.now() - t0 < timeoutMs) {
    prof = await fetchProfile(page);
    if (profileMatches(prof, account)) return prof;
    prof = null;
    await page.waitForTimeout(pollMs).catch(() => {});
  }
  return null;
}

/**
 * 在当前页（登录抽屉应已打开或可唤起）走邮箱登录表单并等 /api/profile 落地。
 * 不主动导航（游客恢复场景不想丢 sessionStorage 草案）；新 context 场景调用前应先 goto /?auth=open。
 */
export async function loginViaEmailForm(page, account) {
  const emailInput = page.getByTestId("email-input").first();
  if (!(await emailInput.isVisible().catch(() => false))) {
    await page.getByTestId("auth-tab-login").first().click().catch(() => {});
  }
  await emailInput.waitFor({ state: "visible", timeout: 60000 });
  await emailInput.fill(account.email).catch(() => {});
  await page.getByTestId("password-input").first().fill(account.password).catch(() => {});
  await page.locator('[data-action="email-login"]').first().click().catch(async () => {
    await page.keyboard.press("Enter").catch(() => {});
  });
  const prof = await verifyProfile(page, account, 45000);
  if (!prof) throw new Error(`邮箱登录未落地: ${account.key}`);
  return prof;
}

/**
 * 创建已登录 context：缓存命中且复核通过直接复用；否则邮箱表单重登并刷新缓存。
 * opts: { bag, attach(page,bag), freshSetup }
 */
export async function createAuthedContext(browser, baseUrl, which, opts = {}) {
  const account = resolveAccount(which);
  const fresh = opts.freshSetup ?? isFreshSetup();
  const bagStart = Array.isArray(opts.bag) ? opts.bag.length : 0;
  const attach = (page) => { if (opts.attach) opts.attach(page, opts.bag); };

  if (!fresh) {
    const cache = readCache(baseUrl, account);
    if (cache) {
      const ctx = await browser.newContext({ storageState: cache.storageState });
      await initE2eContext(ctx);
      const page = await ctx.newPage();
      attach(page);
      await page.goto(normBase(baseUrl) + "/", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
      const prof = await verifyProfile(page, account, 15000);
      if (prof) {
        trimLogin401s(opts.bag, bagStart);
        console.log(`[auth-cache] hit account=${account.key} email=${account.email}`);
        return { ctx, page, prof, fromCache: true };
      }
      console.log(`[auth-cache] invalid, re-login account=${account.key}`);
      await ctx.close().catch(() => {});
    }
  } else {
    console.log(`[auth-cache] fresh-setup account=${account.key}`);
  }

  const ctx = await browser.newContext();
  await initE2eContext(ctx);
  const page = await ctx.newPage();
  attach(page);
  await page.goto(normBase(baseUrl) + "/?auth=open", { waitUntil: "domcontentloaded", timeout: 90000 });
  const prof = await loginViaEmailForm(page, account);
  trimLogin401s(opts.bag, bagStart);
  const state = await ctx.storageState().catch(() => null);
  if (state) writeCache(baseUrl, account, state);
  console.log(`[auth-cache] saved account=${account.key} email=${account.email}`);
  return { ctx, page, prof, fromCache: false };
}

/** 游客 context：同样注入 __otoE2E__，不带登录态。 */
export async function createGuestContext(browser, opts = {}) {
  const ctx = await browser.newContext();
  await initE2eContext(ctx);
  const page = await ctx.newPage();
  if (opts.attach) opts.attach(page, opts.bag);
  return { ctx, page };
}
