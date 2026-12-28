import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIVE_SESSION_HARD_CAP_MS,
  classifyMicAccessError,
  isAudibleSamples,
  isHardCapReached,
  isMicAccessErrorMessage,
  pcmFloatRms,
  shouldWarnHardCap,
} from "./session-guards.ts";

test("静音不算人声：RMS 阈值判定（空帧不续命）", () => {
  assert.equal(pcmFloatRms(new Float32Array(1600)), 0);
  assert.equal(isAudibleSamples(new Float32Array(1600)), false);
  assert.equal(isAudibleSamples(new Float32Array(1600).fill(0.001)), false);
  assert.equal(isAudibleSamples(new Float32Array(1600).fill(0.2)), true);
  const loud = new Float32Array(1600);
  for (let i = 0; i < loud.length; i++) loud[i] = i % 2 ? -0.3 : 0.3;
  assert.equal(isAudibleSamples(loud), true);
});

test("单次时长累计硬上限 600s：到点必达、未启停不误判", () => {
  const start = 1_700_000_000_000;
  assert.equal(LIVE_SESSION_HARD_CAP_MS, 600_000);
  assert.equal(isHardCapReached(start, start + 599_999), false);
  assert.equal(isHardCapReached(start, start + 600_000), true);
  assert.equal(isHardCapReached(start, start + 900_000), true);
  assert.equal(isHardCapReached(0, start + 900_000), false);
});

test("临近到期 30s 提示窗：窗内警告、窗外与过期不警告", () => {
  const start = 1_700_000_000_000;
  assert.equal(shouldWarnHardCap(start, start + 569_999), false);
  assert.equal(shouldWarnHardCap(start, start + 570_000), true);
  assert.equal(shouldWarnHardCap(start, start + 599_999), true);
  assert.equal(shouldWarnHardCap(start, start + 600_000), false);
});

test("麦克风拒权：中文引导不透传英文原始异常", () => {
  const denied = classifyMicAccessError({ name: "NotAllowedError", message: "Permission denied" });
  assert.ok(denied.includes("麦克风权限被拒绝"));
  assert.ok(denied.includes("文字框"));
  assert.equal(denied.includes("Permission"), false);
  assert.equal(denied.includes("denied"), false);
  assert.equal(isMicAccessErrorMessage(denied), true);
});

test("微信内置浏览器拒权：追加换系统浏览器引导", () => {
  const out = classifyMicAccessError(new Error("Permission denied"), { isWeChat: true });
  assert.ok(out.includes("微信"));
  assert.ok(out.includes("系统浏览器"));
});

test("无设备/被占用/不支持/未知错误分流中文引导", () => {
  assert.ok(classifyMicAccessError({ name: "NotFoundError", message: "Requested device not found" }).includes("没有找到可用的麦克风"));
  assert.ok(classifyMicAccessError({ name: "NotReadableError", message: "Track unavailable" }).includes("被其他程序占用"));
  assert.ok(classifyMicAccessError(new TypeError("navigator.mediaDevices.getUserMedia is not a function")).includes("不支持语音输入"));
  const unknown = classifyMicAccessError(new Error("something technical failed"));
  assert.ok(unknown.includes("语音启动失败"));
  assert.equal(unknown.includes("something"), false);
  assert.equal(isMicAccessErrorMessage("普通网络错误"), false);
});
