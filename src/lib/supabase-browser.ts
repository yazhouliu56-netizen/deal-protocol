'use client'

import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null = null

// SSR/components 边界（3A Task1）：getBrowserSupabase 可能在服务端渲染期被
// 触及（如 SessionProvider 的 useState 初始化器）——document 不存在时
// cookie 读统一返回 undefined、写静默忽略，绝不抛 ReferenceError。
function safeDoc(): Document | null {
  return typeof document === 'undefined' ? null : document
}

// Browser-only client (for client components and hooks).
// 沙盒降级（2026-09-27 CI 血训）：env 缺席（CI/离线构建无 key）
// 返回 null 而不是抛错——抛错会在 SessionProvider 等启动路径上
// 白屏全站。调用方一律判空（tsc 强制枚举），缺席即访客/本地语义。
export function getBrowserSupabase(): SupabaseClient | null {
  // 服务端渲染期直接回落 null（调用方已有「缺席即访客」降级语义）——
  // 双保险：即便走到下方 cookie 回调，safeDoc 也不会触碰不存在的 document。
  if (typeof window === 'undefined') return null
  if (client) return client

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

  if (!supabaseUrl || !supabaseAnonKey) {
    return null
  }

  client = createBrowserClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      get(name: string) {
        const doc = safeDoc()
        if (!doc) return undefined
        const cookie = doc.cookie
          .split('; ')
          .find((row) => row.startsWith(name + '='))
        return cookie ? cookie.split('=')[1] : undefined
      },
      set(name: string, value: string, options: Record<string, unknown>) {
        const doc = safeDoc()
        if (!doc) return
        const parts = [`${name}=${value}`, 'path=/']
        if (options?.maxAge) parts.push(`max-age=${options.maxAge}`)
        if (options?.domain) parts.push(`domain=${options.domain}`)
        doc.cookie = parts.join('; ')
      },
      remove(name: string, options: Record<string, unknown>) {
        const doc = safeDoc()
        if (!doc) return
        const parts = [`${name}=`, 'path=/', 'max-age=0']
        if (options?.domain) parts.push(`domain=${options.domain}`)
        doc.cookie = parts.join('; ')
      },
    },
  })
  return client
}
