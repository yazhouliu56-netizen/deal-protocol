/**
 * 长辈语音播报最小封装（补丁 A1）。
 * 无能力环境（SSR/无 speechSynthesis）静默 false，不阻塞业务。
 * Pure-ish; no runtime imports.
 */
/** 停止当前播报（5A：右上角语音开关/打断控制共用）。无能力环境静默 false。 */
export function stopSpeaking(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const synth = window.speechSynthesis;
    if (!synth) return false;
    synth.cancel();
    return true;
  } catch {
    return false;
  }
}

export function speak(text: string): boolean {
  try {
    // 6 批：读单要点可达 ~400 字，放宽截断上限（仍有界，防长文死循环播报）。
    const t = text.trim().slice(0, 400);
    if (!t) return false;
    if (typeof window === "undefined") return false;
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") return false;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(t);
    u.lang = "zh-CN";
    u.rate = 0.9;
    synth.speak(u);
    return true;
  } catch {
    return false;
  }
}
