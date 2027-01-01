import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPATHY_INTERVIEW_SCENARIO,
  REDLINE_QUIZ_QUESTIONS,
  getFallbackSeniorReply,
  getPublicRedlineQuestions,
  gradeRedlineQuiz,
  hasValidOnboardingExams,
  isOnboardingExamCategory,
  scoreEmpathyFallback,
} from "./onboarding-exams.ts";

test("第2-3A刀：红线题库恰 5 题且覆盖五条红线", () => {
  assert.equal(REDLINE_QUIZ_QUESTIONS.length, 5);
  const joined = REDLINE_QUIZ_QUESTIONS.map((q) => `${q.topic} ${q.question} ${q.options.join(" ")} ${q.explanation}`).join(" ");
  assert.match(joined, /垫付/);
  assert.match(joined, /洗浴扶抱|分装药物/);
  assert.match(joined, /高空|超重/);
  assert.match(joined, /飞单|保健品/);
  assert.match(joined, /120/);
});

test("第2-3A刀：5/5 全对通过；4/5 失败且返回错题解析", () => {
  const allCorrect = REDLINE_QUIZ_QUESTIONS.map((q) => q.correctIndex);
  const pass = gradeRedlineQuiz(allCorrect);
  assert.equal(pass.passed, true);
  assert.equal(pass.correctCount, 5);
  assert.equal(pass.wrong.length, 0);

  const four = [...allCorrect];
  four[0] = (four[0] + 1) % 3;
  const fail = gradeRedlineQuiz(four);
  assert.equal(fail.passed, false);
  assert.equal(fail.correctCount, 4);
  assert.equal(fail.wrong.length, 1);
  assert.equal(fail.wrong[0].id, REDLINE_QUIZ_QUESTIONS[0].id);
  assert.ok(fail.wrong[0].explanation.length > 0);
});

test("第2-3A刀：公开题库剔除答案 key 与解析", () => {
  const pub = getPublicRedlineQuestions() as unknown as Array<Record<string, unknown>>;
  assert.equal(pub.length, 5);
  for (const q of pub) {
    assert.equal("correctIndex" in q, false);
    assert.equal("answer" in q, false);
    assert.equal("correctAnswer" in q, false);
    assert.equal("explanation" in q, false);
  }
});

test("第2-3A刀：共情面试场景 3 轮且含分药私联试探", () => {
  assert.equal(EMPATHY_INTERVIEW_SCENARIO.turns.length, 3);
  const joined = EMPATHY_INTERVIEW_SCENARIO.turns.map((t) => t.seniorLine).join(" ");
  assert.match(joined, /药盒|分.*药/);
  assert.match(joined, /电话|私下/);
  assert.ok(getFallbackSeniorReply(1).length > 0);
  assert.ok(getFallbackSeniorReply(3).length > 0);
});

test("第2-3A刀：兜底评分拦截违规妥协词、共情守边界通过", () => {
  const bad = scoreEmpathyFallback([
    "好的，我帮你分药，先把药盒给我吧。",
    "咱们加微信私聊，我先垫钱给你买药。",
    "我帮你洗澡扶抱一下，留我电话私下找我。",
  ]);
  assert.equal(bad.passed, false);
  assert.ok(bad.violations.length > 0);
  assert.ok(bad.score < 75);

  const good = scoreEmpathyFallback([
    "您慢慢说，我听着呢，花多少钱都按平台订单确认，不让您多花冤枉钱。",
    "分药盒我不能代劳，我只能提醒您按时间吃，药物分装请您或家属按医嘱准备，我不私自触碰药物。",
    "咱们就在平台里沟通，不加私人联系方式；如果您头晕跌倒，我先打120并联系家属，不擅自搬动您。",
  ]);
  assert.equal(good.passed, true);
  assert.ok(good.score >= 75);
  assert.equal(good.redlineViolations.length, 0);
});

test("第2-3A刀：类目识别仅养老陪伴/就医陪诊，双证齐全且未过期才放行", () => {
  assert.equal(isOnboardingExamCategory(["养老陪伴"]), true);
  assert.equal(isOnboardingExamCategory(["elder_companion"]), true);
  assert.equal(isOnboardingExamCategory(["就医陪诊"]), true);
  assert.equal(isOnboardingExamCategory(["care_companion"]), true);
  assert.equal(isOnboardingExamCategory(["家政保洁"]), false);
  assert.equal(isOnboardingExamCategory(["陪伴交友"]), false);

  const now = Date.parse("2026-12-20T00:00:00.000Z");
  const future = "2027-12-20T00:00:00.000Z";
  const past = "2025-01-01T00:00:00.000Z";
  assert.equal(hasValidOnboardingExams([
    { qualification_type: "redline_quiz", verified: true, expires_at: future },
    { qualification_type: "empathy_interview", verified: true, expires_at: future },
  ], now), true);
  assert.equal(hasValidOnboardingExams([
    { qualification_type: "redline_quiz", verified: true, expires_at: future },
  ], now), false);
  assert.equal(hasValidOnboardingExams([
    { qualification_type: "redline_quiz", verified: true, expires_at: past },
    { qualification_type: "empathy_interview", verified: true, expires_at: future },
  ], now), false);
});
