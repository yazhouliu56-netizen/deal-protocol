import type { NextConfig } from "next";
import withSerwistInit from "@serwist/next";

const withSerwist = withSerwistInit({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  disable: false,
});

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["ws", "bufferutil", "utf-8-validate"],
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
