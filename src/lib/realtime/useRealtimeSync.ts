"use client";

import { useEffect, useRef } from "react";
import { getBrowserSupabase } from "@/lib/supabase-browser";

/**
 * 13B 统一Realtime同步基线：
 * - 订阅一组表的 postgres_changes（INSERT/UPDATE/DELETE），事件到达后防抖回调调用方刷新；
 * - 频道重连成功（SUBSCRIBED 且非首次）自动补拉一次；
 * - 切回前台（visibilitychange → visible）与网络恢复（online）时自动静默补拉；
 * 调用方以服务端时间戳游标做增量拉取即可无缝衔接（聊天面板 ?after= / 列表全量刷新均可）。
 */
export interface RealtimeSub {
  table: string;
  filter?: string;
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
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subsKey = subscriptions.map((s) => `${s.table}:${s.filter ?? ""}`).join("|");

  useEffect(() => {
    if (!enabled) return;
    const supabase = getBrowserSupabase();
    if (!supabase) return;

    const fire = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => onChangeRef.current(), 300);
    };

    let channel = supabase.channel(channelName);
    for (const sub of subsKey.split("|").filter(Boolean)) {
      const [table, filter] = sub.split("::");
      channel = channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table, ...(filter ? { filter } : {}) },
        fire,
      );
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
