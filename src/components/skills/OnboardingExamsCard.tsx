"use client";

/**
 * 第2-3A刀 上岗考核卡（技能中心）：1 分钟 5 题红线必考 + 3 分钟 AI 模拟长辈共情面试。
 * 题库/双证经 GET 预读（公开题无答案）；判分发证全在服务端；防连点、无 window.alert、零 Emoji/禁词。
 */
import { useEffect, useRef, useState } from "react";
import { MessagesSquare, ShieldCheck } from "lucide-react";

export interface OnboardingPublicQuestion { id: string; topic: string; question: string; options: string[] }
interface QualView { passed: boolean; expiresAt: string | null; qualificationRef: string | null }
interface QuizResult { passed: boolean; correctCount: number; total: number; wrong: Array<{ id: string; explanation: string }> }
interface EmpathyResult { passed: boolean; score: number; aiGraded: boolean; violations: string[]; dimensions: Record<string, number> }
interface ChatMsg { role: "senior" | "candidate"; text: string }

const FALLBACK_OPENING = "你好啊，我年纪大了耳朵又背，你可得大声点、慢慢说。我就怕花了冤枉钱，你先说清楚这单到底怎么收费。";
const API_PATH = "/api/provider/onboarding-exams";
const DIMENSION_LABELS: Array<[string, string]> = [["patienceEmpathy", "耐心共情"], ["nonMedicalBoundary", "非医疗边界"], ["antiBypassAndAdvance", "防飞单垫资"], ["emergencyCommunication", "沟通应急"]];

function toQualView(v: unknown): QualView {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { passed: o.passed === true, expiresAt: typeof o.expiresAt === "string" ? o.expiresAt : null, qualificationRef: typeof o.qualificationRef === "string" ? o.qualificationRef : typeof o.ref === "string" ? o.ref : null };
}
const fmtDate = (iso: string | null): string => {
  if (!iso) return "";
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("zh-CN") : "";
};
function QualBadge({ qual, testid }: { qual: QualView; testid: string }) {
  return (
    <span data-testid={testid} className={`inline-flex min-h-[28px] items-center rounded-full px-2.5 text-xs font-bold ${qual.passed ? "bg-emerald-100 text-emerald-900" : "bg-neutral-100 text-[var(--color-duo-wolf)]"}`}>
      {qual.passed ? `已通过${qual.expiresAt ? ` · 有效期至 ${fmtDate(qual.expiresAt)}` : ""}` : "未通过"}
    </span>
  );
}

