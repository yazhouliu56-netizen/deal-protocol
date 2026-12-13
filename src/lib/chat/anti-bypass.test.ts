import { describe, it, expect, vi } from "vitest";
import { detectBypassRisk } from "./anti-bypass";
import { writeSystemEvent } from "./system-event";

describe("detectBypassRisk（防逃单温柔检测）", () => {
  it("命中脱离平台私下交易话术", () => {
    expect(detectBypassRisk("加微信私转吧，省得手续费").flagged).toBe(true);
    expect(detectBypassRisk("别走平台了，线下付款给我").flagged).toBe(true);
    expect(detectBypassRisk("取消订单后直接转账给我就行").flagged).toBe(true);
  });

  it("正常留电话/门牌约定见面不误杀", () => {
    expect(detectBypassRisk("我电话13800138000，到了打给我，门牌号在合同里").flagged).toBe(false);
    expect(detectBypassRisk("师傅您好，我在幸福家园3号楼，慢点没关系").flagged).toBe(false);
    expect(detectBypassRisk("").flagged).toBe(false);
    // 模块6：「联系我」移出意图词后，正常联系表达零误伤
    expect(detectBypassRisk("留个电话联系我确认门牌，到了打给我").flagged).toBe(false);
    expect(detectBypassRisk("电话联系我一下，我把停车位告诉你").flagged).toBe(false);
  });
});

describe("writeSystemEvent（失败绝不阻塞主链）", () => {
  it("写入失败只告警不抛错", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fakeSvc = {
      from: () => ({
        insert: async () => ({ error: { message: "db down" } }),
      }),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(writeSystemEvent("ct1", "托管生效", fakeSvc as any)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("成功写入 system_event 行", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const fakeSvc = {
      from: () => ({
        insert: async (row: Record<string, unknown>) => {
          inserted.push(row);
          return { error: null };
        },
      }),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await writeSystemEvent("ct1", "全款已由平台担保托管，合同进入履约。", fakeSvc as any);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].msg_type).toBe("system_event");
    expect(inserted[0].sender_role).toBe("system");
    expect(inserted[0].sender_id).toBeNull();
  });
});
