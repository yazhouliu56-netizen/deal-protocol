/**
 * E2E 本地测试数据清理（Phase 2.1）
 * 作用：按外键子→父顺序删除受控测试数据，覆盖 evidence_log/credit_events/admin_tasks 等
 *       旧脚本遗漏的表；提供单次运行清理（按时间窗+受控标题）与全局清理（仅测试账号残留）。
 * 安全边界：
 *   - 只处理本地测试库的受控测试数据：测试账号（@oto.test / @e2e.local）与受控标题/时间窗；
 *   - 保留 3 个种子账号、platform_config/ammo_templates/category_configs/custom_dim_floors/
 *     compliance_profiles 等种子配置，以及种子 provider_wallets / provider_categories；
 *   - 不打印任何密钥或 token；
 *   - 幂等：可重复执行，二次执行删除数应为 0 且错误/残留为 0。
 * 用法（全局清理）：node scripts/e2e-db-cleanup.mjs [--dry-run] [--json]
 * 回滚：本脚本只删除测试产生的数据，不修改表结构；种子快照在清理前后恢复。
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

export const SEED_EMAILS = [
  "demander.local@oto.test",
  "provider.local@oto.test",
  "admin.local@oto.test",
];
export const SEED_IDS = {
  A: "c1aaa851-a795-4575-8dfc-f0ed45261ba1",
  B: "598edc99-2a5e-4c08-bb75-0ccb00a82737",
  C: "3cf05fec-ffd6-45e4-af54-b9e2e77ecc3f",
};
export const SEED_ID_LIST = Object.values(SEED_IDS);
const CANONICAL_B_CATEGORIES = new Set(["家政保洁", "家电维修"]);

const GLOBAL_EMPTY_TABLES = [
  "admin_tasks",
  "ai_action_logs",
  "bandit_stats",
  "compliance_audit_logs",
  "contract_addendums",
  "contract_events",
  "contract_messages",
  "contract_participants",
  "contract_reviews",
  "contracts",
  "credit_events",
  "credit_records",
  "demand_customizations",
  "demand_publish_deposits",
  "demand_quotes",
  "demands",
  "developer_profiles",
  "disputes",
  "emergency_contacts",
  "evidence_log",
  "family_review_tokens",
  "favorite_providers",
  "finance_transactions",
  "guard_breadcrumbs",
  "guarantee_links",
  "insurance_pool",
  "jury_votes",
  "live_usage_quotas",
  "llm_logs",
  "maintenance_reminders",
  "metric_events",
  "milestone_amendments",
  "milestone_schedules",
  "notifications",
  "order_disputes",
  "order_reviews",
  "order_seats",
  "order_state_logs",
  "orders",
  "payments",
  "precedents",
  "pricing_configs",
  "protocols",
  "provider_payout_accounts",
  "provider_qualifications",
  "push_subscriptions",
  "rate_limit_buckets",
  "recurring_plans",
  "review_appeals",
  "review_display_batches",
  "safety_shares",
  "satisfaction_holds",
  "sms_verification_codes",
  "split_records",
  "team_requests",
  "transactions",
  "user_blocks",
  "user_memberships",
  "user_saved_addresses",
  "user_vouchers",
  "wallet_logs",
  "warranty_claims",
  "withdrawal_requests",
];

const RUN_TIMESTAMP_TABLES = [
  "admin_tasks",
  "ai_action_logs",
  "compliance_audit_logs",
  "contract_addendums",
  "contract_events",
  "contract_messages",
  "contract_participants",
  "contract_reviews",
  "contracts",
  "credit_events",
  "demand_customizations",
  "demand_publish_deposits",
  "demand_quotes",
  "demands",
  "disputes",
  "emergency_contacts",
  "evidence_log",
  "family_review_tokens",
  "favorite_providers",
  "guard_breadcrumbs",
  "insurance_pool",
  "jury_votes",
  "llm_logs",
  "metric_events",
  "milestone_amendments",
  "milestone_schedules",
  "notifications",
  "order_disputes",
  "order_reviews",
  "payments",
  "protocols",
  "provider_payout_accounts",
  "provider_qualifications",
  "push_subscriptions",
  "recurring_plans",
  "review_appeals",
  "review_display_batches",
  "safety_shares",
  "satisfaction_holds",
  "sms_verification_codes",
  "split_records",
  "team_requests",
  "transactions",
  "user_blocks",
  "user_saved_addresses",
  "user_vouchers",
  "wallet_logs",
  "warranty_claims",
  "withdrawal_requests",
];

export function isTestEmail(email) {
  const e = String(email ?? "").toLowerCase();
  return (
    e.endsWith("@oto.test") ||
    e.endsWith("@e2e.local") ||
    e.endsWith("@e2e.test") ||
    e.startsWith("batch11-") ||
    e.startsWith("batch19c-") ||
    e.startsWith("module1reg") ||
    e.startsWith("e2e-provider")
  );
}

export function loadLocalEnv(cwd = process.cwd()) {
  const out = {};
  for (const name of [".env", ".env.local"]) {
    const p = `${cwd}/${name}`;
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return out;
}

export function createServiceClient(env) {
  if (!env?.NEXT_PUBLIC_SUPABASE_URL || !env?.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
}

function chunks(arr, size = 60) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function uniq(arr) {
  return [...new Set(arr.filter(Boolean).map(String))];
}

const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v ?? ""));

export async function listAuthUsers(svc) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await svc.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    const users = data?.users ?? [];
    out.push(...users);
    if (users.length < 1000) break;
  }
  return out;
}

/**
 * 抓取 3 个种子账号的可变快照（测试会改档案/钱包/类目/会员），finally 中恢复。
 */
