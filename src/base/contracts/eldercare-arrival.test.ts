import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateEldercareArrivalGate,
  isEldercareCompanionOrder,
  sanitizeArrivalPhotoUrl,
} from "./eldercare-arrival.ts";

test("陪诊/看护类标识命中；陪玩交友 companion 与普通家政不命中", () => {
  assert.equal(isEldercareCompanionOrder({ title: "明天陪诊去医院" }), true);
  assert.equal(isEldercareCompanionOrder({ category: "看护陪诊" }), true);
  assert.equal(isEldercareCompanionOrder({ ammoId: "eldercare-v1", title: "日常帮忙" }), true);
  assert.equal(isEldercareCompanionOrder({ texts: ["适老陪伴服务"] }), true);
  assert.equal(isEldercareCompanionOrder({ ammoId: "companion-v1", category: "companion", title: "陪玩交友" }), false);
  assert.equal(isEldercareCompanionOrder({ title: "日常保洁两小时" }), false);
  assert.equal(isEldercareCompanionOrder({}), false);
});

test("第4B刀加固：养老陪伴标准名/id 与就医新词全部触发，陪玩/家政反例不变", () => {
  assert.equal(isEldercareCompanionOrder({ category: "居家轻养老陪伴" }), true);
  assert.equal(isEldercareCompanionOrder({ category: "养老陪伴" }), true);
  assert.equal(isEldercareCompanionOrder({ ammoId: "elder_companion" }), true);
  assert.equal(isEldercareCompanionOrder({ title: "就医陪诊半天" }), true);
  assert.equal(isEldercareCompanionOrder({ title: "陪同看病取药" }), true);
  assert.equal(isEldercareCompanionOrder({ title: "陪玩交友逛街", category: "companion" }), false);
  assert.equal(isEldercareCompanionOrder({ title: "纯聊天陪玩两小时" }), false);
  assert.equal(isEldercareCompanionOrder({ title: "日常保洁做饭" }), false);
});

test("门禁：陪诊订单 ARRIVED/STARTED 未勾选且无既有记录 → 拦截；已勾选/有记录 → 放行", () => {
  assert.deepEqual(
    evaluateEldercareArrivalGate({ isEldercare: true, nextStatus: "ARRIVED", confirmedByBody: false }),
    { allowed: false, code: "ELDERCARE_HEALTH_CONFIRM_REQUIRED" },
  );
  assert.equal(
    evaluateEldercareArrivalGate({ isEldercare: true, nextStatus: "STARTED", confirmedByBody: false }).allowed,
    false,
  );
  assert.equal(
    evaluateEldercareArrivalGate({ isEldercare: true, nextStatus: "ARRIVED", confirmedByBody: true }).allowed,
    true,
  );
  assert.equal(
    evaluateEldercareArrivalGate({
      isEldercare: true,
      nextStatus: "STARTED",
      confirmedByBody: false,
      existingConfirmedAt: "2026-12-28T09:00:00.000Z",
    }).allowed,
    true,
  );
});

test("门禁：非陪诊订单与非到场推进点永不拦截（不误伤）", () => {
  assert.equal(
    evaluateEldercareArrivalGate({ isEldercare: false, nextStatus: "ARRIVED", confirmedByBody: false }).allowed,
    true,
  );
  assert.equal(
    evaluateEldercareArrivalGate({ isEldercare: true, nextStatus: "DEPARTED", confirmedByBody: false }).allowed,
    true,
  );
  assert.equal(
    evaluateEldercareArrivalGate({ isEldercare: true, nextStatus: "COMPLETED", confirmedByBody: false }).allowed,
    true,
  );
});

test("现场照 URL sanitize：仅 http(s) 有界字符串放行", () => {
  assert.equal(sanitizeArrivalPhotoUrl("https://cdn.example.com/a.jpg"), "https://cdn.example.com/a.jpg");
  assert.equal(sanitizeArrivalPhotoUrl("data:image/png;base64,xxx"), null);
  assert.equal(sanitizeArrivalPhotoUrl(123), null);
  assert.equal(sanitizeArrivalPhotoUrl(`https://x/${"a".repeat(600)}`), null);
});
