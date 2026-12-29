import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import SessionProvider from "@/components/SessionProvider";
import Script from "next/script";
import { UXProvider } from "@/components/providers/UXProvider";
import ToastHostLazy from "@/components/shared/ToastHostLazy";
import { NotificationProvider } from "@/components/providers/NotificationProvider";
import AuthSheetLazy from "@/components/shared/auth/AuthSheetLazy";
import "./globals.css";
import { getSiteUrl } from "@/lib/site-url";

const SITE_URL = getSiteUrl();

/* 4B 字体单轨：Nunito 拉丁圆体自托管至根布局（全站共用 --font-nunito，中文走系统回退栈）；
 * 构建期零网络（next/font/google CI 无出站曾崩，沿用本地 woff2 口径）。 */
const nunito = localFont({
  src: "../../public/fonts/nunito-latin-var.woff2",
  variable: "--font-nunito",
  weight: "200 1000",
  display: "swap",
});

/**
 * PWA Native-Like 严格视口（白皮书 §九 Design QA 验收项 V-1）：
 * - viewport-fit=cover：刘海屏内容铺满真实视口（配合 env(safe-area-inset-*)）；
 * - 缩放锁已按 §3 裁决解除（2026-09-07 用户拍板，WCAG 1.4.4 优先）：
 *   maximumScale=5 + userScalable=true；双击缩放由 touch-action: manipulation
 *   兜底（现代浏览器已消除点击延迟），误触成本可控。本次裁决不改变白皮书 V-1 原文。
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
  themeColor: "#58cc02",
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Deal Protocol — 同城服务委托与资金安全存放平台",
    template: "%s | Deal Protocol",
  },
  description:
    "基于AI智能解析服务需求，一键向认证工程师网络广播发布服务委托，付款先到平台暂存，服务完成及时结算。同城服务委托与资金安全存放平台。",
  keywords: [
    "服务委托",
    "认证工程师",
    "资金安全存放",
    "智能契约",
    "资金安全存放",
    "平台保障交易",
    "智能匹配",
    "Deal Protocol",
  ],
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icon-192.png", sizes: "192x192", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "DealProtocol",
    statusBarStyle: "black-translucent",
  },
  formatDetection: {
    telephone: false,
  },
  openGraph: {
    type: "website",
    siteName: "Deal Protocol",
    title: "Deal Protocol — 同城服务委托与资金安全存放平台",
    description:
      "基于AI智能解析服务需求，一键向认证工程师网络广播发布服务委托，付款先到平台暂存，服务完成及时结算。",
    url: SITE_URL,
    locale: "zh_CN",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: "Deal Protocol — 同城服务委托与资金安全存放平台",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Deal Protocol — 同城服务委托与资金安全存放平台",
    description:
      "基于AI智能解析服务需求，一键向认证工程师网络广播发布服务委托，付款先到平台暂存，服务完成及时结算。",
    images: ["/opengraph-image"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh" className={`h-full antialiased ${nunito.variable}`} suppressHydrationWarning>
      <body
        className="min-h-full flex flex-col antialiased"
        style={{ WebkitTapHighlightColor: "transparent" }}
      >
        {/* UI 第 4 刀长辈大字零闪烁启动：beforeInteractive 注入 head，首帧前按 cookie（优先）/
            localStorage(oto:elder-mode-v1) 给 <html> 落 elder-mode class；键名字面量与
            src/lib/elder-mode.ts 同源。纯静态脚本不读服务端数据，根布局保持静态（含 /services*）。 */}
        <Script id="elder-mode-boot" strategy="beforeInteractive">
          {`try{var v=null;var m=document.cookie.match(/(?:^|;\\s*)oto-elder-mode=([01])/);if(m){v=m[1]==="1";}else{v=localStorage.getItem("oto:elder-mode-v1")==="1";}document.documentElement.classList.toggle("elder-mode",v);}catch(e){}`}
        </Script>
        <SessionProvider>
            <NotificationProvider>
            <UXProvider>
              <main className="flex-1">{children}</main>
              {/* 批14 全局页脚：帮助中心登录内外均可点达 */}
              <footer className="border-t border-[var(--color-duo-swan)] bg-white px-4 py-4 text-center text-xs text-[var(--color-duo-wolf)]">
                <nav className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1" aria-label="页脚导航">
                  <a href="/help" className="font-bold text-[var(--color-duo-blue-ink)] underline-offset-2 hover:underline" data-testid="footer-help">帮助中心</a>
                  <a href="/legal" className="hover:underline">平台服务协议</a>
                  <a href="/rights" className="hover:underline">用户权益</a>
                  <span>Deal Protocol · 全款付款到平台安全暂存 · 验收后放款</span>
                </nav>
              </footer>
              {/* P9-1 Toast 单轨：全路由唯一挂载（zustand store + Duo 样式） */}
              <ToastHostLazy />
              {/* 模块1：登录抽屉全局单挂载（此前仅考卷挂载、生产端 ?auth=open 无人应答）；第6刀改为唤醒后按需分片 */}
              <AuthSheetLazy />
            </UXProvider>
            </NotificationProvider>
          <Script id="register-sw" strategy="afterInteractive">
            {process.env.NODE_ENV === "production"
              ? `if ('serviceWorker' in navigator) { navigator.serviceWorker.register('/sw.js', { scope: '/' }); }`
              : `(async () => { try { if (!('serviceWorker' in navigator)) return; for (let i = 0; i < 10; i++) { const regs = await navigator.serviceWorker.getRegistrations(); const mine = regs.filter((r) => r.scope && r.scope.startsWith(location.origin)); if (!mine.length) break; const rs = await Promise.all(mine.map((r) => r.unregister())); if (rs.every(Boolean)) break; await new Promise((r) => setTimeout(r, 500)); } await new Promise((r) => setTimeout(r, 800)); if (window.caches) { for (let pass = 0; pass < 2; pass++) { const keys = await caches.keys(); await Promise.all(keys.filter((k) => k.startsWith('offline-precache') || k.startsWith('serwist-precache')).map((k) => caches.delete(k))); if (pass === 0) await new Promise((r) => setTimeout(r, 500)); } } } catch (e) {} })();`}
          </Script>
        </SessionProvider>
      </body>
    </html>
  );
}
