import { describe, expect, it } from "vitest";
import { findSlaBreachedContracts, slaPhaseMinutesForStage, type SlaContractRow } from "./sla-enforcer";

const NOW = Date.parse("2026-09-01T12:00:00.000Z");
const minsAgo = (m: number) => new Date(NOW - m * 60000).toISOString();

function row(over: Partial<SlaContractRow> = {}): SlaContractRow {
  return {
    id: "c1", demand_id: "d1", customer_id: "cu1", provider_id: "pr1",
    fund_status: "HELD", service_stage: 1, amount: 1000, protocol_id: "protocol_housekeeping",
    stage_entered_at: minsAgo(10), updated_at: minsAgo(10), created_at: minsAgo(60),
    ...over,
  };
}

describe("批13 SLA 纯判定（contracts + stage_entered_at）", () => {
  it("超时未出发（stage1，默认 30 分钟纪律）→ 违约", () => {
    const withResolver = (rows: SlaContractRow[]) =>
      findSlaBreachedContracts(rows, NOW, () => 30);
    expect(withResolver([row({ stage_entered_at: minsAgo(31) })])).toHaveLength(1);
    expect(withResolver([row({ stage_entered_at: minsAgo(29) })])).toHaveLength(0);
    expect(withResolver([row({ stage_entered_at: minsAgo(30) })])).toHaveLength(1);
  });

  it("安全护栏：非 HELD / 已出发后阶段 / 未决争议 / 时间不可解析 → 不误伤", () => {
    const r = () => 30;
    expect(findSlaBreachedContracts([row({ fund_status: "SETTLED", stage_entered_at: minsAgo(999) })], NOW, r)).toHaveLength(0);
    expect(findSlaBreachedContracts([row({ service_stage: 3, stage_entered_at: minsAgo(999) })], NOW, r)).toHaveLength(0);
    expect(findSlaBreachedContracts([row({ dispute_status: "OPEN", stage_entered_at: minsAgo(999) })], NOW, r)).toHaveLength(0);
    expect(findSlaBreachedContracts([row({ stage_entered_at: "garbage", updated_at: null, created_at: null })], NOW, r)).toHaveLength(0);
  });

  it("全站重整第3批：安灯暂停中不处置（即使超时）", () => {
    const r = () => 30;
    expect(findSlaBreachedContracts([row({ paused_at: minsAgo(1), stage_entered_at: minsAgo(999) })], NOW, r)).toHaveLength(0);
  });

  it("起点回落：stage_entered_at 缺席走 updated_at", () => {
    const rows = [row({ stage_entered_at: null, updated_at: minsAgo(45), created_at: minsAgo(5) })];
    const hits = findSlaBreachedContracts(rows, NOW, () => 30);
    expect(hits).toHaveLength(1);
    expect(hits[0].label).toBe("接单到出发");
  });

  it("真实协议投影可解析（housekeeping 必有 ACCEPTED 纪律分钟）", () => {
    const m = slaPhaseMinutesForStage("protocol_housekeeping", 1);
    expect(m != null && m > 0).toBe(true);
    expect(slaPhaseMinutesForStage("protocol_housekeeping", 5)).toBeNull();
    expect(slaPhaseMinutesForStage(null, 1)).toBeNull();
  });
});
