/** 人身服务域 Canonical Schema 分片：看护陪诊/上门按摩/组局社交/陪伴交友。 */
import { HOME_RULES_OPTIONS, type CategorySchemaDef } from "./types";

export const CARE_COMPANION_SCHEMA: CategorySchemaDef = {
  categoryId: "care_companion",
  slots: [
    { key: "careType", label: "照护类型", widget: "chips", required: true, options: ["日常照护", "病人陪护", "术后康复护理"], step: 1 },
    { key: "patientInfo", label: "病人情况", widget: "text", required: true, options: [], step: 2 },
    { key: "preference", label: "人员偏好", widget: "chips", required: false, options: ["不限性别", "同性别优先", "有经验优先"], step: 2 },
    { key: "hospital", label: "就诊医院", widget: "text", required: true, options: [], step: 3 },
    { key: "duration", label: "服务时长", widget: "time_slot", required: true, options: ["半天", "一天", "连续几天"], step: 3 },
    { key: "home_rules", label: "居家禁忌", widget: "chips", required: false, options: [...HOME_RULES_OPTIONS], multiple: true, step: 5 },
  ],
};

export const MASSAGE_SCHEMA: CategorySchemaDef = {
  categoryId: "massage",
  slots: [
    { key: "serviceItem", label: "服务项目", widget: "chips", required: true, options: ["肩颈调理", "全身推拿", "运动放松", "全身SPA"], step: 1 },
    { key: "duration", label: "服务时长", widget: "chips", required: true, options: ["45分钟", "60分钟", "90分钟", "120分钟"], step: 1 },
    { key: "contraindication", label: "禁忌部位", widget: "chips", required: false, options: ["没有", "腰部不适", "颈部不适"], step: 2 },
    { key: "therapistPref", label: "技师偏好", widget: "chips", required: false, options: ["不限", "女性技师优先", "男性技师优先"], step: 2 },
    { key: "supplies", label: "耗材准备", widget: "toggle", required: false, options: ["技师自带耗材", "自己准备"], step: 5 },
  ],
};

export const MEETUP_SCHEMA: CategorySchemaDef = {
  categoryId: "meetup",
  slots: [
    { key: "activityType", label: "局型", widget: "chips", required: true, options: ["桌游", "剧本杀", "观影", "饭局"], step: 1 },
    { key: "peopleCount", label: "预计人数", widget: "number_step", required: true, options: [], step: 2 },
    { key: "duration", label: "服务时长", widget: "time_slot", required: false, options: ["2小时内", "半天", "一天"], step: 2 },
  ],
};

export const COMPANION_SCHEMA: CategorySchemaDef = {
  categoryId: "companion",
  slots: [
    { key: "activityType", label: "活动类型", widget: "chips", required: true, options: ["陪逛街", "陪看电影", "聊天陪伴", "桌游陪玩"], step: 1 },
    { key: "duration", label: "服务时长", widget: "time_slot", required: true, options: ["2小时", "半天", "一天"], step: 1 },
    { key: "preference", label: "陪伴偏好", widget: "chips", required: false, options: ["不限", "同性别优先", "爱好相投"], step: 2 },
    { key: "safetyNote", label: "安全说明", widget: "text", required: false, options: [], step: 5 },
  ],
};
