import { NextResponse, NextRequest } from "next/server";
import { processPendingDisputes } from "@/lib/dispute/resolver";
import { cronAuthGuard } from "@/lib/cron-auth";

export async function GET(request: NextRequest) {
  const denied = cronAuthGuard(request);
  if (denied) return denied;

  try {
    const results = await processPendingDisputes();
    return NextResponse.json({ processed: results.length, results });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("resolve-disputes cron failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
