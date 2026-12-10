/**
 * Supabase Realtime transport — cross-device shared broadcast space.
 *
 * Storage model: single row in `p2p_broadcast` (id=oto, state jsonb).
 *   CREATE TABLE public.p2p_broadcast (
 *     id text primary key,
 *     state jsonb not null,
 *     updated_at timestamptz default now()
 *   );
 *   alter table public.p2p_broadcast enable row level security;
 *   -- Phase0 F-01（20261210_p2p_anon_lockdown）：anon/authenticated 权限已全撤销、
 *   -- 放行策略已删，仅 service_role 可达。浏览器匿名通道读写被拒后自动降级本地
 *   -- 通道（单机演示不受影响）；跨设备同步待已鉴权通道重设计，禁回开 anon。
 *   -- Realtime must be enabled on the table in the dashboard (Realtime > tables).
 *
 * Reads are cached in memory (sync `read()` for zustand persist); the cache is
 * primed by an initial fetch and kept fresh by postgres_changes. Writes upsert
 * asynchronously; self-echoes are dropped via signature comparison.
 *
 * Degradation (宪法 #10 降级是设计的一部分 / 红线 5 确定性降级)：
 * 云端尚未建立 `p2p_broadcast` 表（PGRST205 / HTTP 404）时，本通道静默切换
 * 到本地通道（localStorage + storage 事件，见 createLocalTransport），
 * 全程不向控制台抛红：write/pull 的错误一律吞掉，仅触发一次降级迁移。
 */

import { createClient } from "@supabase/supabase-js";
import type { P2pTransport } from "./transport";
import { createLocalTransport, DEFAULT_P2P_NS } from "./transport";
import type { WaveBundle } from "@/types/wave-bundle";

const TABLE = "p2p_broadcast";

interface P2pErrorLike {
  code?: string;
  message?: string;
  status?: number;
  hint?: string;
}

/** 判定是否为「云端表/视图未建立」类错误（对齐 Supabase PostgrestError）。 */
function isMissingTable(err: P2pErrorLike | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "PGRST205") return true;
  // Phase0 F-01 锁定后 anon 读写被拒（42501/permission denied）同样走本地降级
  if (err.code === "42501") return true;
  if (err.status === 404) return true;
  const msg = (err.message ?? "") + " " + (err.hint ?? "");
  return (
    msg.includes("Could not find the table") ||
    msg.includes("permission denied") ||
    msg.includes("doesn't exist") ||
    msg.includes("does not exist") ||
    msg.includes("relation") ||
    msg.includes(TABLE)
  );
}

export function createSupabaseTransport(
  url: string,
  key: string,
  /** 命名空间 = 本通道专属行 id（默认「oto」与生产行字节兼容；E2E 注入专属行物理隔离）。 */
  ns: string = DEFAULT_P2P_NS
): P2pTransport {
  const ROW_ID = ns;
  // 8s 上限：云端不可达（墙/超时/域名解析挂起）时快速走失败路径 → degrade，
  // 避免 pull() 长时间悬挂导致「第一帧读空 → 降级迟迟不来」的窗口期（E2E flaky）。
  const client = createClient(url, key, {
    global: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(8_000) }),
    },
  });
  let cache: WaveBundle | null = null;
  let sig = "";
  const listeners = new Set<() => void>();
  // 降级分支与主通道同命名空间：云端不可达切本地时仍保持物理隔离。
  const localFallback = createLocalTransport(ns);
  let degraded = false;

  function notify(): void {
    listeners.forEach((cb) => cb());
  }

  /**
   * 静默降级迁移：云端表缺失（或无法联通）时切到本地通道。
   * 幂等（degraded 守卫）；迁移后 Realtime 订阅立即退订，杜绝后续 404 噪音。
   * 降级完成即刻 notify：读方（zustand persist rehydrate）在 cache 转移后
   * 立即重新拉取，杜绝「rehydrate 读空 → 降级后无人唤醒」的窗口期空态。
   */
  function degrade(): void {
    if (degraded) return;
    degraded = true;
    try {
      channel?.unsubscribe();
    } catch {
      // unsubscribe 失败可忽略（通道可能已断）
    }
    // 本地通道接盘：既有缓存数据转移，后续读写全走 localStorage
    cache = localFallback.read() ?? cache;
    localFallback.subscribe(notify);
    notify();
  }

  let channel: ReturnType<typeof client.channel> | null = null;

  async function pull(): Promise<void> {
    if (degraded) return;
    try {
      const { data, error } = await client
        .from(TABLE)
        .select("state")
        .eq("id", ROW_ID)
        .maybeSingle();
      if (error) {
        // 表缺失 → 确定性降级本地（留痕）；其它错误（RLS/网络）保缓存并留痕
        if (isMissingTable(error)) {
          console.warn("[p2p] boot-pull hit missing-table → degrade to local:", error.message ?? error);
          degrade();
        } else {
          console.warn("[p2p] boot-pull failed (cache kept):", error.message ?? error);
        }
        return;
      }
      if (!data) return;
      const s = JSON.stringify(data.state as WaveBundle);
      if (s === sig) return;
      sig = s;
      cache = data.state as WaveBundle;
      notify();
    } catch {
      // network offline — keep the cache
    }
  }

  // prime the cache (cross-device pull on boot)
  void pull();

  channel = client
    .channel("p2p-broadcast")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: TABLE,
        filter: `id=eq.${ROW_ID}`,
      },
      () => void pull()
    )
    .subscribe((status, err) => {
      // Realtime 订阅失败（如表未开 Realtime / 表不存在）→ 表缺失确定性降级本地；
      // 其它通道错误保留 supabase 通道（自动重试）。降级/异常必须留痕——
      // 静默吞错会让「跨端同步失效」成为不可诊断的暗故障（2026-08-25 教训）。
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn(
          `[p2p] realtime channel ${status}:`,
          err ? JSON.stringify(err).slice(0, 200) : "(no err detail)"
        );
        if (err && isMissingTable(err)) degrade();
      }
    });

  // 写串行队列（2026-08-25 statement_timeout 实证）：store 一次交互触发多次
  // set → 多个 write RPC 并发打同行锁 → 锁等待撞服务端 statement_timeout。
  // 端内串行化消除自竞争；跨端仍由行锁仲裁。失败单次重试后留痕降级。
  let writeQueue: Promise<void> = Promise.resolve();

  return {
    kind: "supabase",
    read: () => cache,
    write: (state) => {
      const s = JSON.stringify(state);
      if (s === sig) {
        cache = state;
        return;
      }
      sig = s;
      cache = state;
      notify();
      if (degraded) {
        localFallback.write(state);
        return;
      }
      const run = async (): Promise<void> => {
        const attempt = async (): Promise<boolean> => {
          const { error } = await client.rpc("p2p_merge_write", {
            p_id: ROW_ID,
            p_next: state,
          });
          if (!error) {
            return true;
          }
          if (isMissingTable(error)) {
            // 云端函数/表缺失：落本地并完成降级（幂等），此后再无云端写请求
            degrade();
            localFallback.write(state);
            return true;
          }
          throw error;
        };
        try {
          await attempt().catch(() => attempt()); // 单次重试（statement timeout 场景）
        } catch (err) {
          // 写入错误（RLS 拒绝 / 网络抖动 / 超时重试仍败）：留痕后保缓存（红线 5）。
          console.warn(
            "[p2p] cloud merge_write failed (state kept in cache):",
            err instanceof Error ? err.message : err
          );
        }
      };
      writeQueue = writeQueue.then(run, run);
    },
    subscribe: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}