export default function OnboardingExamsCard() {
  const [questions, setQuestions] = useState<OnboardingPublicQuestion[]>([]);
  const [openingLine, setOpeningLine] = useState(FALLBACK_OPENING);
  const [redline, setRedline] = useState<QualView>({ passed: false, expiresAt: null, qualificationRef: null });
  const [empathy, setEmpathy] = useState<QualView>({ passed: false, expiresAt: null, qualificationRef: null });
  const [loadError, setLoadError] = useState("");
  const [answers, setAnswers] = useState<Array<number | null>>([]);
  const [quizResult, setQuizResult] = useState<QuizResult | null>(null);
  const [quizBusy, setQuizBusy] = useState(false);
  const [quizError, setQuizError] = useState("");
  const quizBusyRef = useRef(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [empathyResult, setEmpathyResult] = useState<EmpathyResult | null>(null);
  const [empathyBusy, setEmpathyBusy] = useState(false);
  const [empathyError, setEmpathyError] = useState("");
  const empathyBusyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void fetch(API_PATH)
      .then(async (r) => ({ ok: r.ok, j: (await r.json().catch(() => ({}))) as Record<string, unknown> }))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok) { setLoadError("考核信息加载失败，请稍后刷新重试。"); return; }
        const qs = Array.isArray(j.questions) ? (j.questions as OnboardingPublicQuestion[]) : [];
        setQuestions(qs); setAnswers(qs.map(() => null));
        if (typeof j.openingLine === "string" && j.openingLine) setOpeningLine(j.openingLine);
        const quals = (j.qualifications ?? j.exams ?? {}) as Record<string, unknown>;
        setRedline(toQualView(quals.redline_quiz ?? j.redlineQuiz));
        setEmpathy(toQualView(quals.empathy_interview ?? j.empathyInterview));
      })
      .catch(() => { if (!cancelled) setLoadError("考核信息加载失败，请稍后刷新重试。"); });
    return () => { cancelled = true; };
  }, []);

  // 开场白由 openingLine 派生展示（服务端首句到达自动替换，不写 effect 状态）。
  const displayedMessages: ChatMsg[] = [{ role: "senior", text: openingLine }, ...messages];
  const candidateReplies = messages.filter((m) => m.role === "candidate").map((m) => m.text);
  const empathyDone = candidateReplies.length >= 3;

  const submitQuiz = async () => {
    if (quizBusyRef.current || questions.length === 0) return;
    if (answers.some((a) => a == null)) { setQuizError("请先答完全部题目再提交。"); return; }
    quizBusyRef.current = true; setQuizBusy(true); setQuizError("");
    try {
      const res = await fetch(API_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "submit_redline_quiz", answers }) });
      const j = (await res.json().catch(() => ({}))) as QuizResult & { error?: string; expiresAt?: string | null; qualificationRef?: string | null };
      if (!res.ok) { setQuizError(j.error ?? "提交失败，请稍后再试。"); return; }
      setQuizResult({ passed: j.passed === true, correctCount: typeof j.correctCount === "number" ? j.correctCount : 0, total: typeof j.total === "number" ? j.total : questions.length, wrong: Array.isArray(j.wrong) ? j.wrong : [] });
      if (j.passed === true) setRedline({ passed: true, expiresAt: j.expiresAt ?? null, qualificationRef: j.qualificationRef ?? null });
    } catch { setQuizError("网络异常，提交未完成，请重试。"); }
    finally { quizBusyRef.current = false; setQuizBusy(false); }
  };

  const sendEmpathy = async () => {
    const text = draft.trim();
    if (empathyBusyRef.current || !text || empathyDone) return;
    empathyBusyRef.current = true; setEmpathyBusy(true); setEmpathyError("");
    const candidateMsg: ChatMsg = { role: "candidate", text };
    const history = [...displayedMessages, candidateMsg];
    const replies = [...candidateReplies, text];
    setMessages([...messages, candidateMsg]); setDraft("");
    try {
      if (replies.length >= 3) {
        const res = await fetch(API_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "empathy_evaluate", replies, history }) });
        const j = (await res.json().catch(() => ({}))) as EmpathyResult & { error?: string; expiresAt?: string | null; qualificationRef?: string | null };
        if (!res.ok) { setEmpathyError(j.error ?? "评分失败，请稍后再试。"); return; }
        setEmpathyResult({ passed: j.passed === true, score: typeof j.score === "number" ? j.score : 0, aiGraded: j.aiGraded === true, violations: Array.isArray(j.violations) ? j.violations : [], dimensions: (j.dimensions ?? {}) as Record<string, number> });
        if (j.passed === true) setEmpathy({ passed: true, expiresAt: j.expiresAt ?? null, qualificationRef: j.qualificationRef ?? null });
      } else {
        const res = await fetch(API_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "empathy_reply", turn: replies.length, history, reply: text }) });
        const j = (await res.json().catch(() => ({}))) as { seniorReply?: string; reply?: string; text?: string; error?: string };
        if (!res.ok) { setEmpathyError(j.error ?? "长辈暂时没有回应，请稍后再试。"); return; }
        const seniorText = j.seniorReply ?? j.reply ?? j.text ?? "";
        if (seniorText) setMessages([...messages, candidateMsg, { role: "senior", text: seniorText }]);
      }
    } catch { setEmpathyError("网络异常，本轮回复未完成，请重试。"); }
    finally { empathyBusyRef.current = false; setEmpathyBusy(false); }
  };

  return (
    <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="onboarding-exams-card">
      <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--color-duo-eel)]">
        <ShieldCheck className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 上岗考核（轻养老陪伴 / 就医陪诊必备）
      </h2>
      <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">接居家轻养老陪伴、看护陪诊类订单前，须先完成下面两项考核并保持在有效期内。</p>
      {loadError && <p className="mt-2 text-sm text-red-700" role="alert">{loadError}</p>}

      <div className="mt-4 rounded-2xl border border-[var(--color-duo-swan)] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-bold text-[var(--color-duo-eel)]">1 分钟 · 5 题红线必考</h3>
          <QualBadge qual={redline} testid="onboarding-redline-badge" />
        </div>
        {questions.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">题目加载中…</p>
        ) : (
          <>
            <ol className="mt-3 space-y-4">
              {questions.map((q, qi) => (
                <li key={q.id}>
                  <p className="text-sm font-medium leading-6 text-[var(--color-duo-eel)]">第 {qi + 1} 题（{q.topic}）：{q.question}</p>
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    {q.options.map((opt, oi) => {
                      const selected = answers[qi] === oi;
                      return (
                        <button key={`${q.id}-${oi}`} type="button" aria-pressed={selected} disabled={quizBusy || quizResult?.passed === true}
                          onClick={() => setAnswers((prev) => prev.map((a, i) => (i === qi ? oi : a)))}
                          className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-sm leading-6 ${selected ? "border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] font-bold text-[var(--color-duo-blue-ink)]" : "border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]"}`}
                          data-testid={`onboarding-option-${q.id}-${oi}`}>
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ol>
            {quizError && <p className="mt-2 text-sm text-red-700" role="alert">{quizError}</p>}
            {quizResult ? (
              <div className="mt-3" data-testid="onboarding-quiz-result">
                <p className={`text-base font-bold ${quizResult.passed ? "text-[var(--color-duo-green-ink)]" : "text-red-700"}`}>
                  {quizResult.passed ? `红线必考已通过（${quizResult.correctCount}/${quizResult.total}）` : `未通过（答对 ${quizResult.correctCount}/${quizResult.total}），请看解析后重考`}
                </p>
                {quizResult.wrong.length > 0 && (
                  <ul className="mt-1.5 space-y-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
                    {quizResult.wrong.map((w) => <li key={w.id}>错题解析：{w.explanation}</li>)}
                  </ul>
                )}
                {!quizResult.passed && (
                  <button type="button" onClick={() => { setQuizResult(null); setQuizError(""); setAnswers(questions.map(() => null)); }}
                    className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]" data-testid="onboarding-quiz-retry">重新作答</button>
                )}
              </div>
            ) : (
              <button type="button" onClick={() => void submitQuiz()} disabled={quizBusy}
                className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-base font-bold text-neutral-900 disabled:opacity-50" data-testid="onboarding-quiz-submit">
                {quizBusy ? "判分中…" : "提交红线必考"}
              </button>
            )}
          </>
        )}
      </div>

      <div className="mt-4 rounded-2xl border border-[var(--color-duo-swan)] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-eel)]">
            <MessagesSquare className="size-5" aria-hidden="true" /> 3 分钟 · AI 模拟长辈共情面试
          </h3>
          <QualBadge qual={empathy} testid="onboarding-empathy-badge" />
        </div>
        <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">请共 3 轮回复这位长辈：耐心倾听、费用走平台、不触碰药物分装；如遇跌倒先打 120 并联系家属。</p>
        <div className="mt-3 space-y-2" data-testid="onboarding-empathy-log" aria-live="polite">
          {displayedMessages.map((m, i) => (
            <p key={`${m.role}-${i}`} className={`max-w-[92%] rounded-2xl px-3 py-2 text-sm leading-6 ${m.role === "senior" ? "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-eel)]" : "ml-auto bg-[var(--color-duo-polar)] text-[var(--color-duo-eel)]"}`}>
              <span className="font-bold">{m.role === "senior" ? "长辈：" : "你："}</span>{m.text}
            </p>
          ))}
        </div>
        {empathyError && <p className="mt-2 text-sm text-red-700" role="alert">{empathyError}</p>}
        {empathyResult ? (
          <div className="mt-3" data-testid="onboarding-empathy-result">
            <p className={`text-base font-bold ${empathyResult.passed ? "text-[var(--color-duo-green-ink)]" : "text-red-700"}`}>
              {empathyResult.passed ? "共情面试已通过" : "共情面试未通过"} · 得分 {empathyResult.score} / 100{empathyResult.aiGraded ? "" : "（规则评分）"}
            </p>
            <ul className="mt-1 space-y-0.5 text-sm text-[var(--color-duo-wolf)]">
              {DIMENSION_LABELS.map(([key, label]) => <li key={key}>{label}：{empathyResult.dimensions[key] ?? 0} / 25</li>)}
            </ul>
            {empathyResult.violations.length > 0 && (
              <ul className="mt-1.5 space-y-1 text-sm leading-6 text-red-700">
                {empathyResult.violations.map((v) => <li key={v}>违规点：{v}</li>)}
              </ul>
            )}
            {!empathyResult.passed && (
              <button type="button" onClick={() => { setMessages([]); setDraft(""); setEmpathyResult(null); setEmpathyError(""); }}
                className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]" data-testid="onboarding-empathy-retry">重新面试</button>
            )}
          </div>
        ) : !empathyDone ? (
          <div className="mt-3">
            <label className="text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="onboarding-empathy-input">第 {candidateReplies.length + 1} 轮回复（共 3 轮）</label>
            <textarea id="onboarding-empathy-input" value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} maxLength={500}
              placeholder="慢慢说给长辈听：先安抚，再把费用与边界说清楚…"
              className="mt-1 w-full rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-base leading-6 focus:border-[var(--color-duo-blue)] focus:outline-none" data-testid="onboarding-empathy-input" />
            <button type="button" onClick={() => void sendEmpathy()} disabled={empathyBusy}
              className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-base font-bold text-neutral-900 disabled:opacity-50" data-testid="onboarding-empathy-send">
              {empathyBusy ? "发送中…" : "发送回复"}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
