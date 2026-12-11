/** LiveAudioQueue 考卷：无缝排程、打断清空、打断后新帧从当前时刻起播。 */
import { describe, it, expect } from "vitest";
import { LiveAudioQueue, type PlaybackBackend } from "./audio-queue";

interface FakeHandle {
  startAt: number;
  stopped: boolean;
  fireEnded: () => void;
}

function makeFakeBackend() {
  const scheduled: FakeHandle[] = [];
  let nowValue = 0;
  const backend: PlaybackBackend = {
    now: () => nowValue,
    schedule: (_samples, startAt, _sr, onEnded) => {
      const rec: FakeHandle = {
        startAt,
        stopped: false,
        fireEnded: () => onEnded(),
      };
      scheduled.push(rec);
      return {
        stop() {
          rec.stopped = true;
        },
      };
    },
  };
  return {
    backend,
    scheduled,
    setNow(v: number) {
      nowValue = v;
    },
  };
}

describe("LiveAudioQueue", () => {
  it("帧按时长无缝衔接排程（0.5s + 0.5s → 起点 0 / 0.5）", () => {
    const fake = makeFakeBackend();
    const q = new LiveAudioQueue(fake.backend);
    const half = new Float32Array(12000); // 24kHz 下 0.5 秒
    expect(q.enqueue(half)).toBe(true);
    expect(q.enqueue(half)).toBe(true);
    expect(fake.scheduled.map((s) => s.startAt)).toEqual([0, 0.5]);
    expect(q.pending).toBe(2);
    expect(q.playing).toBe(true);
  });

  it("interrupt 停掉全部排队源并清空（Barge-in 立刻闭嘴）", () => {
    const fake = makeFakeBackend();
    const q = new LiveAudioQueue(fake.backend);
    q.enqueue(new Float32Array(24000));
    q.enqueue(new Float32Array(24000));
    q.enqueue(new Float32Array(24000));
    q.interrupt();
    expect(fake.scheduled.every((s) => s.stopped)).toBe(true);
    expect(q.pending).toBe(0);
    expect(q.playing).toBe(false);
    expect(q.droppedFrames).toBe(3);
  });

  it("打断后新帧从后端当前时刻重新起播（不沿用旧排程尾巴）", () => {
    const fake = makeFakeBackend();
    const q = new LiveAudioQueue(fake.backend);
    q.enqueue(new Float32Array(48000)); // 排到 t=2
    fake.setNow(0.3);
    q.interrupt();
    q.enqueue(new Float32Array(12000));
    expect(fake.scheduled[1].startAt).toBe(0.3);
  });

  it("自然Ended后计数回落；空帧不排程；空队列 interrupt 不抛", () => {
    const fake = makeFakeBackend();
    const q = new LiveAudioQueue(fake.backend);
    expect(q.enqueue(new Float32Array(0))).toBe(false);
    q.interrupt();
    q.enqueue(new Float32Array(2400));
    expect(q.pending).toBe(1);
    fake.scheduled[0].fireEnded();
    expect(q.pending).toBe(0);
  });
});