export async function captureSeedSnapshots(svc) {
  const snap = { profiles: [], users: [], wallets: [], categories: [], memberships: [] };
  const grab = async (table, col, extra = (q) => q) => {
    let q = svc.from(table).select("*").in(col, SEED_ID_LIST);
    q = extra(q);
    const { data, error } = await q;
    if (error) throw new Error(`capture ${table}: ${error.message}`);
    return data ?? [];
  };
  snap.profiles = await grab("profiles", "id");
  snap.users = await grab("users", "id");
  snap.wallets = await grab("provider_wallets", "provider_id");
  snap.categories = await grab("provider_categories", "user_id");
  snap.memberships = await grab("user_memberships", "user_id");
  return snap;
}

async function restoreSeedSnapshots(svc, snap, recordError, { canonicalCategories = false } = {}) {
  if (!snap) return;
  try {
    const cats = canonicalCategories
      ? (snap.categories ?? []).filter(
          (r) => r.user_id === SEED_IDS.B && CANONICAL_B_CATEGORIES.has(r.category),
        )
      : (snap.categories ?? []);
    // provider_categories：先删种子账号名下全量，再按快照插回（几何字段以 EWKB/WKT 文本原样回写）
    const { error: dcErr } = await svc
      .from("provider_categories")
      .delete()
      .in("user_id", SEED_ID_LIST);
    if (dcErr) recordError(`restore provider_categories(delete): ${dcErr.message}`);
    if (cats.length) {
      const { error: icErr } = await svc.from("provider_categories").insert(cats);
      if (icErr) recordError(`restore provider_categories(insert): ${icErr.message}`);
    }
    // provider_wallets
    const { error: dwErr } = await svc
      .from("provider_wallets")
      .delete()
      .in("provider_id", SEED_ID_LIST);
    if (dwErr) recordError(`restore provider_wallets(delete): ${dwErr.message}`);
    if ((snap.wallets ?? []).length) {
      const { error: iwErr } = await svc.from("provider_wallets").insert(snap.wallets);
      if (iwErr) recordError(`restore provider_wallets(insert): ${iwErr.message}`);
    }
    // user_memberships（会员是测试期产生数据；全局清理不恢复，保持 0 残留）
    if (!canonicalCategories) {
      const { error: dmErr } = await svc
        .from("user_memberships")
        .delete()
        .in("user_id", SEED_ID_LIST);
      if (dmErr) recordError(`restore user_memberships(delete): ${dmErr.message}`);
      if ((snap.memberships ?? []).length) {
        const { error: imErr } = await svc.from("user_memberships").insert(snap.memberships);
        if (imErr) recordError(`restore user_memberships(insert): ${imErr.message}`);
      }
    }
    // profiles / public.users 镜像整行恢复
    for (const row of snap.profiles ?? []) {
      const { error } = await svc.from("profiles").update(row).eq("id", row.id);
      if (error) recordError(`restore profiles(${row.id}): ${error.message}`);
    }
    for (const row of snap.users ?? []) {
      const { error } = await svc.from("users").update(row).eq("id", row.id);
      if (error) recordError(`restore users(${row.id}): ${error.message}`);
    }
  } catch (e) {
    recordError(`restoreSeedSnapshots: ${String(e?.message ?? e)}`);
  }
}

function makeCtx(svc, dryRun) {
  const errors = [];
  const deleted = {};
  const deletedRows = {};
  const pushError = (msg) => {
    if (errors.length < 80) errors.push(String(msg).slice(0, 300));
  };
  const runDelete = async (table, apply, label = table) => {
    if (dryRun) return 0;
    let q = svc.from(table).delete({ count: "exact" });
    q = apply(q);
    const { error, count } = await q;
    if (error) {
      pushError(`${label}: ${error.message}`);
      return 0;
    }
    const n = Number(count ?? 0);
    deleted[table] = (deleted[table] ?? 0) + n;
    if (n > 0) deletedRows[table] = (deletedRows[table] ?? 0) + n;
    return n;
  };
  return { errors, deleted, deletedRows, pushError, runDelete };
}

const hasCreatedAt = (table) =>
  ![
    "bandit_stats",
    "credit_records",
    "custom_dim_floors",
    "developer_profiles",
    "live_usage_quotas",
    "maintenance_reminders",
    "order_seats",
    "order_state_logs",
    "p2p_broadcast",
    "platform_config",
    "provider_categories",
    "provider_wallets",
    "rate_limit_buckets",
    "spatial_ref_sys",
  ].includes(table);

/**
 * 按子→父顺序清理一次运行（run）或全局（global）测试数据。
 * options: { mode: "run"|"global", startedAt, titlePrefixes, snapshots, extraEmails, dryRun, svc? }
 */
