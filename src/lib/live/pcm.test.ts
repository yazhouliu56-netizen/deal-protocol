/** PCM16 编解码考卷：往返一致、钳制、已知向量。 */
import { describe, it, expect } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  floatToPcm16Base64,
  pcm16Base64ToFloat32,
} from "./pcm";

describe("pcm16 编解码", () => {
  it("Base64 已知向量 Hello", () => {
    const bytes = Uint8Array.from([72, 101, 108, 108, 111]);
    expect(bytesToBase64(bytes)).toBe("SGVsbG8=");
    expect(Array.from(base64ToBytes("SGVsbG8="))).toEqual([72, 101, 108, 108, 111]);
  });

  it("Float32 ↔ PCM16 往返（误差 < 1/30000）", () => {
    const src = Float32Array.from([0, 0.5, -0.5, 1, -1, 0.123, -0.987]);
    const back = pcm16Base64ToFloat32(floatToPcm16Base64(src));
    expect(back.length).toBe(src.length);
    for (let i = 0; i < src.length; i++) {
      expect(Math.abs(back[i] - src[i])).toBeLessThan(1 / 30000);
    }
  });

  it("超幅钳制与 NaN 收口，不抛错", () => {
    const back = pcm16Base64ToFloat32(floatToPcm16Base64(Float32Array.from([2, -2, NaN])));
    expect(back[0]).toBeCloseTo(1, 3);
    expect(back[1]).toBeCloseTo(-1, 3);
    expect(back[2]).toBe(0);
  });

  it("空输入安全", () => {
    expect(floatToPcm16Base64(new Float32Array(0))).toBe("");
    expect(pcm16Base64ToFloat32("").length).toBe(0);
    expect(pcm16Base64ToFloat32("  \n ").length).toBe(0);
  });
});
