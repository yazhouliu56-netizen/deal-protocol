"use client";
import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { useEdgeSwipeBack } from "@/adapters/ui/useEdgeSwipeBack";
import { useEdgeGestureLock } from "@/components/oto-ui/edgeGestureLock";
import dynamic from "next/dynamic";
import FloatingDock from "@/components/oto-ui/FloatingDock";
import { useAppStore } from "@/store/useAppStore";
import { initLowPower } from "@/adapters/ui/performance";
import { AuthUrlGate } from "@/components/oto-ui/auth/AuthUrlGate";
import HomePage from "./_components/HomePage";
import MessagesPage from "./_components/MessagesPage";
/* 4B 懒加载：3D Stage 与 AR/行程重屏按需加载（/demo 专属；正式首页 / 零 3D 包负担）。 */
const Stage = dynamic(() => import("@/components/oto-ui/3d/Stage"), { ssr: false });
const ARPage = dynamic(() => import("./_components/ARPage"), { ssr: false });
const TripPage = dynamic(() => import("./_components/TripPage"), { ssr: false });
import ProfilePage from "@/components/oto-ui/profile/ProfilePage";
import HomeModalContainer from "./_components/HomeModalContainer";
import type { ArbitrationPhotoEvidence } from "@/components/waves/ArbitrationSheet";

const screenVariants = {
  initial: { opacity: 0, y: 18, scale: 0.985 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -12, scale: 0.99 },
};

/* AuthUrlGate 已抽至 @/components/oto-ui/auth/AuthUrlGate（正式首页 / 与 /demo 共用）。 */

export default function Home() {
  const screen = useAppStore((s) => s.screen);
  const setScreen = useAppStore((s) => s.setScreen);
  const [proofShots, setProofShots] = useState<ArbitrationPhotoEvidence[]>([]);
  const gestureLocked = useEdgeGestureLock();
  useEdgeSwipeBack({ enabled: !gestureLocked && screen !== "home", onSwipeBack: () => setScreen("home") });
  useEffect(() => { initLowPower(); }, []);
  // 4A：登录回跳已统一收口至 AuthSheet（URL ?next= 优先 + workspace-next 存储兜底），演示页不再消费。
  return (
    <div className="oto-stage app-env h-dvh w-full overflow-hidden relative text-[var(--color-duo-eel)]">
      <Stage />
      {/* 4A：旧 3D 演示宇宙隔离标注（非真实交易；主流程已不再挂载假机器人 SandboxBotHost） */}
      <Link
        href="/"
        className="absolute left-1/2 top-3 z-30 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-full bg-slate-900/90 px-4 py-2 text-center text-xs font-medium text-white shadow-lg hover:bg-slate-800"
      >
        仅供早期视觉概念演示（非真实交易），正式服务请返回首页 →
      </Link>
      <div className="starfield" />
      <div className="noise-overlay" />
      <div className={`absolute inset-0 z-10 overflow-hidden transition-all duration-250 ease-out origin-top will-change-transform ${gestureLocked ? "scale-[0.96] brightness-[0.85]" : "scale-100 brightness-100"}`} style={{ willChange: "transform, filter" }} data-depth-active={gestureLocked ? "true" : "false"}>
        <AnimatePresence mode="wait">
          <motion.div key={screen} variants={screenVariants} initial="initial" animate="animate" exit="exit" transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }} className="oto-screen-safe absolute inset-0 overflow-y-auto pointer-events-none">
            <div className="mx-auto w-full max-w-md min-h-full px-4 pt-6 pb-28 flex flex-col lg:max-w-6xl lg:px-8 xl:max-w-7xl 2xl:max-w-screen-2xl">
              {screen === "home" && <HomePage />}
              {screen === "im" && <MessagesPage onGoHome={() => setScreen("home")} />}
              {screen === "ar" && <ARPage proofShots={proofShots} onProofShot={(r) => setProofShots((prev) => [...prev, r])} />}
              {screen === "trip" && <TripPage proofShots={proofShots} onProofShot={(r) => setProofShots((prev) => [...prev, r])} />}
              {screen === "profile" && <ProfilePage onGoHome={() => setScreen("home")} />}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
      <FloatingDock />
      <HomeModalContainer />
      <Suspense fallback={null}><AuthUrlGate /></Suspense>
    </div>
  );
}
