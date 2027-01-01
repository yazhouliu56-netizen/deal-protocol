import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CANONICAL_CATEGORIES,
  normalizeCategoryKey,
  resolveCanonicalCategory,
} from "./canonical-categories.ts";

const idOf = (raw: string | null | undefined) => resolveCanonicalCategory(raw)?.id ?? null;

test("Canonical 真源：全部登记别名逐一稳定路由到所属类目（无冲突归属）", () => {
  const claimed = new Map<string, string>();
  for (const cat of CANONICAL_CATEGORIES) {
    const keys = [cat.id, cat.name, ...cat.aliases];
    for (const raw of keys) {
      const norm = normalizeCategoryKey(raw);
      const prev = claimed.get(norm);
      assert.equal(prev ?? cat.id, cat.id, `别名「${raw}」被 ${prev} 与 ${cat.id} 双重登记`);
      claimed.set(norm, cat.id);
      assert.equal(idOf(raw), cat.id, `「${raw}」应路由到 ${cat.id}`);
    }
  }
});

test("设计类统一归入设计服务（海报/平面/Logo 不飘移）", () => {
  for (const raw of ["帮我设计一张活动促销海报", "平面设计", "海报设计", "Logo设计", "设计服务", "做一张海报", "LOGO"]) {
    assert.equal(idOf(raw), "design_service", raw);
  }
});

test("居家轻养老陪伴与陪伴交友严格区隔", () => {
  for (const raw of ["居家轻养老陪伴", "轻养老", "长辈陪伴", "陪老人散步", "居家养老照护"]) {
    assert.equal(idOf(raw), "elder_companion", raw);
  }
  for (const raw of ["陪伴交友", "陪玩社交", "找人陪逛街聊天", "约会看电影"]) {
    assert.equal(idOf(raw), "companion", raw);
  }
});

test("维修四路唯一路由：家电/装修/电脑装机/适老互不抢占", () => {
  assert.equal(idOf("家电维修"), "appliance_repair");
  assert.equal(idOf("维修"), "appliance_repair");
  assert.equal(idOf("水电维修"), "appliance_repair");
  assert.equal(idOf("装修施工"), "renovation");
  assert.equal(idOf("厨房水电改造"), "renovation");
  assert.equal(idOf("电脑装机维修"), "pc_assembly");
  assert.equal(idOf("笔记本维修清灰"), "pc_assembly");
  assert.equal(idOf("适老维修"), "aging_retrofit");
  assert.equal(idOf("卫生间扶手安装防滑改造"), "aging_retrofit");
});

test("陪护四名与收纳双归属唯一路由", () => {
  for (const raw of ["医疗陪护", "陪护看护", "看护陪诊", "陪诊陪护"]) assert.equal(idOf(raw), "care_companion", raw);
  // 第4B刀温和化新名归一（04B 胶囊 preset.category 口径）
  for (const raw of ["就医陪诊", "陪同看病", "陪同看病就医", "陪同就医"]) assert.equal(idOf(raw), "care_companion", raw);
  for (const raw of ["全屋整理收纳", "收纳整理", "衣柜收纳"]) assert.equal(idOf(raw), "home_organizing", raw);
  assert.equal(idOf("家政保洁"), "housekeeping");
  assert.equal(idOf("深度保洁"), "housekeeping");
});

test("宠物双 ID 与旧字符串同归唯一类目；按摩/跑腿/组局旧名兼容", () => {
  for (const raw of ["宠物寄养", "宠物寄养喂养", "pet-care-v1", "pet-boarding-v1", "PET_BOARDING", "pet_boarding", "遛狗"]) {
    assert.equal(idOf(raw), "pet_care", raw);
  }
  for (const raw of ["按摩", "上门按摩", "按摩推拿"]) assert.equal(idOf(raw), "massage", raw);
  for (const raw of ["跑腿代办", "同城跑腿", "跑腿"]) assert.equal(idOf(raw), "errand", raw);
  for (const raw of ["羽毛球约局", "组局社交", "组局搭子"]) assert.equal(idOf(raw), "meetup", raw);
  assert.equal(resolveCanonicalCategory("宠物寄养喂养")?.legacyAmmoIds.includes("pet-boarding-v1"), true);
});

test("未知类目与空输入回 null（不强塞）", () => {
  assert.equal(idOf("上门美甲"), null);
  assert.equal(idOf(""), null);
  assert.equal(idOf(null), null);
  assert.equal(idOf(undefined), null);
});
