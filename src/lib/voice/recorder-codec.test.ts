import { describe, expect, it } from "vitest";
import { extensionForMime, filenameForAudioBlob, mimeForExtension, pickRecorderCodec } from "./recorder-codec";

describe("录音格式协商", () => {
  it("iOS Safari：仅 audio/mp4 支持时优先 mp4 并落 .m4a", () => {
    const codec = pickRecorderCodec((m) => m === "audio/mp4");
    expect(codec).toEqual({ mimeType: "audio/mp4", extension: "m4a", filename: "voice.m4a" });
  });

  it("桌面 Chrome：mp4 不支持时优先 webm/opus", () => {
    const codec = pickRecorderCodec((m) => m.startsWith("audio/webm"));
    expect(codec.mimeType).toBe("audio/webm;codecs=opus");
    expect(codec.filename).toBe("voice.webm");
  });

  it("无一支持时回落 webm（由浏览器默认 mimeType 决定实际编码）", () => {
    expect(pickRecorderCodec(() => false).mimeType).toBe("audio/webm");
  });

  it("扩展名映射剥 codecs 参数，录音产物以实际 blob.type 命名", () => {
    expect(extensionForMime("audio/webm;codecs=opus")).toBe("webm");
    expect(extensionForMime("audio/mp4")).toBe("m4a");
    expect(filenameForAudioBlob({ type: "audio/mp4" })).toBe("voice.m4a");
    expect(filenameForAudioBlob({ type: "" })).toBe("voice.webm");
  });

  it("服务端兜底：由扩展名反推 mime", () => {
    expect(mimeForExtension("voice.m4a")).toBe("audio/mp4");
    expect(mimeForExtension("voice.webm")).toBe("audio/webm");
    expect(mimeForExtension("voice.ogg")).toBe("audio/ogg");
    expect(mimeForExtension("")).toBe("audio/webm");
  });
});