export async function cleanupE2EData(svc, options = {}) {
  const mode = options.mode ?? "run";
  const dryRun = !!options.dryRun;
  const startedAt = options.startedAt ?? new Date().toISOString();
  const startedMs = Date.parse(startedAt);
  const titlePrefixes = (options.titlePrefixes ?? []).filter(Boolean);
  const extraEmails = new Set((options.extraEmails ?? []).filter(Boolean).map((s) => String(s).toLowerCase()));
  const ctx = makeCtx(svc, dryRun);
  const { errors, deletedRows, pushError, runDelete } = ctx;
  const countDeleted = () =>
    Object.values(deletedRows).reduce((a, b) => a + b, 0);

  // ── 0. 识别受控测试账号 ──
  let authUsers = [];
  try {
    authUsers = await listAuthUsers(svc);
  } catch (e) {
    pushError(`listAuthUsers: ${String(e?.message ?? e)}`);
  }
  const seedSet = new Set(SEED_EMAILS);
  const dynamicUsers = authUsers.filter((u) => {
    const email = String(u.email ?? "").toLowerCase();
    if (!email || seedSet.has(email)) return false;
    if (!isTestEmail(email) && !extraEmails.has(email)) return false;
    if (mode === "global") return true;
    return (
      extraEmails.has(email) ||
      (Number.isFinite(Date.parse(u.created_at)) && Date.parse(u.created_at) >= startedMs - 1500)
    );
  });
  const dynamicIds = dynamicUsers.map((u) => u.id);
  const dynamicEmails = dynamicUsers.map((u) => String(u.email ?? "").toLowerCase());
  const seedProfileIds = (
    await Promise.all(
      SEED_EMAILS.map(async (email) => {
        const found = authUsers.find((u) => String(u.email ?? "").toLowerCase() === email);
        return found?.id ?? null;
      }),
    )
  ).filter(Boolean);
  const seedIds = uniq([...SEED_ID_LIST, ...seedProfileIds]);

  const selectIds = async (table, build) => {
    try {
      let q = svc.from(table).select("id");
      q = build(q);
      const { data, error } = await q;
      if (error) {
        pushError(`select ${table}: ${error.message}`);
        return [];
      }
      return (data ?? []).map((r) => r.id).filter(Boolean);
    } catch (e) {
      pushError(`select ${table}: ${String(e?.message ?? e)}`);
      return [];
    }
  };

  // ── 1. 收集根实体 ID（demands → contracts → protocols → evidence/reviews 等）──
  let demandIds = [];
  let contractIds = [];
  let protocolIds = [];
  let evidenceIds = [];
  let reviewIds = [];
  let orderDisputeIds = [];
  let orderIds = [];

  if (mode === "global") {
    demandIds = await selectIds("demands", (q) => q);
    contractIds = await selectIds("contracts", (q) => q);
    protocolIds = await selectIds("protocols", (q) => q);
    evidenceIds = await selectIds("evidence_log", (q) => q);
    reviewIds = await selectIds("order_reviews", (q) => q);
    orderDisputeIds = await selectIds("order_disputes", (q) => q);
    orderIds = ["__all__"];
  } else {
    const demandSet = new Set();
    for (const d of await selectIds("demands", (q) => q.gte("created_at", startedAt))) demandSet.add(d);
    for (const prefix of titlePrefixes) {
      const like = prefix.endsWith("%") ? prefix : `${prefix}%`;
      for (const id of await selectIds("demands", (q) => q.like("title", like))) demandSet.add(id);
    }
    if (dynamicIds.length) {
      for (const id of await selectIds("demands", (q) => q.in("demander_id", dynamicIds))) demandSet.add(id);
    }
    demandIds = [...demandSet];
    const contractSet = new Set();
    for (const id of await selectIds("contracts", (q) => q.gte("created_at", startedAt))) contractSet.add(id);
    for (const cid of demandIds) {
      for (const id of await selectIds("contracts", (q) => q.eq("demand_id", cid))) contractSet.add(id);
    }
    contractIds = [...contractSet];
    const protocolSet = new Set();
    for (const id of await selectIds("protocols", (q) => q.gte("created_at", startedAt))) protocolSet.add(id);
    if (demandIds.length) {
      for (const ch of chunks(demandIds)) {
        const { data } = await svc.from("demands").select("protocol_id").in("id", ch);
        for (const r of data ?? []) if (r.protocol_id) protocolSet.add(r.protocol_id);
      }
    }
    for (const cid of contractIds) {
      const { data } = await svc.from("contracts").select("protocol_id").eq("id", cid).maybeSingle();
      if (data?.protocol_id) protocolSet.add(data.protocol_id);
    }
    protocolIds = [...protocolSet];
    const evSet = new Set();
    for (const id of await selectIds("evidence_log", (q) => q.gte("created_at", startedAt))) evSet.add(id);
    for (const ch of chunks(protocolIds)) {
      const { data } = await svc.from("evidence_log").select("id").in("protocol_id", ch);
      for (const r of data ?? []) evSet.add(r.id);
    }
    evidenceIds = [...evSet];
    const revSet = new Set();
    for (const id of await selectIds("order_reviews", (q) => q.gte("created_at", startedAt))) revSet.add(id);
    for (const ch of chunks(contractIds)) {
      const { data } = await svc.from("order_reviews").select("id").in("contract_id", ch);
      for (const r of data ?? []) revSet.add(r.id);
    }
    for (const ch of chunks(demandIds)) {
      const { data } = await svc.from("order_reviews").select("id").in("order_id", ch);
      for (const r of data ?? []) revSet.add(r.id);
    }
    reviewIds = [...revSet];
    const odSet = new Set();
    for (const id of await selectIds("order_disputes", (q) => q.gte("created_at", startedAt))) odSet.add(id);
    for (const ch of chunks(demandIds)) {
      const { data } = await svc.from("order_disputes").select("id").in("order_id", ch);
      for (const r of data ?? []) odSet.add(r.id);
    }
    orderDisputeIds = [...odSet];
    orderIds = await selectIds("orders", (q) => q.gte("created_at", startedAt));
  }

  // 删除辅助：ids 分块 IN 删除
  // demands.protocol_id 可能存模板 slug（如 protocol_housekeeping），非 UUID 会毒化后续 UUID 列删除，统一过滤
  protocolIds = protocolIds.filter(isUuid);
  const delIds = async (table, col, ids) => {
    const uniqIds = uniq(ids);
    if (!uniqIds.length) return;
    for (const ch of chunks(uniqIds)) {
      await runDelete(table, (q) => q.in(col, ch));
    }
  };
  const delGte = async (table, col, iso) => {
    if (dryRun) return;
    await runDelete(table, (q) => q.gte(col, iso));
  };
  const delAll = async (table, keyCol = "id") => {
    if (dryRun) return;
    await runDelete(table, (q) => q.not(keyCol, "is", null));
  };

  // ── 2. 叶子表清理（按外键顺序）──
  // credit_events → evidence_log（NO ACTION）
  if (mode === "global") {
    await delAll("credit_events");
  } else {
    await delGte("credit_events", "created_at", startedAt);
    await delIds("credit_events", "protocol_id", protocolIds);
    await delIds("credit_events", "evidence_id", evidenceIds);
    await delIds("credit_events", "user_id", dynamicIds);
  }

  // jury_votes → order_disputes
  if (mode === "global") await delAll("jury_votes");
  else await delIds("jury_votes", "dispute_id", orderDisputeIds);
  if (mode === "global") await delAll("order_disputes");
  else {
    await delGte("order_disputes", "created_at", startedAt);
    await delIds("order_disputes", "order_id", demandIds);
  }

  // review_appeals → order_reviews
  if (mode === "global") await delAll("review_appeals");
  else {
    await delGte("review_appeals", "created_at", startedAt);
    await delIds("review_appeals", "review_id", reviewIds);
  }
  if (mode === "global") await delAll("order_reviews");
  else {
    await delGte("order_reviews", "created_at", startedAt);
    await delIds("order_reviews", "contract_id", contractIds);
    await delIds("order_reviews", "order_id", demandIds);
  }
  if (mode === "global") await delAll("review_display_batches");
  else await delGte("review_display_batches", "created_at", startedAt);

  // user_vouchers（used_contract_id）
  if (mode === "global") await delAll("user_vouchers");
  else {
    await delGte("user_vouchers", "created_at", startedAt);
    await delIds("user_vouchers", "used_contract_id", contractIds);
    await delIds("user_vouchers", "user_id", dynamicIds);
  }

  // 交易 / 支付 / 分账 / 钱包流水（合同子表）
  if (mode === "global") await delAll("transactions");
  else {
    await delGte("transactions", "created_at", startedAt);
    await delIds("transactions", "contract_id", contractIds);
  }
  if (mode === "global") await delAll("wallet_logs");
  else {
    await delGte("wallet_logs", "created_at", startedAt);
    await delIds("wallet_logs", "order_id", contractIds);
    await delIds("wallet_logs", "provider_id", dynamicIds);
  }
  if (mode === "global") await delAll("split_records");
  else {
    await delGte("split_records", "created_at", startedAt);
    const contractTextIds = uniq(contractIds);
    if (contractTextIds.length) {
      for (const ch of chunks(contractTextIds)) {
        await runDelete("split_records", (q) => q.in("order_no", ch));
      }
    }
  }
  if (mode === "global") await delAll("payments");
  else {
    await delGte("payments", "created_at", startedAt);
    await delIds("payments", "contract_id", contractIds);
  }
  if (mode === "global") await delAll("safety_shares", "token");
  else {
    await delGte("safety_shares", "created_at", startedAt);
    await delIds("safety_shares", "contract_id", contractIds);
  }
  if (mode === "global") await delAll("satisfaction_holds");
  else {
    await delGte("satisfaction_holds", "created_at", startedAt);
    const st = uniq(contractIds);
    if (st.length) for (const ch of chunks(st)) await runDelete("satisfaction_holds", (q) => q.in("contract_id", ch));
  }

  // 合同子表（contract_id）
  for (const table of [
    "contract_addendums",
    "contract_messages",
    "contract_participants",
    "contract_reviews",
    "family_review_tokens",
    "insurance_pool",
    "maintenance_reminders",
    "milestone_amendments",
    "milestone_schedules",
    "warranty_claims",
  ]) {
    if (mode === "global") {
      await delAll(table);
      continue;
    }
    if (hasCreatedAt(table)) await delGte(table, "created_at", startedAt);
    await delIds(table, "contract_id", contractIds);
    if (table === "contract_participants") {
      await delIds(table, "demand_id", demandIds);
      await delIds(table, "user_id", dynamicIds);
    }
    if (table === "insurance_pool") await delIds(table, "protocol_id", protocolIds);
    if (table === "contract_messages") await delIds(table, "sender_id", dynamicIds);
  }

  // contract_events / disputes / ai_action_logs / admin_tasks / team_requests
  if (mode === "global") await delAll("contract_events");
  else {
    await delGte("contract_events", "created_at", startedAt);
    await delIds("contract_events", "contract_id", contractIds);
  }
  if (mode === "global") await delAll("disputes");
  else {
    await delGte("disputes", "created_at", startedAt);
    const ct = uniq(contractIds);
    const pt = uniq(protocolIds);
    if (ct.length) for (const ch of chunks(ct)) await runDelete("disputes", (q) => q.in("contract_id", ch));
    if (pt.length) for (const ch of chunks(pt)) await runDelete("disputes", (q) => q.in("protocol_id", ch));
  }
  if (mode === "global") await delAll("ai_action_logs");
  else {
    await delGte("ai_action_logs", "created_at", startedAt);
    await delIds("ai_action_logs", "contract_id", contractIds);
    await delIds("ai_action_logs", "demand_id", demandIds);
    await delIds("ai_action_logs", "actor_user_id", dynamicIds);
    // 全站重整第6批加固：pricing_estimate 等留痕 actor 为种子用户（不在 dynamic 集）、
    // contract/demand 为空，异常中止后跨轮必漏删（residue 复利根因）——种子用户补删；
    // 无主行（actor/contract/demand 三键皆空，如 interpret）同样无键可依，一并按三空补删。
    await delIds("ai_action_logs", "actor_user_id", seedIds);
    await runDelete("ai_action_logs", (q) => q.is("actor_user_id", null).is("contract_id", null).is("demand_id", null));
  }
  if (mode === "global") await delAll("admin_tasks");
  else {
    await delGte("admin_tasks", "created_at", startedAt);
    await delIds("admin_tasks", "protocol_id", protocolIds);
  }
  if (mode === "global") await delAll("team_requests");
  else {
    await delGte("team_requests", "created_at", startedAt);
    await delIds("team_requests", "parent_protocol_id", protocolIds);
    await delIds("team_requests", "leader_id", dynamicIds);
    await delIds("team_requests", "member_id", dynamicIds);
  }

  // evidence_log（须在 credit_events 之后、protocols/public.users 之前）
  if (mode === "global") await delAll("evidence_log");
  else {
    await delGte("evidence_log", "created_at", startedAt);
    await delIds("evidence_log", "protocol_id", protocolIds);
    await delIds("evidence_log", "captured_by", dynamicIds);
  }

  // 需求子表
  for (const table of ["demand_customizations", "demand_quotes", "guard_breadcrumbs", "demand_publish_deposits"]) {
    if (mode === "global") {
      await delAll(table);
      continue;
    }
    await delGte(table, "created_at", startedAt);
    await delIds(table, "demand_id", demandIds);
    if (table === "demand_publish_deposits") await delIds(table, "user_id", dynamicIds);
    if (table === "demand_quotes") await delIds(table, "provider_id", dynamicIds);
  }
  if (mode === "global") await delAll("recurring_plans");
  else {
    await delGte("recurring_plans", "created_at", startedAt);
    await delIds("recurring_plans", "source_demand_id", demandIds);
    await delIds("recurring_plans", "last_contract_id", contractIds);
  }

  // 订单子表（orders/order_seats/order_state_logs）
  if (mode === "global" || orderIds.length) {
    const orderNos = [];
    if (mode !== "global" && orderIds.length) {
      for (const ch of chunks(orderIds)) {
        const { data } = await svc.from("orders").select("order_no").in("id", ch);
        for (const r of data ?? []) if (r.order_no) orderNos.push(r.order_no);
      }
    }
    if (mode === "global") {
      await delAll("order_state_logs", "order_no");
      await delAll("order_seats", "order_no");
      await delAll("orders", "id");
    } else {
      await delIds("order_state_logs", "order_no", orderNos);
      await delIds("order_seats", "order_no", orderNos);
      await delIds("orders", "id", orderIds);
    }
  }

  // 批20：佣金账本须在 contracts 前删（合同 FK）；家庭/组织父行级联子行
  // 批21：绩效发放行（无合同 FK）须显式删，否则周结唯一键跨轮残留；其余批21子表随合同级联
  if (mode === "global") {
    await delAll("commission_ledger_entries");
    await delAll("perf_payouts");
    await delAll("account_groups");
    await delAll("partner_organizations");
  } else {
    await delGte("commission_ledger_entries", "created_at", startedAt);
    await delIds("commission_ledger_entries", "contract_id", contractIds);
    await delGte("perf_payouts", "created_at", startedAt);
    await delGte("partner_members", "created_at", startedAt);
    await delGte("household_fixed_providers", "created_at", startedAt);
    await delGte("group_members", "joined_at", startedAt);
    await delGte("partner_organizations", "created_at", startedAt);
    await delGte("account_groups", "created_at", startedAt);
  }

  // contracts → demands → protocols（外键 RESTRICT / NO ACTION 顺序）
  if (mode === "global") await delAll("contracts");
  else {
    await delGte("contracts", "created_at", startedAt);
    await delIds("contracts", "id", contractIds);
  }
  if (mode === "global") await delAll("demands");
  else {
    await delGte("demands", "created_at", startedAt);
    await delIds("demands", "id", demandIds);
  }
  if (mode === "global") await delAll("protocols");
  else {
    await delGte("protocols", "created_at", startedAt);
    await delIds("protocols", "id", protocolIds);
  }

  // 用户侧行为/通知/审计
  if (mode === "global") {
    await delAll("notifications");
  } else {
    await delGte("notifications", "created_at", startedAt);
  }
  for (const table of ["favorite_providers", "user_blocks", "emergency_contacts", "user_saved_addresses", "push_subscriptions"]) {
    if (mode === "global") {
      await delAll(table);
    } else {
      await delGte(table, "created_at", startedAt);
      if (table !== "user_blocks") await delIds(table, "user_id", dynamicIds);
      if (table === "favorite_providers") await delIds(table, "provider_id", dynamicIds);
      if (table === "user_blocks") {
        await delIds(table, "blocker_id", dynamicIds);
        await delIds(table, "blocked_id", dynamicIds);
      }
    }
  }
  if (mode === "global") await delAll("compliance_audit_logs");
  else await delGte("compliance_audit_logs", "created_at", startedAt);
  if (mode === "global") await delAll("metric_events");
  else await delGte("metric_events", "created_at", startedAt);
  if (mode === "global") await delAll("sms_verification_codes", "phone");
  else await delGte("sms_verification_codes", "created_at", startedAt);
  if (mode === "global") await delAll("llm_logs");
  else await delGte("llm_logs", "created_at", startedAt);
  if (mode === "global") await delAll("finance_transactions");
  else await delGte("finance_transactions", "created_at", startedAt);

  // 限流桶：本地测试流量产生的瞬态桶；run 清窗口命中 + 动态邮箱键，global 清全量
  if (mode === "global") {
    await delAll("rate_limit_buckets", "bucket_key");
  } else {
    await delGte("rate_limit_buckets", "reset_at", startedAt);
    await delGte("rate_limit_buckets", "window_start", startedAt);
    for (const email of dynamicEmails) {
      await runDelete("rate_limit_buckets", (q) => q.like("bucket_key", `%${email}%`));
    }
    for (const uid of dynamicIds) {
      await runDelete("rate_limit_buckets", (q) => q.like("bucket_key", `%${uid}%`));
    }
  }

  // live_usage_quotas（无 created_at，updated_at 判断）
  if (mode === "global") await delAll("live_usage_quotas", "user_id");
  else {
    await delGte("live_usage_quotas", "updated_at", startedAt);
    await delIds("live_usage_quotas", "user_id", dynamicIds);
  }

  // 动态账号附属表（无 created_at 或可能早于时间窗）
  if (dynamicIds.length) {
    await delIds("provider_categories", "user_id", dynamicIds);
    await delIds("provider_wallets", "provider_id", dynamicIds);
    await delIds("provider_payout_accounts", "provider_id", dynamicIds);
    await delIds("withdrawal_requests", "provider_id", dynamicIds);
    await delIds("provider_qualifications", "user_id", dynamicIds);
    await delIds("developer_profiles", "id", dynamicIds);
    await delIds("credit_records", "user_id", dynamicIds);
    await delIds("bandit_stats", "provider_id", dynamicIds);
    await delIds("recurring_plans", "customer_id", dynamicIds);
    await delIds("recurring_plans", "provider_id", dynamicIds);
    await delIds("notifications", "user_id", dynamicIds);
    await delIds("user_memberships", "user_id", dynamicIds);
    await delIds("user_vouchers", "user_id", dynamicIds);
    await delIds("user_saved_addresses", "user_id", dynamicIds);
    await delIds("emergency_contacts", "user_id", dynamicIds);
    await delIds("favorite_providers", "user_id", dynamicIds);
    await delIds("favorite_providers", "provider_id", dynamicIds);
    await delIds("user_blocks", "blocker_id", dynamicIds);
    await delIds("user_blocks", "blocked_id", dynamicIds);
    await delIds("push_subscriptions", "user_id", dynamicIds);
    await delIds("live_usage_quotas", "user_id", dynamicIds);
  }
  // 运行期测试创建的其他无时间/边界行
  if (mode !== "global") {
    await delIds("provider_payout_accounts", "provider_id", seedIds);
    await delIds("withdrawal_requests", "provider_id", seedIds);
    await delIds("user_memberships", "user_id", dynamicIds);
  }

  // 全局清理时：种子账号的自建类目（超出标准 2 个）与孤儿钱包清理
  if (mode === "global") {
    await delAll("p2p_broadcast", "id");
    await delAll("user_memberships");
  } else {
    await delIds("user_memberships", "user_id", dynamicIds);
  }
  if (mode === "global") {
    await runDelete("provider_categories", (q) => q.not("user_id", "in", `(${SEED_ID_LIST.join(",")})`));
    await runDelete("provider_wallets", (q) => q.not("provider_id", "in", `(${SEED_ID_LIST.join(",")})`));
    await runDelete("provider_payout_accounts", (q) => q.not("provider_id", "is", null));
    await runDelete("withdrawal_requests", (q) => q.not("provider_id", "is", null));
    await runDelete("provider_qualifications", (q) => q.not("user_id", "is", null));
    await runDelete("credit_records", (q) => q.not("user_id", "is", null));
    await runDelete("bandit_stats", (q) => q.not("provider_id", "is", null));
    await runDelete("precedents", (q) => q.not("id", "is", null));
  } else {
    await delGte("precedents", "created_at", startedAt);
    await delIds("precedents", "created_by", dynamicIds);
  }

  // 公开 users 镜像（父表被 protocols/evidence_log/provider_categories 等引用，最后删）
  if (dynamicIds.length) {
    await delIds("users", "id", dynamicIds);
  }
  if (mode === "global") {
    // 删除无 auth 对应行的孤儿 public.users（例如 447956f3-...）
    try {
      const { data: pubUsers, error } = await svc.from("users").select("id");
      if (error) pushError(`select users: ${error.message}`);
      else {
        const remainingAuthIds = new Set(
          authUsers.filter((u) => !dynamicIds.includes(u.id)).map((u) => u.id),
        );
        const orphans = (pubUsers ?? [])
          .map((r) => r.id)
          .filter((id) => !remainingAuthIds.has(id) && !seedIds.includes(id));
        await delIds("users", "id", orphans);
      }
    } catch (e) {
      pushError(`orphan users: ${String(e?.message ?? e)}`);
    }
  }

  // profiles 自引用先断开，再删动态档案
  if (dynamicIds.length) {
    try {
      if (!dryRun) {
        for (const col of ["referrer_id", "verification_reviewed_by"]) {
          for (const ch of chunks(dynamicIds)) {
            await svc.from("profiles").update({ [col]: null }).in("id", ch);
          }
        }
      }
    } catch (e) {
      pushError(`profiles self-ref: ${String(e?.message ?? e)}`);
    }
    await delIds("profiles", "id", dynamicIds);
  }

  // auth.users 动态测试号（最后删，contracts/demands FK 已清）
  if (dynamicIds.length && !dryRun) {
    for (const u of dynamicUsers) {
      const { error } = await svc.auth.admin.deleteUser(u.id);
      if (error && !/not found|does not exist/i.test(error.message)) {
        pushError(`auth.deleteUser(${u.email}): ${error.message}`);
      } else if (!error) {
        deletedRows["auth.users"] = (deletedRows["auth.users"] ?? 0) + 1;
      }
    }
  }

  // ── 3. 恢复种子快照 ──
  if (!dryRun && options.snapshots) {
    // partial 模式仅恢复种子行（不删除本次清理后的 set 之外内容）
    await restoreSeedSnapshots(svc, options.snapshots, pushError, {
      canonicalCategories: mode === "global",
    });
  }

  // ── 4. 残留审计 ──
  const residue = {};
  const countTable = async (table, build) => {
    try {
      let q = svc.from(table).select("*", { count: "exact", head: true });
      q = build(q);
      const { count, error } = await q;
      if (error) {
        pushError(`audit ${table}: ${error.message}`);
        return -1;
      }
      return Number(count ?? 0);
    } catch (e) {
      pushError(`audit ${table}: ${String(e?.message ?? e)}`);
      return -1;
    }
  };

  if (mode === "global") {
    for (const table of GLOBAL_EMPTY_TABLES) {
      const n = await countTable(table, (q) => q.limit(1));
      if (n !== 0) residue[table] = n;
    }
    const nonSeedProfiles = await countTable("profiles", (q) =>
      q.not("id", "in", `(${seedIds.join(",")})`),
    );
    if (nonSeedProfiles !== 0) residue["profiles:nonSeed"] = nonSeedProfiles;
    const nonSeedPublicUsers = await countTable("users", (q) =>
      q.not("id", "in", `(${seedIds.join(",")})`),
    );
    if (nonSeedPublicUsers !== 0) residue["users:nonSeed"] = nonSeedPublicUsers;
    const nonSeedWallets = await countTable("provider_wallets", (q) =>
      q.not("provider_id", "in", `(${SEED_ID_LIST.join(",")})`),
    );
    if (nonSeedWallets !== 0) residue["provider_wallets:nonSeed"] = nonSeedWallets;
    const nonSeedCats = await countTable("provider_categories", (q) =>
      q.not("user_id", "in", `(${SEED_ID_LIST.join(",")})`),
    );
    if (nonSeedCats !== 0) residue["provider_categories:nonSeed"] = nonSeedCats;
    const bCats = await svc
      .from("provider_categories")
      .select("category")
      .eq("user_id", SEED_ID_S_B);
    const badBCats = (bCats.data ?? []).filter((r) => !CANONICAL_B_CATEGORIES.has(r.category));
    if (badBCats.length) residue["provider_categories:B:extra"] = badBCats.length;
    const seedWallets = await svc
      .from("provider_wallets")
      .select("provider_id,balance")
      .in("provider_id", SEED_ID_LIST);
    if ((seedWallets.data ?? []).length !== 3) residue["provider_wallets:seedCount"] = (seedWallets.data ?? []).length;
    const liveAuth = dryRun ? authUsers : await listAuthUsers(svc).catch(() => []);
    const liveNonSeedTestAuth = liveAuth.filter(
      (u) => !seedSet.has(String(u.email ?? "").toLowerCase()) && isTestEmail(u.email),
    );
    if (liveNonSeedTestAuth.length) residue["auth.users:nonSeedTest"] = liveNonSeedTestAuth.length;
    // 配置保底未被误删
    for (const [table, min] of [
      ["platform_config", 1],
      ["category_configs", 1],
      ["ammo_templates", 1],
      ["custom_dim_floors", 1],
      ["compliance_profiles", 1],
    ]) {
      const n = await countTable(table, (q) => q.limit(1));
      if (n < min) residue[`${table}:preserved`] = n;
    }
  } else {
    for (const table of RUN_TIMESTAMP_TABLES) {
      const n = await countTable(table, (q) => q.gte("created_at", startedAt).limit(1));
      if (n !== 0) residue[`${table}:created`] = n;
    }
    for (const prefix of titlePrefixes) {
      const like = prefix.endsWith("%") ? prefix : `${prefix}%`;
      const n = await countTable("demands", (q) => q.like("title", like).limit(1));
      if (n !== 0) residue[`demands:title(${prefix})`] = n;
    }
    if (!dryRun) {
      const liveAuth = await listAuthUsers(svc).catch(() => []);
      const remainDynamic = liveAuth.filter((u) => dynamicIds.includes(u.id));
      if (remainDynamic.length) residue["auth.users:dynamic"] = remainDynamic.length;
    } else if (dynamicUsers.length) {
      residue["auth.users:dynamic(pending)"] = dynamicUsers.length;
    }
    // 残留按旧标题遗留的合同/协议/证据行
    if (demandIds.length) {
      const n = await countTable("contracts", (q) => q.in("demand_id", demandIds.slice(0, 50)).limit(1));
      if (n !== 0) residue["contracts:demandLinked"] = n;
    }
    if (protocolIds.length) {
      const n = await countTable("evidence_log", (q) => q.in("protocol_id", protocolIds.slice(0, 50)).limit(1));
      if (n !== 0) residue["evidence_log:protocolLinked"] = n;
    }
  }

  return {
    mode,
    dryRun,
    startedAt,
    deleted: ctx.deleted,
    deletedTotal: countDeleted(),
    dynamicUsers: dynamicUsers.map((u) => ({ id: u.id, email: u.email, created_at: u.created_at })),
    targetCounts: {
      demands: demandIds.length,
      contracts: contractIds.length,
      protocols: protocolIds.length,
      evidence: evidenceIds.length,
      reviews: reviewIds.length,
    },
    errors,
    residue,
    ok: errors.length === 0 && (dryRun || Object.keys(residue).length === 0),
  };
}

