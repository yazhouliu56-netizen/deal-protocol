/** 居家域 Canonical Schema 分片：家政保洁/居家轻养老/同城跑腿/全屋收纳/宠物寄养。 */
import { HOME_RULES_OPTIONS, type CategorySchemaDef } from "./types";

export const HOUSEKEEPING_SCHEMA: CategorySchemaDef = {
  categoryId: "housekeeping",
  slots: [
    { key: "scope", label: "保洁范围", widget: "chips", required: true, options: ["厨房深度保洁", "全屋保洁", "收纳整理"], step: 1 },
    { key: "duration", label: "服务时长", widget: "time_slot", required: true, options: ["2小时", "半天", "一天"], step: 1 },
    { key: "tools", label: "工具准备", widget: "toggle", required: false, options: ["自带工具", "对方提供"], step: 5 },
    { key: "home_rules", label: "居家禁忌", widget: "chips", required: false, options: [...HOME_RULES_OPTIONS], multiple: true, step: 5 },
  ],
};

export const ELDER_COMPANION_SCHEMA: CategorySchemaDef = {
  categoryId: "elder_companion",
  slots: [
    { key: "duration", label: "服务时长", widget: "time_slot", required: true, options: ["2小时", "半天", "一天", "连续多天"], step: 1 },
    { key: "elder_mobility", label: "行动情况", widget: "chips", required: true, options: ["可自理", "需搀扶", "坐轮椅", "卧床"], step: 1 },
    { key: "care_focus", label: "照护重点", widget: "chips", required: true, options: ["陪聊天散步", "协助起居", "陪诊陪检", "提醒吃药"], step: 2 },
    { key: "companionship", label: "陪伴方式", widget: "chips", required: false, options: ["聊天陪伴", "散步活动", "读书看报", "陪逛买菜", "教长辈用手机挂号与防骗"], step: 2 },
    { key: "home_rules", label: "居家禁忌", widget: "chips", required: false, options: [...HOME_RULES_OPTIONS], multiple: true, step: 5 },
  ],
};

export const ERRAND_SCHEMA: CategorySchemaDef = {
  categoryId: "errand",
  slots: [
    { key: "itemInfo", label: "物品情况", widget: "chips", required: true, options: ["普通物品", "一般贵重", "易碎品"], step: 2 },
    { key: "weight", label: "物品重量", widget: "chips", required: false, options: ["5kg以内", "5-15kg", "15kg以上"], step: 2 },
    { key: "fragileConfirm", label: "易碎确认", widget: "toggle", required: false, options: ["易碎轻拿轻放", "不怕磕碰"], step: 2 },
    { key: "contactMethod", label: "交接方式", widget: "chips", required: true, options: ["当面交接", "放驿站/前台", "电话联系我"], step: 2 },
    { key: "pickupAddress", label: "取件地址", widget: "text", required: true, options: [], step: 3 },
    { key: "deliveryAddress", label: "送达地址", widget: "text", required: true, options: [], step: 3 },
    { key: "deadline", label: "期望时限", widget: "time_slot", required: false, options: ["1小时内", "半天内", "当天内"], step: 3 },
  ],
};

export const HOME_ORGANIZING_SCHEMA: CategorySchemaDef = {
  categoryId: "home_organizing",
  slots: [
    { key: "scope", label: "整理区域", widget: "chips", required: true, options: ["全屋整理", "衣柜收纳", "厨房收纳", "搬家后归置"], step: 1 },
    { key: "duration", label: "服务时长", widget: "time_slot", required: true, options: ["2小时", "半天", "一天"], step: 1 },
    { key: "supplies", label: "收纳耗材", widget: "chips", required: false, options: ["师傅自带收纳盒", "我已备好", "需要时现场买"], step: 5 },
  ],
};

export const PET_CARE_SCHEMA: CategorySchemaDef = {
  categoryId: "pet_care",
  slots: [
    { key: "petType", label: "宠物类型", widget: "chips", required: true, options: ["猫咪", "狗狗", "其他小宠"], step: 1 },
    { key: "careMode", label: "照护方式", widget: "chips", required: true, options: ["寄养到师傅家", "上门喂养", "遛狗"], step: 1 },
    { key: "duration", label: "服务时长", widget: "time_slot", required: false, options: ["1天", "3天", "7天以上"], step: 2 },
    { key: "feedingInfo", label: "喂养说明", widget: "text", required: false, options: [], step: 5 },
  ],
};
