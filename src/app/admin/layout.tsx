"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { useState } from "react"
import {
  LayoutDashboard, Scale, Settings, Gavel, Wallet, Menu, X, ShieldCheck,
  TrendingUp, Flag, BookOpen, Star, Factory, ScrollText, House,
} from "lucide-react"

// 模块7 后台收敛：根概览 /admin 为唯一正门，dashboard 降为「深度看板」子页；
// 其余运营页全部分组进侧边栏，消除 URL 直达孤岛（共 11 页全可达）。
const NAV_ITEMS = [
  { href: "/admin", label: "概览", icon: LayoutDashboard },
  { href: "/admin/dashboard", label: "深度看板", icon: TrendingUp },
  { href: "/admin/review", label: "技能证照审核", icon: Gavel },
  { href: "/admin/withdrawals", label: "提现审核", icon: Wallet },
  { href: "/admin/disputes", label: "争议终裁", icon: Scale },
  { href: "/admin/compliance", label: "合规审计", icon: ShieldCheck },
  { href: "/admin/config", label: "协议与风控配置", icon: Settings },
]

const NAV_EXTRA_ITEMS = [
  { href: "/admin/complaints", label: "举报处理", icon: Flag },
  { href: "/admin/protocols", label: "协议管理", icon: BookOpen },
  { href: "/admin/reputation", label: "信誉管理", icon: Star },
  { href: "/admin/factory", label: "工厂控制台", icon: Factory },
]

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const [sidebarOpen, setSidebarOpen] = useState(false)

  return (
    <div className="min-h-screen bg-[var(--color-duo-polar)]">
      {/* Mobile header */}
      <div className="sticky top-0 z-40 flex items-center gap-3 border-b border-[var(--color-duo-swan)] bg-white px-4 py-3 lg:hidden">
        <button
          onClick={() => setSidebarOpen(!sidebarOpen)}
          className="p-1.5 rounded-lg hover:bg-[var(--color-duo-polar)]"
          aria-label={sidebarOpen ? "关闭侧边栏" : "打开侧边栏"}
        >
          {sidebarOpen ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
        <span className="text-sm font-bold text-[var(--color-duo-eel)]">管理后台</span>
        <Link
          href="/"
          data-testid="admin-mobile-home"
          className="ml-auto inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]"
        >
          <House className="size-4" aria-hidden="true" />
          回站首页
        </Link>
      </div>

      {/* Overlay for mobile */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        data-testid="admin-sidebar"
        className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-[var(--color-duo-swan)] bg-white transition-transform duration-200 lg:fixed lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-14 items-center gap-2 border-b border-[var(--color-duo-swan)] px-5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--color-duo-blue)] text-white">
            <ScrollText className="size-4" aria-hidden="true" />
          </span>
          <span className="text-sm font-bold text-[var(--color-duo-eel)]">
            管理控制台
          </span>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {NAV_ITEMS.map((item) => {
            const active = item.href === "/admin" ? pathname === item.href : pathname === item.href || pathname.startsWith(item.href + "/")
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setSidebarOpen(false)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "bg-[var(--color-duo-blue)]/10 text-[var(--color-duo-blue-ink)]"
                    : "text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
                }`}
              >
                <item.icon className="size-4 shrink-0" />
                {item.label}
              </Link>
            )
          })}
          <p className="px-3 pt-4 pb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--color-duo-hare)]">更多运营</p>
          {NAV_EXTRA_ITEMS.map((item) => {
            const active = pathname === item.href || pathname.startsWith(item.href + "/")
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setSidebarOpen(false)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "bg-[var(--color-duo-blue)]/10 text-[var(--color-duo-blue-ink)]"
                    : "text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
                }`}
              >
                <item.icon className="size-4 shrink-0" />
                {item.label}
              </Link>
            )
          })}
        </nav>

        <div className="border-t border-[var(--color-duo-swan)] p-4">
          <Link
            href="/"
            className="flex items-center gap-2 text-xs text-[var(--color-duo-hare)] hover:text-[var(--color-duo-wolf)]"
          >
            <House className="size-3.5" aria-hidden="true" />
            返回主工作台
          </Link>
        </div>
      </aside>

      {/* Main content */}
      <main className="lg:pl-60">
        <div className="p-4 sm:p-6 lg:p-8">{children}</div>
      </main>
    </div>
  )
}
