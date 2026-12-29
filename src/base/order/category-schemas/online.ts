/** 纯线上域 Canonical Schema 分片：设计服务/视频剪辑/文案写作。 */
import type { CategorySchemaDef } from "./types";

export const DESIGN_SERVICE_SCHEMA: CategorySchemaDef = {
  categoryId: "design_service",
  slots: [
    { key: "delivery_format", label: "交付方式", widget: "chips", required: true, options: ["源文件交付", "在线预览交付", "源文件加预览"], step: 1 },
    { key: "poster_size", label: "尺寸要求", widget: "chips", required: true, options: ["A4竖版", "A3竖版", "横版海报", "正方形"], step: 2 },
    { key: "visual_style", label: "视觉风格", widget: "chips", required: true, options: ["简约大气", "活泼卡通", "高级质感", "国潮风"], step: 2 },
    { key: "core_copy", label: "核心文案", widget: "text", required: true, options: [], step: 2 },
    { key: "color_pref", label: "主色调", widget: "chips", required: false, options: ["红色系", "蓝色系", "绿色系", "黑白极简"], step: 3 },
    { key: "audience", label: "目标人群", widget: "chips", required: false, options: ["门店顾客", "年轻学生", "上班族", "儿童家长"], step: 3 },
    { key: "tone_style", label: "文案语气", widget: "chips", required: false, options: ["亲切口语", "正式专业", "幽默风趣"], step: 3 },
    { key: "deadline", label: "交付时间", widget: "time_slot", required: false, options: ["1天内", "3天内", "1周内"], step: 3 },
  ],
};

export const VIDEO_EDITING_SCHEMA: CategorySchemaDef = {
  categoryId: "video_editing",
  slots: [
    { key: "video_format", label: "成片格式", widget: "chips", required: true, options: ["竖版短视频", "横版视频", "方形视频"], step: 1 },
    { key: "video_length", label: "视频时长", widget: "chips", required: true, options: ["15秒", "30秒", "60秒"], step: 1 },
    { key: "material_source", label: "素材情况", widget: "chips", required: true, options: ["我已有素材", "素材待拍", "简单混剪"], step: 2 },
    { key: "subtitle_needed", label: "字幕配音", widget: "toggle", required: false, options: ["需要字幕配音", "不需要"], step: 3 },
    { key: "deadline", label: "交付时间", widget: "time_slot", required: false, options: ["1天内", "3天内", "1周内"], step: 3 },
  ],
};

export const COPYWRITING_SCHEMA: CategorySchemaDef = {
  categoryId: "copywriting",
  slots: [
    { key: "copy_type", label: "文案类型", widget: "chips", required: true, options: ["品牌介绍", "活动促销", "朋友圈短文", "产品详情"], step: 1 },
    { key: "core_info", label: "核心信息", widget: "text", required: true, options: [], step: 2 },
    { key: "tone_style", label: "文案语气", widget: "chips", required: false, options: ["亲切口语", "正式专业", "幽默风趣"], step: 3 },
    { key: "deadline", label: "交付时间", widget: "time_slot", required: false, options: ["1天内", "3天内", "1周内"], step: 3 },
  ],
};
