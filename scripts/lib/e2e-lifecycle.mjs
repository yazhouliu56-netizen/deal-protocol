/**
 * E2E 生命周期（Phase 2.2/2.3）：单实例服务管理 + 陈旧测试进程回收 + watchdog/信号收尾。
 * - 服务：探活命中默认复用（不接管外部/开发服）；E2E_MANAGE_SERVER=1 或未探活时，
 *   只按 pidfile + 命令行身份回收本仓自有 prod，再以 standalone（缺构建时 next start 兜底，
 *   E2E_FRESH_BUILD=1 先构建）单实例拉起并写 pidfile，全程不按端口滥杀。
 * - Chrome：只认稳定版 exe 路径 + `--oto-e2e-test=1` 标记 + playwright 临时 profile
 *   三重匹配的本套件进程，绝不裸杀 chrome.exe，绝不碰 Chrome Beta/用户浏览器。
 * - watchdog：总超时 / 模块超时 / 步骤停滞三线触发 → 先留痕（onTimeout 回调截图）→
 *   逆序跑注册清理（DB/浏览器/服务）→ 探活复核 → exit 124。SIGINT/SIGTERM 同类收尾。
 */
import { execSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STABLE_CHROME_EXE = "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";
export const E2E_CHROME_MARKER = "--oto-e2e-test=1";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function getRepoRoot() {
  return repoRoot;
}

function norm(p) {
  return String(p ?? "").replace(/\\/g, "/").toLowerCase();
}

export async function probeServer(baseUrl, timeoutMs = 4000) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch(baseUrl, { signal: ctl.signal });
    clearTimeout(t);
    return r.status < 500;
  } catch {
    return false;
  }
}

function portOf(baseUrl) {
  try { return new URL(baseUrl).port || "3000"; } catch { return "3000"; }
}

function cmdlineOf(pid) {
  try {
    if (process.platform === "win32") {
      const out = execSync(
        `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"ProcessId=${pid}\\").CommandLine"`,
        { encoding: "utf8", timeout: 15000 },
      );
      return out || "";
    }
    return execSync(`ps -p ${pid} -o args=`, { encoding: "utf8", timeout: 15000 }) || "";
  } catch {
    return "";
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function killTree(pid) {
  if (process.platform === "win32") {
    execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
  } else {
    try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  }
}

/** 只回收 pidfile 追踪且身份复核通过的本仓 prod（与 stop-stale-prod.mjs 同口径）。 */
export function reclaimOwnProdServer() {
  const pidFile = path.join(repoRoot, ".runtime", "prod-pid.txt");
  try {
    if (!existsSync(pidFile)) return false;
    const pid = parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
      rmSync(pidFile, { force: true });
      return false;
    }
    if (!alive(pid)) {
      rmSync(pidFile, { force: true });
      return false;
    }
    const cmd = cmdlineOf(pid);
    const tagged = norm(cmd).includes(norm(repoRoot)) && (cmd.includes("standalone") || cmd.includes("start-server") || cmd.includes("next"));
    if (!tagged) {
      console.log(`[lifecycle] pid ${pid} identity mismatch, keep pidfile`);
      return false;
    }
    killTree(pid);
    rmSync(pidFile, { force: true });
    console.log(`[lifecycle] reclaimed own prod server pid=${pid}`);
    return true;
  } catch (e) {
    console.log(`[lifecycle] reclaimOwnProd skipped: ${String(e?.message ?? e).slice(0, 120)}`);
    return false;
  }
}

/** 只杀带本套件标记 + playwright 临时 profile 的稳定版 Chrome 子进程。 */
export function reclaimStaleTestChrome() {
  if (process.platform !== "win32") return 0;
  try {
    const out = execSync(
      "powershell -NoProfile -Command \"Get-CimInstance Win32_Process -Filter \\\"Name='chrome.exe'\\\" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress\"",
      { encoding: "utf8", timeout: 30000 },
    );
    const parsed = JSON.parse(out || "[]");
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    let killed = 0;
    for (const r of rows) {
      const exe = norm(r?.ExecutablePath);
      const cmd = String(r?.CommandLine ?? "");
      if (exe !== norm(STABLE_CHROME_EXE)) continue;
      if (!cmd.includes(E2E_CHROME_MARKER)) continue;
      if (!cmd.includes("playwright_chromiumdev_profile-") && !cmd.includes("--oto-e2e-profile")) continue;
      const pid = Number(r?.ProcessId);
      if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) continue;
      try { killTree(pid); killed += 1; } catch { /* 单个失败跳过 */ }
    }
    if (killed) console.log(`[lifecycle] reclaimed stale marked test chrome=${killed}`);
    return killed;
  } catch (e) {
    console.log(`[lifecycle] chrome reclaim skipped: ${String(e?.message ?? e).slice(0, 120)}`);
    return 0;
  }
}

