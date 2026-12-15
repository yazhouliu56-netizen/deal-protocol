/**
 * DOM 常识守卫（8B）：反呆板/反假框静态巡检，供全流程 E2E 逐页复用。
 * 检查项：
 *  1) 假输入框：命中「打字/填写」提示文案的卡片容器内必须真实存在 input/textarea；
 *  2) 禁用必有因：disabled 按钮在同表单组/邻近区域必须可找到原因说明文字（或关联输入框 placeholder）；
 *  3) 黑话封杀：内部枚举/测试字样不得出现在可读文本；
 *  4) 错误面：调用方收集的 console.error/pageerror/hydration 必须为 0（attachErrorCollectors）。
 * 375px 溢出由 scanPage375 单独执行（调用方控制视口）。
 */

export const BLACKLIST_WORDS = [
  "CERT_REQUIRED",
  "housekeeping-v1",
  "阶段 5",
  "阶段5",
  "（演示入口）",
  "(演示入口)",
  "规则兜底",
  "结构化协议合成兜底",
  "调试匹配",
];

export function attachErrorCollectors(page, bag) {
  page.on("console", (m) => { if (m.type() === "error") bag.push("[console] " + m.text()); });
  page.on("pageerror", (e) => bag.push("[pageerror] " + e.message));
  return bag;
}

export function errorViolations(bag, label) {
  const hydration = bag.filter((e) => /hydrat|did not match|server.*client/i.test(e));
  const pageErrs = bag.filter((e) => e.startsWith("[pageerror]"));
  const out = [];
  if (bag.length > 0) out.push(`${label}: 控制台/页面错误 ${bag.length} 条: ${bag.slice(0, 3).join(" | ").slice(0, 1600)}`);
  if (hydration.length > 0) out.push(`${label}: Hydration 错误 ${hydration.length} 条`);
  if (pageErrs.length > 0) out.push(`${label}: PageError ${pageErrs.length} 条`);
  return out;
}

const REASON_RE = /还差|须|必须|请先|请填|请输入|至少|不可|已发出|等待|补齐|先填|没有符合|无结果|仅剩|已用完|已锁定/;

/** 在页面内执行巡检（纯 DOM 读取，浏览器内完成，结果回传违规清单）。 */
export async function scanPage(page, label) {
  const violations = [];
  const found = await page.evaluate((blacklist) => {
    const out = [];
    const text = document.body?.innerText ?? "";
    for (const w of blacklist) {
      if (text.includes(w)) out.push(`黑话上屏: ${w}`);
    }
    // 1) 假输入框：含「打字/填写」提示的叶子元素，其卡片容器内必须有真实控件
    const hintRe = /在下方.*(打字|输入|填写)|直接打字或语音回答|在这里.*(输入|填写)|请在下方.*回答/;
    for (const el of document.querySelectorAll("p, span, div")) {
      if (el.childElementCount > 2) continue;
      const t = (el.textContent || "").trim();
      if (!t || t.length > 60 || !hintRe.test(t)) continue;
      let container = el;
      for (let i = 0; i < 5 && container; i++) {
        container = container.parentElement;
        if (!container) break;
        if (container.querySelector("input, textarea")) break;
      }
      if (!container || !container.querySelector("input, textarea")) {
        out.push(`假输入框嫌疑: ${t.slice(0, 50)}`);
      }
    }
    // 1b) 空白引导卡封杀（8C）：任何未确认引导卡内部必须至少有 1 个真实可交互控件
    for (const card of document.querySelectorAll("[data-testid='guided-fields'] > div, [data-testid='live-widgets'] > div")) {
      const hasControl = card.querySelector("input, textarea, select, button");
      if (!hasControl) {
        out.push(`空白引导卡: ${(card.textContent || "").trim().slice(0, 50)}`);
      }
    }
    // 2) 禁用按钮必有因：同组（form/section/最近卡片容器）内可读原因或关联输入 placeholder
    const reasonRe = /还差|须|必须|请先|请填|请输入|至少|不可|已发出|等待|补齐|先填|仅剩|已用完|已锁定|必填/;
    for (const btn of document.querySelectorAll("button[disabled]")) {
      const btnText = (btn.textContent || "").trim().slice(0, 30);
      let scope = btn;
      for (let i = 0; i < 4 && scope && scope.tagName !== "FORM" && scope.tagName !== "SECTION"; i++) {
        scope = scope.parentElement;
      }
      const scopeText = scope ? (scope.innerText || "").replace(btnText, "") : "";
      const wrap = btn.closest("div");
      const wrapText = wrap ? (wrap.innerText || "").replace(btnText, "") : "";
      const siblingInput = btn.parentElement?.querySelector("input[placeholder]");
      const ph = siblingInput ? siblingInput.getAttribute("placeholder") || "" : "";
      const aria = btn.getAttribute("aria-label") || "";
      const title = btn.getAttribute("title") || "";
      const reasonBlob = `${scopeText} ${wrapText} ${ph} ${aria} ${title}`;
      // 关联输入框的 placeholder 本身即引导说明（如发送钮旁「说说你需要什么帮忙…」），计为有因。
      if (!reasonRe.test(reasonBlob) && !ph) {
        out.push(`禁用无原因: [${btnText || aria || "(无字按钮)"}]`);
      }
    }
    return out;
  }, BLACKLIST_WORDS).catch(() => [`${label}: 巡检执行异常`]);
  for (const v of found) violations.push(`${label}: ${v}`);
  return violations;
}

export async function scanPage375(page, label) {
  const ov = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  })).catch(() => ({ sw: 0, iw: 0 }));
  if (ov.sw > ov.iw) return [`${label}: 375px 横向溢出 scrollWidth=${ov.sw} > innerWidth=${ov.iw}`];
  return [];
}

export { REASON_RE };
