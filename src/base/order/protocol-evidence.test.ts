import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeEvidence } from "./protocol-definitions.ts";
import type { EvidenceDef } from "./protocol-types.ts";

/**
 * 模块9 证据可控覆盖：模板显式 droppedTypes 只删 allowDrop 条目，必填门禁不被弱化。
 */
const meta: EvidenceDef[] = [
  { type: "before_photo", label: "施工前照片", required: true, allowDrop: true },
  { type: "gps_track", label: "轨迹", required: true },
  { type: "chat_log", label: "聊天记录", required: false },
];

test("allowDrop 条目可被模板显式删减", () => {
  const out = mergeEvidence([], meta, ["before_photo"]);
  assert.deepEqual(out.map((e) => e.type), ["gps_track", "chat_log"]);
});

test("非 allowDrop 条目永不删减（必填门禁保护）", () => {
  const out = mergeEvidence([], meta, ["gps_track", "chat_log"]);
  assert.ok(out.map((e) => e.type).includes("gps_track"));
});

test("无删减声明时投影按类型并集追加（原语义不变）", () => {
  const out = mergeEvidence([{ type: "audio_recording", label: "录音", required: false }], meta);
  assert.deepEqual(out.map((e) => e.type), ["before_photo", "gps_track", "chat_log", "audio_recording"]);
});
