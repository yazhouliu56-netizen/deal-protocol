import { describe, expect, it } from "vitest";
import { STATIC_TTS_PROMPTS, SpeechQueue, stripMarkdownForSpeech, type SpeechSink } from "./tts-queue";

function fakeSink() {
  const spoken: string[] = [];
  let cancelled = 0;
  let releaseCurrent: (() => void) | null = null;
  const sink: SpeechSink = {
    speak: (text) =>
      new Promise<void>((resolve) => {
        spoken.push(text);
        releaseCurrent = resolve;
      }),
    cancel: () => {
      cancelled += 1;
      releaseCurrent?.();
      releaseCurrent = null;
    },
  };
  return {
    sink,
    spoken,
    get cancelled() { return cancelled; },
    release: () => { releaseCurrent?.(); releaseCurrent = null; },
  };
}

describe("TTS 文本清洗", () => {
  it("剥 Markdown 符号/列表/链接与 PROTOCOL_JSON 机器块", () => {
    const raw = "**好的**，已经记下：\n1. 时间已确认\n- 地点在朝阳\n[查看草案](http://x)\n[PROTOCOL_JSON]{\"budget\":200}[/PROTOCOL_JSON]";
    const cleaned = stripMarkdownForSpeech(raw);
    expect(cleaned).not.toContain("*");
    expect(cleaned).not.toContain("PROTOCOL_JSON");
    expect(cleaned).not.toContain("http");
    expect(cleaned).toContain("好的，已经记下");
    expect(cleaned).toContain("时间已确认");
  });

  it("折叠冗余标点", () => {
    expect(stripMarkdownForSpeech("好的！！……就这样。。。")).toBe("好的！。就这样。");
  });
});

describe("播报队列", () => {
  it("顺序播放多条", async () => {
    const f = fakeSink();
    const q = new SpeechQueue(f.sink);
    q.enqueue("第一句");
    q.enqueue("第二句");
    f.release();
    // 等 pump 进入第二条
    await Promise.resolve();
    expect(f.spoken).toEqual(["第一句", "第二句"]);
    f.release();
    await q.whenIdle();
    expect(q.size).toBe(0);
  });

  it("interrupt 打断当前并丢弃排队，只播新文本", async () => {
    const f = fakeSink();
    const q = new SpeechQueue(f.sink);
    q.enqueue("旧播报");
    q.enqueue("排队旧播报");
    q.interrupt("新播报");
    await Promise.resolve();
    expect(f.spoken).toEqual(["旧播报", "新播报"]);
    expect(f.cancelled).toBeGreaterThanOrEqual(1);
    f.release();
    await q.whenIdle();
  });

  it("stop 静音清空（按住麦克风 barge-in）", async () => {
    const f = fakeSink();
    const q = new SpeechQueue(f.sink);
    q.enqueue("正在播报");
    q.enqueue("还没播");
    q.stop();
    f.release();
    await q.whenIdle();
    expect(f.spoken).toEqual(["正在播报"]);
    expect(q.size).toBe(0);
  });

  it("云 TTS 适配器成功时不走浏览器 sink，失败回落 sink", async () => {
    const f = fakeSink();
    const okQueue = new SpeechQueue(f.sink, { cloudTts: { speak: async () => true } });
    okQueue.enqueue("云端播报");
    await okQueue.whenIdle();
    expect(f.spoken).toEqual([]);

    const failQueue = new SpeechQueue(f.sink, { cloudTts: { speak: async () => false } });
    failQueue.enqueue("回落播报");
    await new Promise((r) => setTimeout(r, 0));
    expect(f.spoken).toEqual(["回落播报"]);
    f.release();
    await failQueue.whenIdle();
  });

  it("清洗后为空的入队跳过；静态提示槽位在位", async () => {
    const f = fakeSink();
    const q = new SpeechQueue(f.sink);
    expect(q.enqueue("[PROTOCOL_JSON]{}[/PROTOCOL_JSON]")).toBe(false);
    expect(STATIC_TTS_PROMPTS.map((s) => s.key)).toContain("listening");
    await q.whenIdle();
    expect(f.spoken).toEqual([]);
  });
});
