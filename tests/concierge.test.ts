/**
 * 小肥肥管家第 1 切片考卷：纯逻辑（记忆识别/意图判定/模板回落）、
 * SSE 分片解析、家庭摘要脱敏、用户/游客隔离存储与登录平滑迁移。
 * 不触达任何 LLM/DB/网络。
 */
import { describe, expect, it } from "vitest";
import { emptyDraft } from "@/base/order/publish-draft";
import {
  buildFallbackReply,
  buildHouseholdPromptLines,
  detectMemorySuggestion,
  formatSseEvent,
  guidedValueMap,
  isServiceIntent,
  parseSseDelta,
  sanitizeHouseholdSummary,
} from "@/lib/concierge/logic";
import {
  loadState,
  migrateGuestToUser,
  saveState,
  scopeKeyFor,
  trimMessages,
  type KeyValueStorage,
} from "@/lib/concierge/storage";
import type { ConciergeMessage, ConciergePersistedState } from "@/lib/concierge/types";

class FakeStorage implements KeyValueStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function sampleState(overrides: Partial<ConciergePersistedState> = {}): ConciergePersistedState {
  return {
    version: 1,
    butlerName: "小肥肥",
    messages: [{ id: "m1", role: "user", content: "帮我约保洁", ts: 1 }],
    sideTopics: [],
    currentDraft: emptyDraft(),
    guidedFields: [],
    householdGroupId: null,
    preferFixedProvider: true,
    mainThreadId: null,
    ...overrides,
  };
}

describe("detectMemorySuggestion", () => {
  it("记住家里养猫 → pets", () => {
    const r = detectMemorySuggestion("记住我家有只猫，怕生");
    expect(r?.key).toBe("pets");
    expect(r?.label).toContain("宠物");
  });

  it("不要抽烟的师傅 → taboos", () => {
    expect(detectMemorySuggestion("不要抽烟的师傅")?.key).toBe("taboos");
  });

  it("爸妈下午两点午休 → homeNotes", () => {
    expect(detectMemorySuggestion("爸妈下午两点要午休")?.key).toBe("homeNotes");
  });

  it("纯服务需求不误判为记忆", () => {
    expect(detectMemorySuggestion("帮我约一次保洁")).toBeNull();
    expect(detectMemorySuggestion("明天找人上门维修空调")).toBeNull();
  });
});

describe("isServiceIntent", () => {
  it("服务关键词命中", () => {
    expect(isServiceIntent("帮我约一次精致家政保洁")).toBe(true);
    expect(isServiceIntent("需要人陪同就医跑腿")).toBe(true);
  });

  it("已有草稿类目时延续也算服务意图", () => {
    expect(isServiceIntent("预算三百左右", "家政保洁")).toBe(true);
  });

  it("纯记录偏好且无草稿类目时不算服务意图", () => {
    expect(isServiceIntent("记住我家有猫")).toBe(false);
  });
});

describe("parseSseDelta / formatSseEvent", () => {
  it("抽取 delta 文本增量并跳过 DONE 与坏包", () => {
    const chunk = [
      'data: {"choices":[{"delta":{"content":"好的，"}}]}',
      'data: {"choices":[{"delta":{"content":"我来核对。"}}]}',
      "data: [DONE]",
      "data: 不是JSON",
      ":heartbeat",
    ].join("\n");
    expect(parseSseDelta(chunk)).toEqual(["好的，", "我来核对。"]);
  });

  it("兼容 message.content 整段回放", () => {
    expect(parseSseDelta('data: {"choices":[{"message":{"content":"整段回复"}}]}')).toEqual(["整段回复"]);
  });

  it("formatSseEvent 产出标准帧", () => {
    expect(formatSseEvent("done", { ok: true })).toBe('event: done\ndata: {"ok":true}\n\n');
  });
});

describe("sanitizeHouseholdSummary", () => {
  it("精确门牌与手机号脱敏、白名单外键丢弃", () => {
    const out = sanitizeHouseholdSummary({
      address: "朝阳区幸福家园3号楼2单元802室",
      taboos: "不要抽烟，联系电话13812345678",
      secretToken: "不应保留",
      pets: "我家有猫",
    });
    expect(out.address).toContain("朝阳区");
    expect(out.address).not.toContain("802");
    expect(out.address).not.toContain("3号楼");
    expect(out.taboos).not.toContain("13812345678");
    expect(out.taboos).toContain("不要抽烟");
    expect(out.secretToken).toBeUndefined();
    expect(out.pets).toBe("我家有猫");
  });

  it("脱敏摘要可拼提示词行", () => {
    const lines = buildHouseholdPromptLines({ pets: "我家有猫" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("家中宠物");
  });
});

describe("buildFallbackReply / guidedValueMap", () => {
  it("记忆场景回落确认句含管家名", () => {
    const reply = buildFallbackReply({
      butlerName: "小肥肥",
      memorySuggestion: detectMemorySuggestion("记住我家有猫"),
      isService: false,
    });
    expect(reply).toContain("小肥肥记下了");
  });

  it("服务场景回落带上追问", () => {
    const reply = buildFallbackReply({ butlerName: "小肥肥", isService: true, question: "大概什么时候需要服务？" });
    expect(reply).toContain("大概什么时候需要服务？");
  });

  it("guidedValueMap 只保留已填值", () => {
    const map = guidedValueMap([
      { key: "a", question: "时间", options: [], required: true, value: "明天下午" },
      { key: "b", question: "区域", options: [], required: true, value: "" },
    ]);
    expect(map).toEqual({ a: "明天下午" });
  });
});

describe("storage 隔离与迁移", () => {
  it("scopeKeyFor 按用户/游客分键", () => {
    expect(scopeKeyFor(null)).toBe("concierge:v1:guest");
    expect(scopeKeyFor("")).toBe("concierge:v1:guest");
    expect(scopeKeyFor(" u-1 ")).toBe("concierge:v1:u-1");
  });

  it("trimMessages 限量并过滤脏条目", () => {
    const msgs = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, role: "user" as const, content: `c${i}`, ts: i }));
    const trimmed = trimMessages(msgs);
    expect(trimmed).toHaveLength(120);
    expect(trimmed[0]?.id).toBe("m30");
  });

  it("save/load 按作用域往返且互不串扰", () => {
    const storage = new FakeStorage();
    expect(saveState(null, sampleState(), storage)).toBe(true);
    expect(saveState("user-9", sampleState({ butlerName: "阿管" }), storage)).toBe(true);
    expect(loadState(null, storage)?.messages).toHaveLength(1);
    expect(loadState("user-9", storage)?.butlerName).toBe("阿管");
    expect(loadState("user-other", storage)).toBeNull();
  });

  it("登录迁移：游客态迁入用户键并清游客键", () => {
    const storage = new FakeStorage();
    saveState(null, sampleState({ butlerName: "小肥肥" }), storage);
    const migrated = migrateGuestToUser("user-1", storage);
    expect(migrated?.butlerName).toBe("小肥肥");
    expect(loadState("user-1", storage)?.messages).toHaveLength(1);
    expect(loadState(null, storage)).toBeNull();
  });

  it("登录迁移：用户键已有对话时不被游客态覆盖", () => {
    const storage = new FakeStorage();
    const userMsg: ConciergeMessage = { id: "u1", role: "user", content: "用户键里的对话", ts: 2 };
    saveState("user-2", sampleState({ messages: [userMsg] }), storage);
    saveState(null, sampleState(), storage);
    const resolved = migrateGuestToUser("user-2", storage);
    expect(resolved?.messages[0]?.content).toBe("用户键里的对话");
  });
});
