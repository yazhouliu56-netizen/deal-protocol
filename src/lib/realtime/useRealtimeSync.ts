"use client";

import { useEffect, useRef } from "react";
import { getBrowserSupabase } from "@/lib/supabase-browser";

/**
 * 模块6 实时同步基线（修复 P0 死 Bug）：
 * - 订阅描述为结构化对象 { table, filter?, event? }，逐条原样绑定 postgres_changes；
 *   旧版用 `table:filter` 拼接后又以 `::` 解码，table 实际变成整串而恒不匹配事件——已废除该编码。
 * - event 可精确区分 INSERT/UPDATE/DELETE（缺省 "*"），避免标已读等 UPDATE 触发多余重载；
 * - 事件到达后 300ms 防抖回调；重连成功（非首次 SUBSCRIBED）、切回前台、网络恢复时补拉；
 * - 显式注入用户令牌（SSR cookie 会话下 realtime 默认可能以 anon 身份被 RLS 静默过滤）。
 */
export interface RealtimeSub {
  table: string;
  filter?: string;
  event?: "INSERT" | "UPDATE" | "DELETE" | "*";
}

export interface RealtimeBinding {
  event: "INSERT" | "UPDATE" | "DELETE" | "*";
  schema: "public";
  table: string;
  filter?: string;
}

/** 纯函数：把订阅描述原样转成绑定参数（单测可直接断言 table/filter/event 精确透传）。 */
export function realtimeBindings(subs: readonly RealtimeSub[]): RealtimeBinding[] {
  return subs.map((s) => ({
    event: s.event ?? "*",
    schema: "public" as const,
    table: s.table,
    ...(s.filter ? { filter: s.filter } : {}),
  }));
}

export function useRealtimeSync(opts: {
  channelName: string;
  subscriptions: RealtimeSub[];
  onChange: () => void;
  enabled?: boolean;
}): void {
  const { channelName, subscriptions, onChange, enabled = true } = opts;
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const subsRef = useRef(subscriptions);
  useEffect(() => {
    subsRef.current = subscriptions;
  });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 仅作 effect 依赖键（内容变化才重订阅），不再用于解码绑定参数。
  const subsKey = subscriptions
    .map((s) => `${s.event ?? "*"}|${s.table}|${s.filter ?? ""}`)
    .join(";");

  useEffect(() => {
    if (!enabled) return;
    const supabase = getBrowserSupabase();
    if (!supabase) return;

    const fire = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => onChangeRef.current(), 300);
    };

    let channel = supabase.channel(channelName);
    for (const binding of realtimeBindings(subsRef.current)) {
      channel = channel.on("postgres_changes", binding, fire);
    }

    // 显式注入用户令牌：SSR cookie 会话下 realtime 默认可能以 anon 身份订阅，
    // 导致 postgres_changes 被 RLS 静默过滤（本地实证：无令牌时事件不达）。
    void supabase.auth.getSession().then(({ data }) => {
      const tk = data.session?.access_token;
      if (tk) void supabase.realtime.setAuth(tk);
    }).catch(() => {});

    let everSubscribed = false;
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        if (everSubscribed) fire();
        everSubscribed = true;
      }
    });

    const onVisible = () => {
      if (document.visibilityState === "visible") fire();
    };
    const onOnline = () => fire();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      if (timerRef.current) clearTimeout(timerRef.current);
      void supabase.removeChannel(channel);
    };
  }, [channelName, enabled, subsKey]);
}
