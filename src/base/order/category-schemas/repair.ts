/** 维修装修域 Canonical Schema 分片：适老维修/家电维修/装修维修/电脑装机。 */
import { HOME_RULES_OPTIONS, type CategorySchemaDef } from "./types";

export const AGING_RETROFIT_SCHEMA: CategorySchemaDef = {
  categoryId: "aging_retrofit",
  slots: [
    { key: "renovation_area", label: "改造部位", widget: "chips", required: true, options: ["卫生间", "厨房", "卧室", "入口玄关"], step: 1 },
    { key: "work_type", label: "施工类型", widget: "chips", required: true, options: ["安装扶手", "防滑改造", "门窗维修", "电路检修"], step: 1 },
    { key: "safety_needs", label: "安全需求", widget: "chips", required: true, options: ["防滑扶手", "无障碍通道", "紧急呼叫", "防跌倒照明"], step: 2 },
    { key: "door_circuit", label: "门窗电路", widget: "chips", required: true, options: ["门把手更换", "电路增容", "照明改造", "暂不涉及"], step: 2 },
    { key: "deadline", label: "工期要求", widget: "time_slot", required: false, options: ["1天内", "3天内", "一周内"], step: 3 },
    { key: "home_rules", label: "居家禁忌", widget: "chips", required: false, options: [...HOME_RULES_OPTIONS], multiple: true, step: 5 },
  ],
};

export const APPLIANCE_REPAIR_SCHEMA: CategorySchemaDef = {
  categoryId: "appliance_repair",
  slots: [
    { key: "applianceType", label: "故障设备", widget: "chips", required: true, options: ["空调", "洗衣机", "冰箱", "油烟机", "燃气灶", "其他"], step: 1 },
    { key: "fault", label: "故障现象", widget: "text", required: true, options: [], step: 1 },
    { key: "parts", label: "配件方式", widget: "chips", required: false, options: ["师傅带配件", "对方购配件"], step: 2 },
    { key: "home_rules", label: "居家禁忌", widget: "chips", required: false, options: [...HOME_RULES_OPTIONS], multiple: true, step: 5 },
  ],
};

export const RENOVATION_SCHEMA: CategorySchemaDef = {
  categoryId: "renovation",
  slots: [
    { key: "workArea", label: "作业区域", widget: "text", required: true, options: [], step: 2 },
    { key: "materials", label: "材料方式", widget: "chips", required: true, options: ["包工包料", "自带材料只人工", "现场商量"], step: 2 },
    { key: "highRiskWork", label: "高风险活", widget: "chips", required: true, options: ["不涉及", "涉及高压电工", "涉及高空作业"], step: 2 },
    { key: "warranty", label: "质保需求", widget: "time_slot", required: false, options: ["一周内完工", "质保1年", "质保2年以上"], step: 5 },
  ],
};

export const PC_ASSEMBLY_SCHEMA: CategorySchemaDef = {
  categoryId: "pc_assembly",
  slots: [
    { key: "deviceType", label: "设备类型", widget: "chips", required: true, options: ["台式机装机", "笔记本维修", "清灰换硅脂", "系统重装"], step: 1 },
    { key: "parts", label: "配件方式", widget: "chips", required: true, options: ["师傅自带配件", "我已购好配件", "现场商量"], step: 2 },
    { key: "fault", label: "故障情况", widget: "text", required: false, options: [], step: 2 },
    { key: "testRequired", label: "测试验收", widget: "chips", required: false, options: ["开机点亮测试", "跑分烤机测试", "系统重装并装驱动"], step: 3 },
  ],
};
