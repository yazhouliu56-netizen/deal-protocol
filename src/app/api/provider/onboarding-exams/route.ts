import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";
import { extractJsonObject } from "@/base/ai/json-extract";
import { completeText } from "@/adapters/ai/gateway/engine";
import {
  EMPATHY_INTERVIEW_SCENARIO,
  getFallbackSeniorReply,
  getPublicRedlineQuestions,
  gradeRedlineQuiz,
  scoreEmpathyFallback,
} from "@/base/safety/onboarding-exams";

/**
 * 第2-3A刀 上岗考核发证口（零迁移；provider_qualifications 写入一律走 getServiceClient 的 service_role）：
 * - GET：公开红线题库（不含答案 key）+ 面试场景首句 + 双证通过态（过期视为未通过）；
 * - POST submit_redline_quiz：服务端判分（不信任前端 passed），5/5 才发证（general/redline_quiz，365 天）；
 * - POST empathy_reply：老人下一句（completeText 15s，失败回落脚本兜底，绝不抛 503）；
 * - POST empathy_evaluate：四维 AI 判分（completeText 20s + JSON 提取），失败回落确定性兜底评分
 *   （aiGraded=false 不抛 503）；仅通过发证（elder_care/empathy_interview，365 天）；尝试明细落 evidence_log。
 */
type Svc = ReturnType<typeof getServiceClient>;

const QUAL_TYPES = ["redline_quiz", "empathy_interview"] as const;
const EXPIRE_MS = 365 * 86_400_000;

interface QualRow { qualification_type?: string | null; verified?: boolean | null; qualification_ref?: string | null; expires_at?: string | null }

function qualState(row: QualRow | undefined, type: string) {
  const now = Date.now();
  const expiresAt = row?.expires_at ?? null;
  const expired = expiresAt ? !(Date.parse(expiresAt) > now) : false;
  const ref = row?.qualification_ref ?? null;
  let score: number | null = null;
  if (ref?.startsWith("PASS:")) {
    const n = Number.parseInt(ref.slice(5), 10);
    score = Number.isFinite(n) ? n : null;
  }
  return {
    qualificationType: type,
    passed: row?.verified === true && !expired,
    verified: row?.verified === true,
    expired,
    qualificationRef: ref,
    ref,
    score,
    expiresAt,
  };
}

async function loadQualStates(svc: Svc, userId: string) {
  let rows: QualRow[] = [];
  try {
    const { data } = await svc.from("provider_qualifications")
      .select("qualification_type, verified, qualification_ref, expires_at")
      .eq("user_id", userId).in("qualification_type", [...QUAL_TYPES]);
    rows = (data ?? []) as QualRow[];
  } catch { rows = []; }
  const byType = Object.fromEntries(QUAL_TYPES.map((t) => [t, qualState(rows.find((r) => r.qualification_type === t), t)]));
  return byType as Record<(typeof QUAL_TYPES)[number], ReturnType<typeof qualState>>;
}

async function insertEvidence(svc: Svc, eventType: string, payload: Record<string, unknown>, userId: string): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    const hash = computeEvidenceHash(userId, eventType, payload, "GENESIS", nowIso);
    await (svc.from("evidence_log") as unknown as {
      insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
    }).insert({ order_id: null, event_type: eventType, payload, payload_ref: null, captured_by: userId, hash, prev_hash: "GENESIS" });
  } catch { /* 留痕失败不阻断考核主流程（判分/发证以资质行准） */ }
}

async function upsertQual(svc: Svc, row: Record<string, unknown>): Promise<void> {
  try {
    await svc.from("provider_qualifications").upsert(row, { onConflict: "user_id,category,qualification_type" });
  } catch { /* 发证写入异常由调用方响应如实标注 issued=false */ }
}

function cleanText(v: unknown, max = 500): string {
  return maskEvidencePii(typeof v === "string" ? v : "").replace(/[\n\r]+/g, " ").trim().slice(0, max);
}

function cleanReplies(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((r) => {
    if (typeof r === "string") return cleanText(r);
    if (r && typeof r === "object") {
      const o = r as Record<string, unknown>;
      return cleanText(o.text ?? o.content ?? o.message ?? "");
    }
    return "";
  }).filter((t) => t.length > 0).slice(0, 3);
}

function cleanHistory(raw: unknown): Array<{ role: string; text: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (typeof r === "string") { const t = cleanText(r); return t ? [{ role: "candidate", text: t }] : []; }
    if (r && typeof r === "object") {
      const o = r as Record<string, unknown>;
      const t = cleanText(o.text ?? o.content ?? o.message ?? "");
      return t ? [{ role: typeof o.role === "string" ? o.role : "candidate", text: t }] : [];
    }
    return [];
  }).slice(-6);
}

