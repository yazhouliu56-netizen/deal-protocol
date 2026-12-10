/**
 * 从协议行 category_fields 中提取人类可读的行业侧重点摘要（供服务方大厅卡片展示）。
 * 只输出场景名、标签与用户已选值文案；原始内部 key 与枚举永不上屏。
 */
export interface DomainFocusSummary {
  scene: string | null;
  tags: string[];
  values: string[];
}

function strList(v: unknown, max = 4): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    if (out.length >= max) break;
  }
  return out;
}

export function extractDomainFocus(categoryFields: unknown): DomainFocusSummary | null {
  if (!categoryFields || typeof categoryFields !== "object") return null;
  const cf = categoryFields as Record<string, unknown>;
  const bp = (cf.bizParams ?? {}) as Record<string, unknown>;
  const df = (bp.domainFocus ?? null) as Record<string, unknown> | null;
  if (!df || typeof df !== "object") return null;
  const scene = typeof df.scene === "string" && df.scene.trim() ? df.scene.trim() : null;
  const tags = strList(df.focusTags, 4);
  const guided = (df.guided ?? {}) as Record<string, unknown>;
  const values = Object.values(guided)
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim())
    .slice(0, 4);
  if (!scene && tags.length === 0 && values.length === 0) return null;
  return { scene, tags, values };
}
