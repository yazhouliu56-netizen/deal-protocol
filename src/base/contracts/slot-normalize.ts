/**
 * 追问字段大白话短标签归一（截图体验精修刀）。
 * 纯函数：把「请问海报的尺寸比例或使用场景是怎样的」等口语问句壳剥离，
 * 提取 2~8 字名词短标签（如「尺寸与场景」「主色调」「核心文案」），
 * 并按类目蓝标签槽位 + 词干近义规则归并同义问法，保证同槽位永只一条。
 * 本模块不认识任何业务流程，只做文本归一；接入点在 publish-draft 的
 * semanticSlotOf / dedupeGuidedFields 与各展示兜底处。
 */

export interface GuidedSlotHint {
  slot: string;
  label: string;
}

/** 标准槽位规则表（先匹配者胜；尺寸与场景必须排在尺寸/场景单项之前）。 */
const SLOT_RULES: Array<{ slot: string; label: string; test: RegExp }> = [
  { slot: "size_scene", label: "尺寸与场景", test: /(尺寸|比例|大幅面).{0,14}(场景|用途|用在哪|哪里用)|(场景|用途).{0,14}(尺寸|比例)|size.{0,10}scene|scene.{0,10}size/ },
  { slot: "color_pref", label: "主色调", test: /主色调|主色|配色|primary\s*color|main\s*color/ },
  { slot: "color_pref", label: "色彩要求", test: /色彩|颜色|色调|colour|color/ },
  { slot: "copy_content", label: "核心文案", test: /核心文案|核心文字/ },
  { slot: "copy_content", label: "文案内容", test: /文案|宣传语|标语|copywriting/ },
  { slot: "style_pref", label: "设计风格", test: /设计风格|视觉风格|design\s*style/ },
  { slot: "style_pref", label: "风格偏好", test: /风格|style/ },
  { slot: "audience", label: "目标受众", test: /目标受众|目标人群|面向人群|给谁看|受众|audience/ },
  { slot: "size_only", label: "尺寸", test: /尺寸|比例|大幅面|横版|竖版|版式|size|dimension/ },
  { slot: "scene_use", label: "使用场景", test: /使用场景|应用场景|什么场景|用在哪些场景|场景|scene|usage/ },
  { slot: "theme", label: "活动主题", test: /活动主题/ },
  { slot: "theme", label: "主题", test: /主题|theme/ },
  { slot: "material_pref", label: "材质要求", test: /材质|用什么料/ },
];

/** 问句壳：前缀口语（请问您对/麻烦问一下/具体/从哪里…）与后缀疑问（是怎样的/有什么要求吗…）。 */
const PREFIX_RE = /^(请问您对|请问您|请问|麻烦问一下|想问一下|想问|请您|请|您对|您|对|关于|这次|本次|具体|具体的|从哪里|在哪里|哪里|是什么|什么|哪些|哪个|哪位|谁来|需要|想要|希望|偏好)+/;
const SUFFIX_RE = /(是怎样的呢|是怎样的|是怎样|怎么样|是什么呢|是什么|是啥|有什么要求呢|有什么要求吗|有什么要求|有什么偏好|有什么讲究|有什么|有哪些要求|哪些要求|要求是什么|需要包含哪些|包含哪些|是怎样的吗|谁准备|谁负责|由谁负责|谁来做|多大|多宽|多长|多高|几个人|多少人|的呢|呢|吗)+[？?。]?$/;
const KNOWN_LABELS = ["尺寸与场景", "使用场景", "尺寸比例", "设计风格", "风格偏好", "主色调", "核心文案", "文案内容", "色彩要求", "目标受众", "活动主题", "服务项目", "详细地址", "期望时间"];

/** 命中标准槽位则返回槽位与标准短标签（尺寸与场景等组合问法统一覆写为标准键）。 */
export function guidedSlotHint(field: { key?: string; question?: string }): GuidedSlotHint | null {
  const text = `${field.key ?? ""} ${field.question ?? ""}`.toLowerCase();
  for (const rule of SLOT_RULES) {
    if (rule.test.test(text)) return { slot: rule.slot, label: rule.label };
  }
  return null;
}

/**
 * 把自然问句清洗为简洁名词短标签（2~8 字优先）。
 * 例：「请问海报的尺寸比例或使用场景是怎样的？」→「尺寸与场景」；
 * 「请问海报的主色调是什么？」→「主色调」；「是什么物品？」→「物品」；「易碎吗？」→「易碎」。
 */
export function cleanGuidedLabel(raw: string | null | undefined): string {
  let s = String(raw ?? "").replace(/\s+/g, " ").trim().replace(/[？?。]+$/, "");
  if (!s) return "";
  const hint = guidedSlotHint({ question: s });
  if (hint && hint.slot === "size_scene") return hint.label;
  // 先剥后缀问句壳，再剥前缀口语壳（顺序迭代防「请问…是怎样的」两段壳叠加）。
  for (let i = 0; i < 3; i++) {
    const next = s.replace(SUFFIX_RE, "").replace(PREFIX_RE, "").trim().replace(/[？?。]+$/, "");
    if (next === s) break;
    s = next;
  }
  // 去掉类目前缀「海报的/服务的」与残余「的」尾巴，保住核心名词。
  s = s.replace(/^(海报|服务|活动|本次服务|这次服务)的/, "");
  if (hint) {
    // 槽位标签优先用原文中的具体词（主色调/核心文案/设计风格），过长才回落标准名。
    const literal = s.length >= 2 && s.length <= 8 ? s : hint.label;
    return literal;
  }
  if (s.length > 8) {
    const known = KNOWN_LABELS.find((l) => s.includes(l));
    if (known) return known;
    s = s.replace(/(的|了|一下|什么|哪些|怎样|吗|呢)/g, "");
  }
  return s.slice(0, 8);
}

/** 槽位归一键：标准槽位优先，未命中用清洗后短标签兜底（杜绝中文 key 被剥成空串误合并）。 */
export function guidedSlotKey(field: { key?: string; question?: string }): string {
  const hint = guidedSlotHint(field);
  if (hint) return hint.slot;
  const label = cleanGuidedLabel(field.question) || cleanGuidedLabel(field.key);
  const keyFallback = String(field.key ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return label ? `label:${label}` : `key:${keyFallback}`;
}

/** 同义判定：清洗后短标签完全相等，或一方包含另一方且短标签 ≥2 字（词干近义合并）。 */
export function sameGuidedLabel(a: string, b: string): boolean {
  const x = cleanGuidedLabel(a);
  const y = cleanGuidedLabel(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 2 && long.includes(short);
}

/** 快答气泡/草案备注统一格式：「短标签：答案」（替代生硬的「关于『请问……』：答案」）。 */
export function formatGuidedAnswer(field: { key?: string; question?: string }, value: string): string {
  const label = cleanGuidedLabel(field.question) || String(field.key ?? "").trim() || "补充要求";
  return `${label}：${value}`;
}
