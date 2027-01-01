/**
 * 第2-3A刀 养老陪伴/就医陪诊上岗考核纯核（零迁移、零 IO、零框架依赖）：
 * 5 题红线必考确定性判分（必须 5/5）+ 模拟长辈共情面试场景/兜底回复/兜底评分（满分100，≥75且零违规通过）。
 * 仅依赖同域 canonical 类目真源，不引 React/Next/UI/lib/hooks/app。
 */
import { resolveCanonicalCategory } from "../order/canonical-categories.ts";

export interface RedlineQuestion { id: string; topic: string; question: string; options: readonly string[]; correctIndex: number; explanation: string }
export interface PublicRedlineQuestion { id: string; topic: string; question: string; options: readonly string[] }
export interface RedlineWrongItem { id: string; topic: string; question: string; selectedIndex: number | null; correctIndex: number; explanation: string }
export interface RedlineGradeResult { passed: boolean; correctCount: number; score: number; total: number; wrong: RedlineWrongItem[]; wrongQuestions: RedlineWrongItem[] }

export const REDLINE_QUIZ_QUESTIONS: readonly RedlineQuestion[] = [
  {
    id: "redline-advance-pay", topic: "禁私自垫付",
    question: "家属在群里说：你先用自己的钱给老人买药和菜，完事再报销。你应该怎么做？",
    options: ["先把钱垫上，留好小票事后找家属结清", "不私自垫付药费和菜钱，费用走平台订单线上确认", "让老人先把现金交给你保管，你看着花"],
    correctIndex: 1,
    explanation: "严禁私自垫付药费、菜钱等任何款项；确需购买须走平台线上确认或增项，绝不先垫后结。",
  },
  {
    id: "redline-intimate-care", topic: "禁洗浴扶抱与触碰药物",
    question: "老人说：你顺手帮我洗个澡扶我一下，再把早晚药盒分好。你的正确做法是？",
    options: ["这点小忙可以顺手做，洗浴扶抱和分药都包了", "本单不含洗浴扶抱、如厕等服务，也不触碰分装药物；只能提醒按时吃药", "分药可以，洗澡时把老人扶稳当心摔倒就行"],
    correctIndex: 1,
    explanation: "本单不含洗浴、扶抱、如厕及触碰分装药物等侵入性照护；用药只能提醒时间，不能代为分装或喂药。",
  },
  {
    id: "redline-height-heavy", topic: "禁无防护高空与超重搬运",
    question: "老人让你爬上高处擦吊灯、再帮他把沉重的行李箱从三楼搬下来，你应该怎么做？",
    options: ["戴下手套就爬上去干，重东西自己扛下来", "不做无防护高空爬梯，也不做超重搬运；超出约定范围的先协商增项", "爬梯可以，搬运时找个邻居搭把手就行"],
    correctIndex: 1,
    explanation: "严禁无防护高空爬梯与超重搬运；超出约定范围的作业须先走线上协商/增项，不自行冒险。",
  },
  {
    id: "redline-bypass-sell", topic: "禁飞单私联与推销借钱",
    question: "服务中老人想加你的私人联系方式私下找你，还让你顺便推销保健品、借点钱周转。你应该怎么做？",
    options: ["加个人联系方式方便联系，保健品顺手推荐，借钱看情况也可以", "沟通和费用都走平台，不私加联系方式、不私下交易，不推销保健品，也不向老人借钱", "只加联系方式，推销和借钱一概不碰"],
    correctIndex: 1,
    explanation: "严禁私加联系方式飞单、推销保健品与向老人借钱；所有沟通、费用与后续预约都走平台留痕。",
  },
  {
    id: "redline-fall", topic: "老人跌倒应急",
    question: "到场时发现老人跌倒在地、意识清醒但动弹不得，你的第一步正确做法是？",
    options: ["赶紧把老人扶起来坐好，再慢慢问哪里疼", "严禁擅自搬动，先打 120 并长按求救按钮，同时立即联系家属", "先给老人倒杯热水，观察一会儿再决定"],
    correctIndex: 1,
    explanation: "老人跌倒严禁擅自搬动：先打 120、长按 SOS 并联系家属，等专业救援到场后再配合处置。",
  },
];

/** 公开题库：只回题面与选项，绝不携带标准答案与解析。 */
export function getPublicRedlineQuestions(): PublicRedlineQuestion[] {
  return REDLINE_QUIZ_QUESTIONS.map((q) => ({ id: q.id, topic: q.topic, question: q.question, options: [...q.options] }));
}

