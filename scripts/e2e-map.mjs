/**
 * Step 2 · 文件→E2E 映射表 v1（detect-tier 与 verify-scoped 的唯一共享源）。
 * 规则 = 路径子串命中，粗但全；误命中可接受（多跑一条 e2e），漏命中由
 * smoke 退化 + 每周 CI 全量兜底。校准记录见本文件底部 CHANGELOG。
 */
export const SMOKE = ["e2e-milestone.mjs"];

/** 生产态硬要求：dev-server 复用态下命中此集合必须先接管为自有 prod 实例。 */
export const NEEDS_PROD = new Set([]);

/** verify-prod 全量子集之外、可独立运行的手动专线（12 批旧宇宙套件删除后暂空）。 */
export const MANUAL_ONLY = new Set([]);

/**
 * §6 特区：增长隔离区（宪法 DESIGN_CONSTITUTION.md §6.1）。
 * 区内文件不参与 E2E 映射（零命中）；调用方（verify-scoped --files）在
 * 全 growth 时必须直接豁免，禁止做 smoke 退化（§6.4）。
 */
export const GROWTH_ZONE = "src/app/(growth)/";
export function isGrowthZone(p) {
  return typeof p === "string" && p.startsWith(GROWTH_ZONE);
}

/**
 * verify-prod suite 顺序（执行顺序即此序，保证与全量一致的可比性）。
 * 12 批旧宇宙退休：16 套驱动已删 PublishSheet/demo 的套件删除；
 * e2e-user-cabin / e2e-user-journey 由 MANUAL_ONLY 扶正为主线必跑。
 */
export const SUITE_ORDER = [
  "e2e-milestone.mjs",
  "e2e-user-cabin.mjs",
  "e2e-user-journey.mjs",
];

/** 全部已知脚本名（含手动专线），--only 合法性校验用。 */
export const KNOWN = new Set([...SUITE_ORDER, ...MANUAL_ONLY]);

/** 命中规则：keys 任一为路径子串即命中（大小写敏感，v1 从简）。 */
export const RULES = [
  { e2e: "e2e-milestone.mjs", keys: ["milestone", "Milestone", "milestones", "MilestoneLadder", "milestone_schedules", "release-single", "stages/planner", "pricing/estimate"] },
  { e2e: "e2e-user-cabin.mjs", keys: ["AiDemandCabin", "GuidedWidget", "ProtocolPreviewCard", "e2e-user-cabin", "apply-patch", "useGeminiLiveSession", "content-compliance", "suggest-price", "live/token", "publish-interpret", "publish-draft"] },
  { e2e: "e2e-user-journey.mjs", keys: ["ProviderView", "ContractWorkspace", "e2e-user-journey", "status-labels", "SkillsPanel", "StagedVerification", "LiveCallDock", "dom-guard", "refund-display", "demands/hall", "negotiate", "contracts/[id]/review", "workspace/family", "workspace/partners", "Batch20PublishPanel", "fee-waiver-preview", "household", "partner", "Batch21ContractPanel", "feedback", "boost", "evidence-access", "insurance-pack", "reuse-survey", "market-calibration"] },
];

export function matchE2E(files) {
  const hit = new Set();
  for (const f of files) {
    if (isGrowthZone(f)) continue; // §6 特区：增长区文件零命中（豁免 E2E，由上游封顶 T1）
    for (const r of RULES) {
      if (r.keys.some((k) => f.includes(k))) hit.add(r.e2e);
    }
  }
  const order = [...SUITE_ORDER, ...MANUAL_ONLY];
  return order.filter((s) => hit.has(s));
}

/* CHANGELOG
 * 2026-12-13 v3（12 批旧宇宙退休）：16 套旧套件删除；cabin/journey 扶正主线；SMOKE=milestone。
 * 2026-09-04 v2（§6 特区适配）：新增 GROWTH_ZONE + isGrowthZone；matchE2E 跳过
 * 特区文件（零命中，禁 smoke 退化由 verify-scoped --files 全 growth 短路承接）。
 * 2026-09-04 v1：初版。needsProd=true 仅 e2e-offline（SW 接管硬等待，磁盘实证）。
 * e2e-push 疑似需 SW，待 Step 4 dev/prod 对照校准后再定。
 * 2026-09-04 Step 4 校准结论：e2e-push 全文件零 SW/Notification 引用（代码实证），
 * A/B 双跑（自有 prod PASS / next dev 复用态 17.6s PASS）行为一致 → needsProd 保持 false。
 */
