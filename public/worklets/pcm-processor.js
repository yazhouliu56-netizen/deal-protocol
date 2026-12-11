/**
 * Live 音频采集处理器（7A）：麦克风 Float32 → 线性重采样 16kHz → PCM16LE Base64。
 * 每 100ms（1600 样本）打包一帧 postMessage({type:"pcm16", data, sampleRate:16000})，
 * 主线程直接转发给 session.sendRealtimeInput({audio:{data, mimeType:"audio/pcm;rate=16000"}})。
 * 纯静态脚本（无构建依赖），在 AudioWorkletGlobalScope 中运行。
 *
 * 实现要点：pending 保存原始样本，baseConsumed 为已丢弃的绝对样本数，
 * outAbs 为目标域绝对序号（永不归零）—— 长会话下插值位置连续、无累积漂移。
 */

const TARGET_RATE = 16000;
const FRAME_SAMPLES = 1600; // 100ms @ 16kHz
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

function floatToInt16(v) {
  const c = Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
  return c < 0 ? Math.round(c * 32768) : Math.round(c * 32767);
}

class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE; // 输入率 / 目标率（sampleRate 为 Worklet 全局）
    this.pending = []; // 尚未丢弃的原始样本（pending[0] 对应绝对序号 baseConsumed）
    this.baseConsumed = 0;
    this.outAbs = 0; // 已产出的目标样本绝对序号（永不归零，保证插值相位连续）
    this.outBuf = new Float32Array(FRAME_SAMPLES);
    this.outFill = 0;
  }

  flushFrame() {
    const bytes = new Uint8Array(FRAME_SAMPLES * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      view.setInt16(i * 2, floatToInt16(this.outBuf[i]), true);
    }
    this.port.postMessage({
      type: "pcm16",
      data: bytesToBase64(bytes),
      sampleRate: TARGET_RATE,
      mimeType: "audio/pcm;rate=" + TARGET_RATE,
    });
    this.outFill = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    for (let i = 0; i < channel.length; i++) this.pending.push(channel[i]);

    const ratio = this.ratio;
    const base = this.baseConsumed;
    for (;;) {
      const pos = this.outAbs * ratio;
      const i0 = Math.floor(pos);
      const local = i0 - base;
      if (local + 1 >= this.pending.length) break;
      const frac = pos - i0;
      const a = this.pending[local];
      const b = this.pending[local + 1];
      this.outBuf[this.outFill++] = a * (1 - frac) + b * frac;
      this.outAbs++;
      if (this.outFill >= FRAME_SAMPLES) this.flushFrame();
    }

    // 当前插值位置之前的样本可丢弃（保留 1 个前置样本给下一帧插值）
    const consumedTotal = Math.floor(this.outAbs * ratio) - 1;
    if (consumedTotal > base + 1) {
      const drop = consumedTotal - base;
      this.pending.splice(0, drop);
      this.baseConsumed = consumedTotal;
    }
    return true;
  }
}

registerProcessor("pcm-16k", Pcm16kProcessor);