const SEED_ID_S_B = SEED_IDS.B;

export async function cleanupRunData(svc, opts) {
  return cleanupE2EData(svc, { ...opts, mode: "run" });
}

export async function cleanupGlobalTestData(svc, opts = {}) {
  const snapshots = opts.snapshots ?? (opts.dryRun ? null : await captureSeedSnapshots(svc));
  return cleanupE2EData(svc, { ...opts, mode: "global", snapshots });
}

// ── CLI：node scripts/e2e-db-cleanup.mjs [--dry-run] [--json] ──
async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const asJson = args.includes("--json");
  const env = loadLocalEnv(process.cwd());
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("[e2e-cleanup] SKIP: SUPABASE env 缺席（.env.local）");
    process.exit(0);
  }
  const svc = createServiceClient(env);
  const res = await cleanupGlobalTestData(svc, { dryRun });
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[e2e-cleanup] mode=${res.mode} dryRun=${res.dryRun} deletedRows=${res.deletedTotal} errors=${res.errors.length} residue=${Object.keys(res.residue).length}`,
    );
    if (Object.keys(res.deleted).length) {
      console.log("[e2e-cleanup] deleted=" + JSON.stringify(res.deleted));
    }
    if (res.errors.length) {
      for (const e of res.errors) console.log("CLEANUP_ERR " + e);
    }
    if (Object.keys(res.residue).length) {
      console.log("[e2e-cleanup] residue=" + JSON.stringify(res.residue));
    }
  }
  process.exit(res.ok ? 0 : 1);
}

const selfPath = path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
const invokedDirectly =
  !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === selfPath;
if (invokedDirectly) {
  main().catch((e) => {
    console.error("[e2e-cleanup] FATAL " + String(e?.stack ?? e).slice(0, 600));
    process.exit(1);
  });
}
