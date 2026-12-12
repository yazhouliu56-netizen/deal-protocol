"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { openAuthSheet } from "@/components/oto-ui/auth/AuthSheet";

/** 4A 自旧 (oto)/page.tsx 抽离：/?auth=open|login 自动唤起登录抽屉（首页与 /demo 共用同一规则）。 */
export function shouldAutoOpenAuth(param: string | null): boolean {
  return param === "open" || param === "login";
}

export function AuthUrlGate() {
  const searchParams = useSearchParams();
  const shouldOpen = shouldAutoOpenAuth(searchParams.get("auth"));
  useEffect(() => {
    if (!shouldOpen) return;
    openAuthSheet();
  }, [shouldOpen]);
  useEffect(() => {
    if (!shouldOpen) return;
    const sheetSel = '[data-testid="auth-sheet"]';
    let seenSheet = false;
    const observer = new MutationObserver(() => {
      if (typeof document === "undefined") return;
      const present = !!document.querySelector(sheetSel);
      if (present) { seenSheet = true; return; }
      if (seenSheet) {
        const url = new URL(window.location.href);
        url.searchParams.delete("auth");
        window.history.replaceState(null, "", url.pathname + url.search);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [shouldOpen]);
  return null;
}