function fillEnvFromLocal(env) {
  const p = path.join(repoRoot, ".env.local");
  if (!existsSync(p)) return 0;
  let filled = 0;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || k in env) continue;
    env[k] = t.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    filled += 1;
  }
  return filled;
}

async function waitReady(baseUrl, seconds = 30) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await probeServer(baseUrl, 2000)) return true;
    await sleep(500);
  }
  return false;
}

/**
 * 单实例服务保障。opts: { baseUrl, freshBuild }
 * 返回 { managed, stop }：managed=true 时 stop 只杀自有 pidfile 进程。
 */
export async function ensureServer({ baseUrl, freshBuild = false }) {
  const port = portOf(baseUrl);
  const manage = process.env.E2E_MANAGE_SERVER === "1";
  // 本机回环必须绕过代理（CI 浏览器/探活血训同源）
  const prevProxy = process.env.NO_PROXY ?? process.env.no_proxy ?? "";
  if (!/(^|,)(localhost|127\.0\.0\.1)(,|$)/.test(prevProxy)) {
    process.env.NO_PROXY = prevProxy ? `${prevProxy},localhost,127.0.0.1` : "localhost,127.0.0.1";
  }

  if (freshBuild || process.env.E2E_FRESH_BUILD === "1") {
    console.log("[lifecycle] E2E_FRESH_BUILD=1 → npm run build");
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const r = spawnSync(npm, ["run", "build"], { cwd: repoRoot, stdio: "inherit" });
    if (r.status !== 0) throw new Error("fresh build failed");
  }

  let up = await probeServer(baseUrl);
  if (up && !manage) {
    console.log(`[lifecycle] reuse healthy server at ${baseUrl}`);
    return { managed: false, stop: async () => {} };
  }
  if (up && manage) {
    reclaimOwnProdServer();
    await sleep(1000);
    up = await probeServer(baseUrl);
    if (up) throw new Error(`port ${port} occupied by a non-managed server; refuse to kill foreign process (clear it manually or unset E2E_MANAGE_SERVER)`);
  }
  reclaimOwnProdServer();
  reclaimStaleTestChrome();

  const runtimeDir = path.join(repoRoot, ".runtime");
  mkdirSync(runtimeDir, { recursive: true });
  const pidFile = path.join(runtimeDir, "prod-pid.txt");
  const bootLog = path.join(runtimeDir, "prod-boot.log");
  const env = { ...process.env, WS_NO_BUFFER_UTIL: "1", WS_NO_UTF_8_VALIDATE: "1", PORT: String(port), HOSTNAME: "0.0.0.0" };
  const filled = fillEnvFromLocal(env);
  if (filled) console.log(`[lifecycle] env supplemented from .env.local (${filled} keys, hidden)`);
  // 预授权直签仅 mock 通道可瞬间生效（真实通道走支付回调不假成功）：托管测试服与 dev 同口径强制 mock，外部复用服务不受影响（E2E_KEEP_PAYMENT_CHANNEL=1 可保留原通道）
  if (process.env.E2E_KEEP_PAYMENT_CHANNEL !== "1") {
    if (env.PAYMENT_CHANNEL && env.PAYMENT_CHANNEL !== "mock") {
      console.log(`[lifecycle] E2E managed server PAYMENT_CHANNEL ${env.PAYMENT_CHANNEL} -> mock`);
    }
    env.PAYMENT_CHANNEL = "mock";
  }

  const standaloneServer = path.join(repoRoot, ".next", "standalone", "server.js");
  const mode = process.env.E2E_START_MODE || "standalone";
  let child;
  if (mode !== "next" && existsSync(standaloneServer)) {
    for (const [src, dest] of [
      [path.join(repoRoot, "public"), path.join(repoRoot, ".next", "standalone", "public")],
      [path.join(repoRoot, ".next", "static"), path.join(repoRoot, ".next", "standalone", ".next", "static")],
    ]) {
      try { cpSync(src, dest, { recursive: true, force: true }); } catch { /* 同步失败由探活裁决 */ }
    }
    const logFd = openSync(bootLog, "w");
    child = spawn(process.execPath, [standaloneServer], {
      cwd: repoRoot, detached: true, stdio: ["ignore", logFd, logFd], env,
    });
  } else if (mode === "next") {
    const nextBin = path.join(repoRoot, "node_modules", "next", "dist", "bin", "next");
    const logFd = openSync(bootLog, "w");
    child = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: repoRoot, detached: true, stdio: ["ignore", logFd, logFd], env,
    });
  } else {
    throw new Error("missing .next/standalone/server.js — run `npm run build` first, or set E2E_START_MODE=next for fresh-build mode");
  }
  child.unref();
  if (child.pid == null) throw new Error("failed to spawn server process");
  writeFileSync(pidFile, String(child.pid), "utf8");
  console.log(`[lifecycle] started managed server pid=${child.pid} mode=${mode === "next" ? "next-start" : "standalone"} :${port}`);

  if (!(await waitReady(baseUrl, 30))) {
    let tail = "";
    try { tail = readFileSync(bootLog, "utf8").split("\n").slice(-30).join("\n"); } catch { /* 无日志 */ }
    throw new Error(`server NOT READY after 30s on :${port}\n${tail}\n(boot log: ${bootLog})`);
  }
  console.log(`[lifecycle] server READY ${baseUrl}`);

  const stop = async () => {
    try {
      const cur = existsSync(pidFile) ? parseInt(readFileSync(pidFile, "utf8").trim(), 10) : NaN;
      if (Number.isFinite(cur) && cur === child.pid) {
        killTree(cur);
        rmSync(pidFile, { force: true });
        console.log(`[lifecycle] stopped managed server pid=${cur}`);
      }
    } catch { /* 收尾失败不阻断 */ }
  };
  return { managed: true, stop };
}

