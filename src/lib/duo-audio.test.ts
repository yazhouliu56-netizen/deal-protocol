// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetDuoAudioForTest, playClick, playCorrect, playError } from "./duo-audio";

describe("duo-audio SSR 安全", () => {
  it("Node/SSR 环境 0ms 静默不抛错（宪法 #10）", () => {
    expect(() => playClick()).not.toThrow();
    expect(() => playCorrect()).not.toThrow();
    expect(() => playError()).not.toThrow();
  });

  it("连续调用不抛错（幂等）", () => {
    for (let i = 0; i < 5; i++) {
      expect(() => playClick()).not.toThrow();
    }
    expect(() => playCorrect()).not.toThrow();
  });
});

describe("duo-audio 未解锁门控（无手势不建 ctx）", () => {
  class FakeParam {
    value = 0;
    setValueAtTime = vi.fn();
    exponentialRampToValueAtTime = vi.fn();
  }
  class FakeCtx {
    state = "suspended";
    currentTime = 0;
    destination = {};
    resume = vi.fn(async () => { this.state = "running"; });
    createOscillator = vi.fn(() => ({
      type: "",
      frequency: new FakeParam(),
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }));
    createGain = vi.fn(() => ({
      gain: new FakeParam(),
      connect: vi.fn(),
    }));
  }
  let ctor: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetDuoAudioForTest();
    ctor = vi.fn(() => new FakeCtx());
    (window as unknown as { AudioContext?: unknown }).AudioContext = ctor;
  });
  afterEach(() => {
    __resetDuoAudioForTest();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    vi.restoreAllMocks();
  });

  it("未解锁时 playClick/playCorrect 不创建 AudioContext（零黄牌）", () => {
    expect(() => playClick()).not.toThrow();
    expect(() => playCorrect()).not.toThrow();
    expect(ctor).not.toHaveBeenCalled();
  });

  it("pointerdown 手势后解锁，后续点击可发声", () => {
    window.dispatchEvent(new Event("pointerdown"));
    expect(ctor).toHaveBeenCalledTimes(1);
    expect(() => playClick()).not.toThrow();
    expect(ctor).toHaveBeenCalledTimes(1);
  });
});
