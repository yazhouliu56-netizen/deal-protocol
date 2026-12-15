import { NextResponse } from "next/server";
import { buildOpenApiDoc } from "@/base/openapi/generator";
import { listRegisteredAmmos } from "@/ammo/registry";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function resolveBaseUrl(req: Request): string {
  try {
    const host = req.headers.get("host");
    const proto = req.headers.get("x-forwarded-proto") ?? "http";
    if (host && host.trim() !== "") return `${proto}://${host}`;
  } catch {
    // ignore, fallback to default
  }
  return "http://localhost:3000";
}

function buildFallbackDoc(baseUrl: string) {
  return {
    openapi: "3.0.3",
    info: {
      title: "deal-protocol O2O Universal API",
      version: "3.9.0",
      description:
        "deal-protocol 弹药全息自描述 O2O Universal API（由 IAmmoDefinition 全息配置动态派生，第三方 1h 接入）。",
    },
    servers: [{ url: baseUrl, description: "Current server" }],
    paths: {
      // 批13：legacy /api/orders 发布与 transition 已退役（零产品调用），兜底文档同步移除
      "/api/openapi.json": {
        get: {
          tags: ["system"],
          summary: "弹药自描述 OpenAPI 3.0.3 文档（本接口）",
          responses: { "200": { description: "OpenAPI 文档" } },
        },
      },
    },
    components: { schemas: {} },
    tags: [],
    "x-ammo-registry": {
      count: 0,
      ammoIds: [],
      generatedAt: new Date().toISOString(),
      holographicSource: "IAmmoDefinition.holographic (D1~D9)",
    },
  };
}

export async function GET(req: Request) {
  const baseUrl = resolveBaseUrl(req);
  try {
    const ammos = listRegisteredAmmos();
    const doc = buildOpenApiDoc(ammos, {
      version: "3.9.0",
      baseUrl,
      title: "deal-protocol O2O Universal API",
    });
    return NextResponse.json(doc, {
      headers: {
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  } catch {
    const fallback = buildFallbackDoc(baseUrl);
    return NextResponse.json(fallback, {
      headers: {
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }
}
