import { describe, expect, it } from "vitest";
import { applyElderModeClass, ELDER_MODE_COOKIE_KEY, ELDER_MODE_STORAGE_KEY, parseElderModeCookie, readElderModePref, writeElderModePref } from "./elder-mode";

function memoryStorage(seed: Record<string, string> = {}) {
  const m = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe("批19A 长辈大字模式偏好", () => {
  it("缺省关；写入 1 后读到开；写 0 关", () => {
    const s = memoryStorage();
    expect(readElderModePref(s)).toBe(false);
    writeElderModePref(true, s);
    expect(readElderModePref(s)).toBe(true);
    writeElderModePref(false, s);
    expect(readElderModePref(s)).toBe(false);
    expect(readElderModePref(memoryStorage({ [ELDER_MODE_STORAGE_KEY]: "1" }))).toBe(true);
  });

  it("applyElderModeClass 同步根 class；无 DOM/存储异常不抛", () => {
    const classes = new Set<string>();
    const root = {
      classList: {
        toggle: (c: string, f?: boolean) => {
          if (f) classes.add(c);
          else classes.delete(c);
        },
      },
    };
    applyElderModeClass(true, root);
    expect(classes.has("elder-mode")).toBe(true);
    applyElderModeClass(false, root);
    expect(classes.has("elder-mode")).toBe(false);
    expect(() =>
      readElderModePref({
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {},
      }),
    ).not.toThrow();
  });

  it("UI 第 4 刀 cookie 解析：1 开 / 0 关 / 缺键 null（回落 localStorage）", () => {
    expect(parseElderModeCookie(`${ELDER_MODE_COOKIE_KEY}=1`)).toBe(true);
    expect(parseElderModeCookie(`foo=bar; ${ELDER_MODE_COOKIE_KEY}=0; x=1`)).toBe(false);
    expect(parseElderModeCookie("foo=bar")).toBeNull();
    expect(parseElderModeCookie("")).toBeNull();
    expect(parseElderModeCookie(null)).toBeNull();
    expect(ELDER_MODE_COOKIE_KEY).toBe("oto-elder-mode");
  });
});