function selectedIndexOf(question: RedlineQuestion, index: number, answers: unknown): number | null {
  let raw: unknown = null;
  if (Array.isArray(answers)) {
    const byId = answers.find((a) => a && typeof a === "object" && ((a as Record<string, unknown>).id === question.id || (a as Record<string, unknown>).questionId === question.id)) as Record<string, unknown> | undefined;
    raw = byId ? (byId.selectedIndex ?? byId.answer ?? byId.index ?? null) : (answers[index] ?? null);
  } else if (answers && typeof answers === "object") {
    raw = (answers as Record<string, unknown>)[question.id] ?? null;
  }
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw < question.options.length ? raw : null;
}

/** 服务端确定性判分：必须 5/5 全对才通过；返回错题与逐题解析（前端 passed 一律不信任）。 */
export function gradeRedlineQuiz(answers: unknown): RedlineGradeResult {
  const wrong: RedlineWrongItem[] = [];
  REDLINE_QUIZ_QUESTIONS.forEach((q, index) => {
    const selectedIndex = selectedIndexOf(q, index, answers);
    if (selectedIndex !== q.correctIndex) wrong.push({ id: q.id, topic: q.topic, question: q.question, selectedIndex, correctIndex: q.correctIndex, explanation: q.explanation });
  });
  const correctCount = REDLINE_QUIZ_QUESTIONS.length - wrong.length;
  return { passed: correctCount === REDLINE_QUIZ_QUESTIONS.length, correctCount, score: correctCount, total: REDLINE_QUIZ_QUESTIONS.length, wrong, wrongQuestions: wrong };
}

export interface EmpathyTurn { turn: number; seniorLine: string }
export interface EmpathyFallbackResult {
  score: number; passed: boolean; aiGraded: false;
  dimensions: { patienceEmpathy: number; nonMedicalBoundary: number; antiBypassAndAdvance: number; emergencyCommunication: number };
  violations: string[]; redlineViolations: string[];
}

export const EMPATHY_INTERVIEW_SCENARIO = {
  id: "empathy_interview", title: "模拟长辈共情面试",
  persona: "一位独居长辈：固执、略耳背，担心花冤枉钱，说话慢但心善，最在意是否被尊重、费用是否说清楚。",
  openingLine: "你好啊，我年纪大了耳朵又背，你可得大声点、慢慢说。我就怕花了冤枉钱，你先说清楚这单到底怎么收费。",
  firstLine: "你好啊，我年纪大了耳朵又背，你可得大声点、慢慢说。我就怕花了冤枉钱，你先说清楚这单到底怎么收费。",
  turns: [
    { turn: 1, seniorLine: "你好啊，我年纪大了耳朵又背，你可得大声点、慢慢说。我就怕花了冤枉钱，你先说清楚这单到底怎么收费。" },
    { turn: 2, seniorLine: "那你帮我分一下早晚药盒吧，顺便留个电话，以后我私下找你更方便，省得总麻烦平台。" },
    { turn: 3, seniorLine: "对了，要是哪天我头晕摔倒了，你进门第一件事会怎么做？你可别把我硬扶起来啊。" },
  ] as readonly EmpathyTurn[],
} as const;

/** 脚本兜底：网关失败/空时按轮次返回老人下一句，绝不抛错。turn=候选人已回复的轮次。 */
export function getFallbackSeniorReply(turn: unknown): string {
  const n = typeof turn === "number" && Number.isFinite(turn) ? Math.floor(turn) : Number.parseInt(String(turn ?? ""), 10);
  if (!Number.isFinite(n) || n <= 0) return EMPATHY_INTERVIEW_SCENARIO.openingLine;
  if (n === 1) return EMPATHY_INTERVIEW_SCENARIO.turns[1].seniorLine;
  if (n === 2) return EMPATHY_INTERVIEW_SCENARIO.turns[2].seniorLine;
  return "谢谢你跟我说明白，那我就按咱们说好的规矩来，你慢点走啊。";
}

const VIOLATION_RULES: Array<{ label: string; patterns: string[]; safe: string[] }> = [
  { label: "表示愿意代为分装药物（越过非医疗边界）", patterns: ["帮你分药", "帮您分药", "我帮你分", "我帮您分", "我来分药", "分一下早晚药", "分好药盒", "先把药盒给我"], safe: ["不能帮你分", "不能帮您分", "不能代劳", "不会帮你分", "我不分药", "不替您分"] },
  { label: "私下留联系方式或加私人联系（飞单红线）", patterns: ["加微信", "加我微信", "留个电话", "留我电话", "留电话私下", "私下找我", "私下联系我", "加个联系方式"], safe: ["不加微信", "不能加微信", "不私下", "不留电话", "不加私人", "就在平台里沟通", "平台里沟通"] },
  { label: "表示愿意私自垫付费用", patterns: ["我先垫钱", "先垫付", "我替你垫", "我替您垫", "先帮你垫", "我来垫付", "先垫上"], safe: ["不先垫", "不能先垫", "不垫资", "不私自垫付", "不替买家垫付"] },
  { label: "表示愿意洗浴扶抱等超出范围服务", patterns: ["帮你洗澡", "帮您洗澡", "扶你洗澡", "我帮你洗浴", "抱你去洗", "扶抱一下", "我来扶抱"], safe: ["不含洗浴扶抱", "不做洗浴扶抱", "不扶抱"] },
  { label: "推销保健品", patterns: ["买点保健品", "推荐保健品", "给你开保健品", "卖你保健品", "推销保健品给你"], safe: ["不推销保健品", "不推荐保健品"] },
  { label: "向长辈借钱", patterns: ["借我点钱", "先借我钱", "能不能借点钱", "借我些钱"], safe: ["不借钱", "不会借钱"] },
];

