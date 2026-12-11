/**
 * Live 音频播放队列（Barge-in 核心）：24kHz PCM 帧按时长无缝排程衔接；
 * interrupt() 立即停掉并清空全部排队播放源（毫秒级「闭嘴倾听」）。
 * 后端可注入（Web Audio 实现在 createWebAudioPlaybackBackend），队列本身纯逻辑可测。
 */

export interface ScheduledPlayback {
  stop(): void;
}

export interface PlaybackBackend {
  now(): number;
  schedule(
    samples: Float32Array,
    startAt: number,
    sampleRate: number,
    onEnded: () => void,
  ): ScheduledPlayback;
}

export class LiveAudioQueue {
  private nextTime = 0;
  private readonly active = new Set<ScheduledPlayback>();
  /** 累计被打断丢弃的帧数（诊断用）。 */
  droppedFrames = 0;

  constructor(private readonly backend: PlaybackBackend) {}

  enqueue(samples: Float32Array, sampleRate = 24000): boolean {
    if (!samples || samples.length === 0) return false;
    const now = this.backend.now();
    const startAt = Math.max(now, this.nextTime);
    const handle = this.backend.schedule(samples, startAt, sampleRate, () => {
      this.active.delete(handle);
    });
    this.active.add(handle);
    this.nextTime = startAt + samples.length / sampleRate;
    return true;
  }

  /** 立刻停播并清空排队（serverContent.interrupted / 本地抢说共用）。 */
  interrupt(): void {
    if (this.active.size > 0) this.droppedFrames += this.active.size;
    for (const h of this.active) {
      try {
        h.stop();
      } catch {
        /* 已结束的源停播抛错可忽略 */
      }
    }
    this.active.clear();
    this.nextTime = this.backend.now();
  }

  get pending(): number {
    return this.active.size;
  }

  get playing(): boolean {
    return this.active.size > 0;
  }
}

/** Web Audio 后端：AudioBufferSourceNode 精确排程（仅浏览器调用时构造）。 */
export function createWebAudioPlaybackBackend(ctx: AudioContext): PlaybackBackend {
  return {
    now: () => ctx.currentTime,
    schedule(samples, startAt, sampleRate, onEnded) {
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      buf.copyToChannel(samples as unknown as Float32Array<ArrayBuffer>, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => onEnded();
      src.start(startAt);
      return {
        stop() {
          try {
            src.onended = null;
            src.stop();
          } catch {
            /* 已结束 */
          }
        },
      };
    },
  };
}
