import { avatarPresetOf } from "@/lib/avatar-presets";

/** 预设系统头像徽章：配色几何底 + 首字母（白名单 preset 来自 profiles.avatar_preset）。 */
export default function AvatarPreset({
  preset,
  label,
  size = 40,
}: {
  preset?: string | null;
  label?: string | null;
  size?: number;
}) {
  const p = avatarPresetOf(preset);
  const initial = (label?.trim()?.[0] ?? "?").toUpperCase();
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-bold shadow-sm"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${p.from}, ${p.to})`,
        color: p.ink,
        fontSize: Math.max(12, Math.round(size * 0.42)),
      }}
    >
      {initial}
    </span>
  );
}