/**
 * watchdog + 清理注册表。opts: { name, baseUrl, timeoutMs, moduleTimeoutMs, stallMs, onTimeout }
 */
export function createLifecycle({ name, baseUrl, timeoutMs = 0, moduleTimeoutMs = 0, stallMs = 180000, onTimeout = null }) {
  const cleanups = [];
  let disposePromise = null;
  let overallTimer = null;
  let interval = null;
  let failing = false;
  const state = { module: "", lastStep: "", lastTouch: Date.now(), moduleStart: Date.now(), startedAt: Date.now() };

  const lc = {
    state,
    register(fn) { cleanups.push(fn); },
    setUrlProvider(fn) { lc.urlProvider = fn; },
    urlProvider: null,
    beginModule(key) {
      state.module = key;
      state.moduleStart = Date.now();
      state.lastTouch = Date.now();
      console.log(`[lifecycle] module start=${key}`);
    },
    touch(stepName) {
      if (stepName) state.lastStep = stepName;
      state.lastTouch = Date.now();
    },
    start() {
      if (timeoutMs > 0) {
        overallTimer = setTimeout(() => { void fail(`overall-timeout ${timeoutMs}ms`); }, timeoutMs);
        overallTimer.unref?.();
      }
      interval = setInterval(() => {
        const now = Date.now();
        if (moduleTimeoutMs > 0 && now - state.moduleStart > moduleTimeoutMs) {
          void fail(`module-timeout ${state.module} > ${moduleTimeoutMs}ms`);
        } else if (stallMs > 0 && now - state.lastTouch > stallMs) {
          void fail(`step-stall > ${stallMs}ms`);
        }
      }, 2000);
      interval.unref?.();
    },
    installSignals() {
      const handler = (sig) => async () => {
        console.log(`[lifecycle] received ${sig}, disposing...`);
        await lc.dispose(sig);
        process.exit(sig === "SIGINT" ? 130 : 143);
      };
      process.once("SIGINT", handler("SIGINT"));
      process.once("SIGTERM", handler("SIGTERM"));
    },
    async dispose(reason = "done") {
      if (disposePromise) return disposePromise;
      disposePromise = (async () => {
        if (overallTimer) clearTimeout(overallTimer);
        if (interval) clearInterval(interval);
        for (let i = cleanups.length - 1; i >= 0; i--) {
          try { await cleanups[i](); } catch (e) { console.log(`[lifecycle] cleanup err: ${String(e?.message ?? e).slice(0, 160)}`); }
        }
        reclaimStaleTestChrome();
        console.log(`[lifecycle] disposed script=${name} reason=${reason} module=${state.module} lastStep="${state.lastStep}"`);
      })();
      return disposePromise;
    },
  };

  async function fail(kind) {
    if (failing) return;
    failing = true;
    const url = lc.urlProvider ? String(lc.urlProvider() ?? "") : "";
    console.log(`WATCHDOG_TIMEOUT kind=${kind} module=${state.module} lastStep="${state.lastStep}" url=${url}`);
    try { if (onTimeout) await onTimeout(kind); } catch { /* 留痕失败继续收尾 */ }
    await lc.dispose(kind);
    const healthy = await probeServer(baseUrl, 3000);
    console.log(`[lifecycle] post-timeout probe ${baseUrl} healthy=${healthy} (managed server should be down)`);
    process.exit(124);
  }

  return lc;
}