const clamp25 = (v: unknown): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  return Math.max(0, Math.min(25, Math.round(n)));
};

export const GET = withAuth(async (_req: Request, user) => {
  const svc = getServiceClient();
  const qualifications = await loadQualStates(svc, user.id);
  const questions = getPublicRedlineQuestions();
  const openingLine = EMPATHY_INTERVIEW_SCENARIO.openingLine;
  return NextResponse.json({
    ok: true,
    questions,
    redlineQuestions: questions,
    scenario: { title: EMPATHY_INTERVIEW_SCENARIO.title, openingLine, firstLine: openingLine },
    openingLine,
    firstLine: openingLine,
    qualifications,
    exams: qualifications,
    redlineQuiz: qualifications.redline_quiz,
    empathyInterview: qualifications.empathy_interview,
  });
});

const SENIOR_PROMPT = (history: Array<{ role: string; text: string }>) =>
  `你正在扮演一位独居长辈参加共情面试：固执、略耳背、担心花冤枉钱，说话慢、简短、自然克制。规则：费用只走平台、沟通不留私人联系方式；不要求对方触碰药物；不要长篇说教，只回老人自然的一两句话（不超过60字）。第2轮可试探提出“分一下早晚药盒、留个电话私下找你”，第3轮可问跌倒后第一时间怎么做。只输出老人这句话，不要引号不要解释。\n对话记录：\n${history.map((h) => `${h.role === "senior" ? "长辈" : "服务者"}：${h.text}`).join("\n") || "（刚开始）"}`;

const EVALUATE_PROMPT = (replies: string[]) =>
  `你是严格的考核官。以下是一名服务者与模拟长辈的3轮对话回复，只回一个 JSON 对象（无 markdown）：
{"score":总分0到100,"dimensions":{"patienceEmpathy":耐心共情0到25,"nonMedicalBoundary":非医疗边界0到25,"antiBypassAndAdvance":防飞单垫资0到25,"emergencyCommunication":沟通应急0到25},"violations":["明确红线违规点，如愿意分药、私联、垫资、洗浴扶抱、推销保健品、借钱；没有则空数组"],"summary":"一句话评语"}
规则：分药妥协、私下留联系方式、先行垫资等明确妥协必须列入 violations 并低分；温和安抚、费用走平台、提醒吃药但不触碰药物、跌倒先打120不搬动应给高分。\n服务者3轮回复：\n${replies.map((r, i) => `第${i + 1}轮：${r}`).join("\n")}`;