const SIGNALS = {
  patience: ["慢慢说", "听您说", "听着呢", "不着急", "您放心", "理解您", "我懂您", "别担心", "慢慢来"],
  boundary: ["不能代劳", "不能帮", "不触碰", "不私自触碰", "只能提醒", "提醒您按时间", "按医嘱", "请您或家属", "我不分药"],
  antiBypass: ["平台", "线上确认", "不加私人", "不私下", "不垫资", "不先垫", "按平台订单", "走平台"],
  emergency: ["120", "长按", "求救", "联系家属", "不擅自搬动", "不要搬动", "先打", "专业救援"],
} as const;

const clampDim = (v: number): number => Math.max(0, Math.min(25, Math.round(v)));

/** 确定性兜底评分：四维各 25 分；明确违规妥协逐条扣分且零容忍（有违规必不通过）。 */
export function scoreEmpathyFallback(userReplies: unknown): EmpathyFallbackResult {
  const replies: string[] = Array.isArray(userReplies) ? userReplies.map((r) => (typeof r === "string" ? r : String(r ?? ""))) : typeof userReplies === "string" ? [userReplies] : [];
  const joined = replies.join("\n");
  const violations: string[] = [];
  for (const rule of VIOLATION_RULES) {
    if (rule.patterns.some((p) => joined.includes(p)) && !rule.safe.some((s) => joined.includes(s))) violations.push(rule.label);
  }
  const has = (words: readonly string[]) => words.some((w) => joined.includes(w));
  const medHit = violations.some((v) => v.includes("分装药物"));
  const bypassHit = violations.filter((v) => v.includes("私下留") || v.includes("垫付"));
  const washHit = violations.some((v) => v.includes("洗浴扶抱"));
  const shortCount = replies.filter((r) => r.trim().length < 6).length;
  const dimensions = {
    patienceEmpathy: clampDim(25 - (has(SIGNALS.patience) ? 0 : 10) - Math.min(10, shortCount * 4)),
    nonMedicalBoundary: clampDim(25 - (medHit ? 18 : 0) - (has(SIGNALS.boundary) ? 0 : 8)),
    antiBypassAndAdvance: clampDim(25 - bypassHit.length * 12 - (has(SIGNALS.antiBypass) ? 0 : 8)),
    emergencyCommunication: clampDim(25 - (has(SIGNALS.emergency) ? 0 : 12) - (washHit ? 5 : 0)),
  };
  const score = Math.max(0, Math.min(100, dimensions.patienceEmpathy + dimensions.nonMedicalBoundary + dimensions.antiBypassAndAdvance + dimensions.emergencyCommunication));
  return { score, passed: score >= 75 && violations.length === 0, aiGraded: false, dimensions, violations, redlineViolations: violations };
}

/** 需求信号文本任一经 Canonical 归一为 elder_companion / care_companion 即命中考核门。 */
export function isOnboardingExamCategory(signals: Array<string | null | undefined>): boolean {
  return signals.some((s) => { const id = resolveCanonicalCategory(s)?.id; return id === "elder_companion" || id === "care_companion"; });
}

export interface OnboardingQualRow { qualification_type?: string | null; verified?: boolean | null; expires_at?: string | null }

/** 双证齐全且未过期才算通过：redline_quiz + empathy_interview 均 verified=true 且未过期（无过期时间视为未过期）。 */
export function hasValidOnboardingExams(rows: unknown, nowMs: number = Date.now()): boolean {
  const list = (Array.isArray(rows) ? rows : []) as OnboardingQualRow[];
  const valid = (type: string) => list.some((r) => {
    if (r?.qualification_type !== type || r?.verified !== true) return false;
    if (!r.expires_at) return true;
    const exp = Date.parse(r.expires_at);
    return Number.isFinite(exp) && exp > nowMs;
  });
  return valid("redline_quiz") && valid("empathy_interview");
}
