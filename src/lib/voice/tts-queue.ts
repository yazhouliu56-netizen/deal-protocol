/**
 * 豆包风短播报队列（第 4 刀）：独立队列引擎，与具体发声通道解耦。
 * - 入队文本先清洗：剥 Markdown 符号/列表/链接、剥 [PROTOCOL_JSON] 机器块（复杂条款交草案卡，眼看代替耳听）、
 *   折叠冗余标点；
 * - 支持顺序播放、新播报打断旧播报（interrupt）、按住麦克风即时静音（stop = barge-in）；
 * - 预留国内自然人声云 TTS 适配器接口（CloudTtsAdapter）：配置且成功时优先云端，
 *   未配置/失败无缝降级浏览器 speechSynthesis 通道（默认 sink 由调用方注入）；
 * - STATIC_TTS_PROMPTS 为高频静态提示音槽位清单（文案槽位先行，录制音频文件后以 audioUrl 填槽）。
 */

export interface SpeechSink {
  /** 播报整段文本；promise 在播完时 resolve（可被 cancel 提前终止）。 */
  speak(text: string): Promise<void>;
  cancel(): void;
}

/** 国内云 TTS 适配器（预留）：返回 true 表示已由云端完成播报；false/抛错 → 回落默认 sink。 */
export interface CloudTtsAdapter {
  speak(text: string): Promise<boolean>;
}

export interface StaticPromptSlot {
  key: string;
  text: string;
  /** 录制好的静态提示音频（槽位预留，未配置为空）。 */
  audioUrl?: string;
}

/** 高频静态提示音清单槽位：key 稳定，文案可调，音频文件就位后只填 audioUrl。 */
export const STATIC_TTS_PROMPTS: ReadonlyArray<StaticPromptSlot> = [
  { key: "listening", text: "我在听，你说。" },
  { key: "recorded", text: "记下了。" },
  { key: "cancelled", text: "好，这句不发了。" },
  { key: "need_more", text: "还差一点信息，我问完就给你拟好。" },
  { key: "draft_ready", text: "草案拟好了，在右边，你看一眼就能发。" },
];

export function stripMarkdownForSpeech(raw: string): string {
  let t = String(raw ?? "");
  // 机器协议块只给草案卡渲染，绝不入耳。
  t = t.replace(/\[PROTOCOL_JSON\][\s\S]*?\[\/PROTOCOL_JSON\]/g, " ");
  // 链接只读文字；图片语法整段去掉。
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // 行首引用/标题/列表符（有序与无序）。
  t = t.replace(/^\s{0,3}>\s?/gm, "");
  t = t.replace(/^\s{0,3}#{1,6}\s*/gm, "");
  t = t.replace(/^\s*(?:[-*+•·]\s+)/gm, "");
  t = t.replace(/^\s*\d+[.、)）]\s*/gm, "");
  // 行内 Markdown 符号。
  t = t.replace(/(\*\*|__)([\s\S]*?)\1/g, "$2");
  t = t.replace(/[*_`~]/g, "");
  // 表格分隔/管道符。
  t = t.replace(/\|/g, "，");
  // 冗余标点折叠：长省略变停顿、连续叹问收为单标点、重复句号收为一个。
  t = t.replace(/[…]{2,}|\.{3,}/g, "。");
  t = t.replace(/([。！？；，、])\1+/g, "$1");
  t = t.replace(/[!?]{2,}/g, "？");
  t = t.replace(/\s+/g, " ").trim();
  // 标点前空格与首尾杂点收口（中文播报更自然）。
  t = t.replace(/\s+([，。！？；、])/g, "$1").replace(/^[,，、；]\s*/, "");
  return t;
}

export interface SpeechQueueOptions {
  cloudTts?: CloudTtsAdapter | null;
}

export class SpeechQueue {
  private sink: SpeechSink;
  private cloudTts: CloudTtsAdapter | null;
  private pending: string[] = [];
  private pumping = false;
  private generation = 0;
  private idleWaiters: Array<() => void> = [];

  constructor(sink: SpeechSink, opts: SpeechQueueOptions = {}) {
    this.sink = sink;
    this.cloudTts = opts.cloudTts ?? null;
  }

  /** 当前排队（含正在播）条数。 */
  get size(): number {
    return this.pending.length + (this.pumping ? 1 : 0);
  }

  /** 入队一条（清洗后为空自动跳过）；返回是否入队。 */
  enqueue(rawText: string): boolean {
    const text = stripMarkdownForSpeech(rawText);
    if (!text) return false;
    this.pending.push(text);
    void this.pump();
    return true;
  }

  /** 打断当前与排队，改为播新文本（新一轮答复/Barge-in 后首轮恢复用）。 */
  interrupt(rawText?: string): void {
    this.generation += 1;
    this.pending = [];
    try {
      this.sink.cancel();
    } catch {
      /* ignore */
    }
    if (rawText !== undefined) this.enqueue(rawText);
    this.notifyIdleIfDrained();
  }

  /** 立即静音并清空队列（按住麦克风准备说话时调用）。 */
  stop(): void {
    this.generation += 1;
    this.pending = [];
    try {
      this.sink.cancel();
    } catch {
      /* ignore */
    }
    this.notifyIdleIfDrained();
  }

  /** 等队列播完（测试与收尾用）。 */
  whenIdle(): Promise<void> {
    if (!this.pumping && this.pending.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private notifyIdleIfDrained(): void {
    if (this.pumping || this.pending.length > 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const w of waiters) w();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.pending.length > 0) {
        const gen = this.generation;
        const text = this.pending.shift() as string;
        let handledByCloud = false;
        if (this.cloudTts && gen === this.generation) {
          try {
            handledByCloud = await this.cloudTts.speak(text);
          } catch {
            handledByCloud = false;
          }
        }
        if (!handledByCloud && gen === this.generation) {
          await this.sink.speak(text);
        }
      }
    } finally {
      this.pumping = false;
      this.notifyIdleIfDrained();
      // stop/interrupt 在 finally 前可能已有新入队（pump 守卫挡住的那次），补一轮。
      if (this.pending.length > 0) void this.pump();
    }
  }
}
