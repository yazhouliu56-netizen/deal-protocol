import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deriveDemandWindow,
  hasTimeslotConflict,
  windowsOverlap,
} from "./timeslot-conflict.ts";

const H = 3_600_000;
const T0 = Date.parse("2026-12-20T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("5批 推导优先级：显式双端 > startsAt+时长；只有 startsAt 缺 end 同样成窗", () => {
  assert.deepEqual(
    deriveDemandWindow({ timeslot_start: iso(T0), timeslot_end: iso(T0 + 3 * H) }),
    { startMs: T0, endMs: T0 + 3 * H },
  );
  // 只有 startsAt：缺省 120 分钟
  assert.deepEqual(deriveDemandWindow({ startsAt: iso(T0) }), { startMs: T0, endMs: T0 + 120 * 60_000 });
  // startsAt + durationMinutes 60
  assert.deepEqual(
    deriveDemandWindow({ startsAt: iso(T0), durationMinutes: 60 }),
    { startMs: T0, endMs: T0 + H },
  );
  // 只有 timeslot_start：起点 + 缺省时长
  assert.deepEqual(
    deriveDemandWindow({ timeslot_start: iso(T0) }),
    { startMs: T0, endMs: T0 + 120 * 60_000 },
  );
  // timeslot_start 优先于 startsAt
  assert.equal(
    deriveDemandWindow({ timeslot_start: iso(T0 + H), startsAt: iso(T0) })?.startMs,
    T0 + H,
  );
  // 无起点/非法/倒挂 → null
  assert.equal(deriveDemandWindow({}), null);
  assert.equal(deriveDemandWindow({ startsAt: "not-a-date" }), null);
  assert.equal(deriveDemandWindow({ timeslot_start: iso(T0), timeslot_end: iso(T0) }), null);
});

test("5批 撞单：startsAt-only 候选与显式时段既有单重叠被拦；端点相接不撞", () => {
  const existing = [{ timeslot_start: iso(T0), timeslot_end: iso(T0 + H) }];
  // 候选只有 startsAt（T0+30min，缺省窗 2h）→ 与既有 [T0,T0+H] 重叠
  assert.equal(hasTimeslotConflict({ startsAt: iso(T0 + 30 * 60_000) }, existing), true);
  // 候选起点恰在既有终点 → 半开区间不撞
  assert.equal(hasTimeslotConflict({ startsAt: iso(T0 + H), durationMinutes: 60 }, existing), false);
  // 既有单只有 startsAt、候选显式双端 → 同样可判
  assert.equal(
    hasTimeslotConflict(
      { timeslot_start: iso(T0 + 30 * 60_000), timeslot_end: iso(T0 + 2 * H) },
      [{ startsAt: iso(T0), durationMinutes: 60 }],
    ),
    true,
  );
  // 候选无窗 → 不判
  assert.equal(hasTimeslotConflict({}, existing), false);
  assert.equal(windowsOverlap({ startMs: T0, endMs: T0 + H }, { startMs: T0 + H, endMs: T0 + 2 * H }), false);
});
