import type { NextConfig } from "next";
import withSerwistInit from "@serwist/next";

const withSerwist = withSerwistInit({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  // 仅生产生效：dev 走 Turbopack 时插件不接管，残留旧 sw.js 会预缓存旧 chunk 致 404/工厂报错
  disable: process.env.NODE_ENV !== "production",
  // 注册统一由 layout.tsx 受控（生产注册/开发清理），关插件自动注册避免双入口
  register: false,
});

const nextConfig: NextConfig = {
  output: "standalone",
  // 本地回环跨源（127.0.0.1 / [::1] 调 localhost 服务）放行开发源，消 HMR 跨源拦截
  allowedDevOrigins: ["localhost", "127.0.0.1", "[::1]"],
  serverExternalPackages: ["ws", "bufferutil", "utf-8-validate"],
  // 第6刀：framer-motion 按命名导入摇树（lucide-react 已在 Next 默认优化名单，不重复添加）
  experimental: {
    optimizePackageImports: ["framer-motion"],
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  turbopack: {},
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "eixqnwaxcnwtxiizmdfs.supabase.co" },
      // 本地 Supabase Storage 图片（127.0.0.1:54321 / localhost:54321）放行
      { protocol: "http", hostname: "127.0.0.1", port: "54321" },
      { protocol: "http", hostname: "localhost", port: "54321" },
    ],
  },
  async headers() {
    return [
      {
        // SW 脚本本身禁缓存：每次校验更新，避免浏览器/CDN 钉住旧版 sw.js
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/oto",
        destination: "/",
        permanent: false,
      },
    ];
  },
};

export default withSerwist({
  ...nextConfig,
});
