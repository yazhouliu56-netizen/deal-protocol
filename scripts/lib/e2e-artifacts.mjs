/**
 * E2E 失败留痕（Phase 2.3）：逐步记录当前步/URL，收集 console/pageerror/失败网络请求，
 * 失败时给每页截图 + summary.json 落 `.runtime/e2e-artifacts/<script>/<timestamp>/`。
 * URL 一律去查询串（防 token/凭据入盘），事件条数有上限。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const MAX_EVENTS = 400;

function sanitizeUrl(u) {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname}`;
  } catch {
    return String(u ?? "").slice(0, 200);
  }
}

export class ArtifactRecorder {
  constructor(script) {
    this.script = script;
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    this.dir = path.join(process.cwd(), ".runtime", "e2e-artifacts", script, ts);
    this.events = [];
    this.currentStep = "";
    this.currentModule = "";
    this.flushed = false;
    mkdirSync(this.dir, { recursive: true });
  }

  push(kind, detail) {
    if (this.events.length >= MAX_EVENTS) return;
    this.events.push({ t: new Date().toISOString(), kind, detail: String(detail).slice(0, 400) });
  }

  attach(page, label) {
    page.on("console", (m) => { if (m.type() === "error") this.push(`console[${label}]`, m.text()); });
    page.on("pageerror", (e) => this.push(`pageerror[${label}]`, e?.message ?? String(e)));
    page.on("requestfailed", (r) => this.push(`reqfail[${label}]`, `${r.method()} ${sanitizeUrl(r.url())} ${r.failure()?.errorText ?? ""}`));
    page.on("response", (r) => {
      if (r.status() >= 400) this.push(`http${r.status()}[${label}]`, `${r.request().method()} ${sanitizeUrl(r.url())}`);
    });
  }

  recordStep(name, ok) {
    this.currentStep = name;
    this.push(ok ? "step-pass" : "step-fail", name);
  }

  beginModule(key) {
    this.currentModule = key;
    this.push("module", key);
  }

  async captureFailure(reason, pages = []) {
    const stamped = [];
    let i = 0;
    for (const p of pages.filter(Boolean)) {
      i += 1;
      const file = path.join(this.dir, `failure-${i}.png`);
      try {
        await p.screenshot({ path: file, timeout: 10000 });
        stamped.push(file);
      } catch { /* 页面已关则跳过截图 */ }
    }
    this.push("failure", reason);
    this.flush(reason, stamped);
    console.log(`[artifacts] failure captured step="${this.currentStep}" dir=${this.dir} shots=${stamped.length}`);
    return stamped;
  }

  flush(reason = "end", screenshots = []) {
    if (this.flushed && reason === "end") return;
    this.flushed = true;
    const summary = {
      script: this.script,
      reason,
      module: this.currentModule,
      step: this.currentStep,
      dir: this.dir,
      screenshots,
      events: this.events,
    };
    try { writeFileSync(path.join(this.dir, "summary.json"), JSON.stringify(summary, null, 2), "utf8"); } catch { /* 留痕失败不阻断收尾 */ }
  }
}

export function createArtifacts(script) {
  return new ArtifactRecorder(script);
}
