/** 系统预设头像白名单（模块1）：8 款配色几何头像，枚举值落 profiles.avatar_preset，零内容审核。 */
export interface AvatarPresetDef {
  key: string;
  label: string;
  from: string;
  to: string;
  ink: string;
}

export const AVATAR_PRESETS: AvatarPresetDef[] = [
  { key: "mint", label: "薄荷绿", from: "#58cc02", to: "#a5e85d", ink: "#1c1c1c" },
  { key: "sky", label: "天空蓝", from: "#1cb0f6", to: "#7dd7fc", ink: "#ffffff" },
  { key: "lemon", label: "柠檬黄", from: "#ffc800", to: "#ffe27a", ink: "#4b4b4b" },
  { key: "coral", label: "珊瑚橙", from: "#ff9600", to: "#ffb84d", ink: "#ffffff" },
  { key: "lilac", label: "丁香紫", from: "#a560e8", to: "#cda0f5", ink: "#ffffff" },
  { key: "sand", label: "暖沙米", from: "#e8d5b5", to: "#f5ecd9", ink: "#4b4b4b" },
  { key: "ocean", label: "深海蓝", from: "#1899d6", to: "#4fc3f7", ink: "#ffffff" },
  { key: "grape", label: "葡萄紫", from: "#7c3aed", to: "#a78bfa", ink: "#ffffff" },
];

export const DEFAULT_AVATAR_PRESET = "mint";

export function isAvatarPreset(key: unknown): key is string {
  return typeof key === "string" && AVATAR_PRESETS.some((p) => p.key === key);
}

export function avatarPresetOf(key: unknown): AvatarPresetDef {
  return AVATAR_PRESETS.find((p) => p.key === key) ?? AVATAR_PRESETS[0];
}