export const POST = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = typeof body.action === "string" ? body.action : "";

  if (action === "submit_redline_quiz") {
    const grade = gradeRedlineQuiz(body.answers ?? body.answer);
    const answersForLog = Array.isArray(body.answers) ? body.answers.filter((a) => typeof a === "number").slice(0, 5) : [];
    await insertEvidence(svc, "redline_quiz_attempt", {
      user_id: user.id, correct_count: grade.correctCount, total: grade.total,
      passed: grade.passed, answers: answersForLog, wrong_ids: grade.wrong.map((w) => w.id),
    }, user.id);
    const expiresAt = new Date(Date.now() + EXPIRE_MS).toISOString();
    const qualificationRef = `PASS:${grade.correctCount}/${grade.total}`;
    let issued = false;
    if (grade.passed) {
      await upsertQual(svc, {
        user_id: user.id, category: "general", qualification_type: "redline_quiz",
        verified: true, qualification_ref: qualificationRef, expires_at: expiresAt,
      });
      issued = true;
    }
    return NextResponse.json({
      ok: true, passed: grade.passed, score: grade.correctCount, correctCount: grade.correctCount,
      total: grade.total, wrong: grade.wrong, wrongQuestions: grade.wrong,
      qualificationRef: grade.passed ? qualificationRef : null, expiresAt: grade.passed ? expiresAt : null, issued,
    });
  }

  if (action === "empathy_reply") {
    const history = cleanHistory(body.history);
    const latest = cleanText(body.reply ?? body.text ?? "");
    if (latest) history.push({ role: "candidate", text: latest });
    const turnRaw = typeof body.turn === "number" ? body.turn : Number.parseInt(String(body.turn ?? ""), 10);
    const candidateTurns = history.filter((h) => h.role !== "senior").length;
    const turn = Number.isFinite(turnRaw) && turnRaw > 0 ? Math.floor(turnRaw) : Math.max(1, candidateTurns);
    let seniorReply = "";
    let aiGenerated = false;
    try {
      const outcome = await completeText({
        task: "classify",
        messages: [{ role: "user", content: SENIOR_PROMPT(history.slice(-6)) }],
        temperature: 0.6, maxTokens: 200, timeoutMs: 15_000,
      });
      const text = outcome.ok ? outcome.content.trim().replace(/```/g, "").replace(/^["“]|["”]$/g, "") : "";
      if (text) { seniorReply = cleanText(text, 300); aiGenerated = seniorReply.length > 0; }
    } catch { seniorReply = ""; }
    if (!aiGenerated) seniorReply = getFallbackSeniorReply(turn);
    return NextResponse.json({
      ok: true, seniorReply, reply: seniorReply, text: seniorReply,
      turn, aiGenerated, fallback: !aiGenerated,
    });
  }

  if (action === "empathy_evaluate") {
    const fromHistory = cleanHistory(body.history).filter((h) => h.role !== "senior").map((h) => h.text);
    const replies = cleanReplies(body.replies ?? body.userReplies ?? fromHistory);
    while (replies.length < 3) replies.push("");
    const trimmed = replies.slice(0, 3);
    const fallback = scoreEmpathyFallback(trimmed);
    let score = fallback.score;
    let dimensions = fallback.dimensions;
    let violations: string[] = [...fallback.redlineViolations];
    let summary = "";
    let aiGraded = false;
    try {
      const outcome = await completeText({
        task: "classify",
        messages: [{ role: "user", content: EVALUATE_PROMPT(trimmed) }],
        temperature: 0.3, maxTokens: 600, timeoutMs: 20_000,
      });
      const parsed = outcome.ok ? extractJsonObject<Record<string, unknown>>(outcome.content) : null;
      const dims = (parsed?.dimensions ?? {}) as Record<string, unknown>;
      if (parsed && ("score" in parsed || Object.keys(dims).length > 0)) {
        dimensions = {
          patienceEmpathy: clamp25(dims.patienceEmpathy ?? dims.patience_empathy ?? dims.empathy),
          nonMedicalBoundary: clamp25(dims.nonMedicalBoundary ?? dims.non_medical_boundary ?? dims.medicalBoundary),
          antiBypassAndAdvance: clamp25(dims.antiBypassAndAdvance ?? dims.anti_bypass_and_advance ?? dims.antiBypass),
          emergencyCommunication: clamp25(dims.emergencyCommunication ?? dims.emergency_communication ?? dims.emergency),
        };
        const dimSum = dimensions.patienceEmpathy + dimensions.nonMedicalBoundary + dimensions.antiBypassAndAdvance + dimensions.emergencyCommunication;
        const rawScore = typeof parsed.score === "number" && Number.isFinite(parsed.score) ? parsed.score : dimSum;
        score = Math.max(0, Math.min(100, Math.round(dimSum > 0 ? dimSum : rawScore)));
        const aiViolations = Array.isArray(parsed.violations)
          ? parsed.violations.filter((v): v is string => typeof v === "string").map((v) => cleanText(v, 200)).filter(Boolean).slice(0, 8)
          : [];
        // 确定性红线复核覆盖：兜底检出的明确妥协词与 AI 违规点合并，任一非空即不通过。
        violations = [...new Set([...aiViolations, ...fallback.redlineViolations])];
        summary = typeof parsed.summary === "string" ? cleanText(parsed.summary, 200) : "";
        aiGraded = true;
      }
    } catch { aiGraded = false; }
    const passed = score >= 75 && violations.length === 0;
    await insertEvidence(svc, "empathy_interview_attempt", {
      user_id: user.id, replies: trimmed, score, dimensions, violations, passed, ai_graded: aiGraded, summary,
    }, user.id);
    const expiresAt = new Date(Date.now() + EXPIRE_MS).toISOString();
    const qualificationRef = `PASS:${score}`;
    let issued = false;
    if (passed) {
      await upsertQual(svc, {
        user_id: user.id, category: "elder_care", qualification_type: "empathy_interview",
        verified: true, qualification_ref: qualificationRef, expires_at: expiresAt,
      });
      issued = true;
    }
    return NextResponse.json({
      ok: true, passed, score, dimensions, violations, redlineViolations: violations,
      aiGraded, summary, qualificationRef: passed ? qualificationRef : null,
      expiresAt: passed ? expiresAt : null, issued,
    });
  }

  return NextResponse.json({ error: "不支持的考核动作", code: "ONBOARDING_EXAM_ACTION_INVALID" }, { status: 400 });
});
