"use client"

import React, { createContext, useContext, useState, useEffect, useCallback } from "react"
import { getBrowserSupabase } from "@/lib/supabase-browser"
import { useSession } from "@/components/SessionProvider"
import { toast } from "@/base/platform/toast";
import { readNotifAlertPref, playSoftChime, notify as browserNotify } from "@/adapters/notify/systemNotify";

interface NotificationItem {
  id: string
  user_id: string
  title: string
  content: string
  type: string
  is_read: boolean
  created_at: string
  link_url?: string | null
  metadata?: { contractId?: unknown; category?: unknown } | null
}

const NOTIF_PAGE_SIZE = 50

interface NotificationContextValue {
  notifications: NotificationItem[]
  unreadCount: number
  fetchNotifications: (opts?: { append?: boolean }) => Promise<void>
  loadMoreNotifications: () => Promise<void>
  hasMoreNotifications: boolean
  markAsRead: (id: string) => Promise<void>
  markAllAsRead: () => Promise<void>
}

const NotificationContext = createContext<NotificationContextValue | undefined>(undefined)

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const { user } = useSession()
  const [notifications, setNotifications] = useState<NotificationItem[]>([])

  const unreadCount = notifications.filter((n) => !n.is_read).length

  const [hasMoreNotifications, setHasMoreNotifications] = useState(false)
  const countRef = React.useRef(0)
  useEffect(() => {
    countRef.current = notifications.length
  }, [notifications.length])

  const fetchNotifications = useCallback(async (opts?: { append?: boolean }) => {
    try {
      const offset = opts?.append ? countRef.current : 0
      const response = await fetch(`/api/notifications/list?limit=${NOTIF_PAGE_SIZE}&offset=${offset}`)
      if (response.ok) {
        const data = (await response.json()) as NotificationItem[]
        setHasMoreNotifications(Array.isArray(data) && data.length === NOTIF_PAGE_SIZE)
        if (opts?.append) {
          setNotifications((prev) => {
            const seen = new Set(prev.map((n) => n.id))
            return [...prev, ...data.filter((n) => !seen.has(n.id))]
          })
        } else {
          setNotifications(Array.isArray(data) ? data : [])
        }
      }
    } catch (e) {
      console.error("Failed to fetch notifications", e)
    }
  }, [])

  const loadMoreNotifications = useCallback(async () => {
    await fetchNotifications({ append: true })
  }, [fetchNotifications])

  const markAsRead = async (id: string) => {
    try {
      const response = await fetch("/api/notifications/mark-read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notificationId: id }),
      })
      if (response.ok) {
        setNotifications((prev) =>
          prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
        )
      }
    } catch (e) {
      console.error(e)
    }
  }

  const markAllAsRead = async () => {
    try {
      const response = await fetch("/api/notifications/mark-read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      })
      if (response.ok) {
        setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })))
        toast("所有未读通知已全部清理清除完毕", "success")
      }
    } catch (e) {
      console.error(e)
    }
  }

  useEffect(() => {
    if (!user?.id) return
    const init = async () => {
      await fetchNotifications()
    }
    init()
  }, [user?.id, fetchNotifications])

  useEffect(() => {
    if (!user?.id) return

    const supabase = getBrowserSupabase()
    if (!supabase) return

    // 13B 补拉基线：频道重连成功（非首次 SUBSCRIBED）、切回前台、网络恢复时静默补拉，
    // 避免手机切后台期间遗漏通知（旧 20 秒轮询退役，补拉为最终一致性兜底）。
    // 模块6 与 useRealtimeSync 对齐：显式注入令牌，防 cookie 会话下被 RLS 静默过滤
    void supabase.auth.getSession().then(({ data }) => {
      const tk = data.session?.access_token
      if (tk) void supabase.realtime.setAuth(tk)
    }).catch(() => {})

    let everSubscribed = false
    const channel = supabase
      .channel(`realtime:user_notifications:${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const newNotif = payload.new as NotificationItem
          setNotifications((prev) => (prev.some((n) => n.id === newNotif.id) ? prev : [newNotif, ...prev]))

          // 模块6 正盯屏抑制：正停留在该合同且聊天窗可见时，不再重复 toast/响铃（气泡已在眼前）
          const meta = (newNotif.metadata ?? {}) as { contractId?: unknown; category?: unknown }
          const chatContractId = typeof meta.contractId === "string" ? meta.contractId : null
          const isChatNotif = meta.category === "chat" || newNotif.type === "chat"
          const staringAtChat =
            isChatNotif &&
            chatContractId != null &&
            window.location.pathname === `/workspace/contracts/${chatContractId}` &&
            !!document.querySelector('[data-testid="chat-scroll"]')
          if (staringAtChat) return

          const tone = newNotif.type === "finance" ? "success" : newNotif.type === "arbitration" ? "error" : "info";
          toast(`${newNotif.title}：${newNotif.content}`, tone, {
            label: "知晓",
            onClick: () => void markAsRead(newNotif.id),
          });

          // 模块6 按需提醒：偏好开启时才轻响一声并弹浏览器系统通知（权限未授予时静默）
          if (readNotifAlertPref()) {
            playSoftChime()
            browserNotify(newNotif.title, newNotif.content)
          }
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          if (everSubscribed) void fetchNotifications()
          everSubscribed = true
        }
      })

    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchNotifications()
    }
    const onOnline = () => void fetchNotifications()
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("online", onOnline)

    return () => {
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("online", onOnline)
      void supabase.removeChannel(channel)
    }
  }, [user?.id, fetchNotifications])

  return (
    <NotificationContext.Provider value={{ notifications, unreadCount, fetchNotifications, loadMoreNotifications, hasMoreNotifications, markAsRead, markAllAsRead }}>
      {children}
    </NotificationContext.Provider>
  )
}

export function useNotifications() {
  const context = useContext(NotificationContext)
  if (!context) throw new Error("useNotifications must be explicitly enclosed within NotificationProvider")
  return context
}
