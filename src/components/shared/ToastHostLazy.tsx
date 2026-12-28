"use client";

/**
 * ToastHost 按需分片（第 6 刀）：framer-motion (motion/AnimatePresence) 不进首屏主包，
 * hydration 后异步加载独立 chunk；toast store 为全局单例，加载前触发的 toast 在宿主
 * 挂载后仍会呈现（items 不丢）。入口布局零感知替换 <ToastHost/> → <ToastHostLazy/>。
 */
import dynamic from "next/dynamic";

const ToastHostInner = dynamic(() => import("./ToastHost"), { ssr: false });

export default function ToastHostLazy() {
  return <ToastHostInner />;
}
