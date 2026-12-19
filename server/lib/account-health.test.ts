import { describe, expect, it } from "vitest";
import { createAccountFailureTracker } from "#server/lib/account-health";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const makeTracker = () =>
  createAccountFailureTracker({ threshold: 3, cooldownMs: 6 * HOUR });

describe("账号失败追踪器（告警阈值与去重）", () => {
  it("未达阈值不告警，并累计连续失败次数", () => {
    const t = makeTracker();
    expect(t.recordFailure(1, 0)).toEqual({ failures: 1, notify: false });
    expect(t.recordFailure(1, 5 * MINUTE)).toEqual({
      failures: 2,
      notify: false,
    });
    expect(t.recordFailure(1, 10 * MINUTE)).toEqual({
      failures: 3,
      notify: true,
    });
  });

  it("持续失败时冷却期内不重复告警，冷却期过后再次告警", () => {
    const t = makeTracker();
    t.recordFailure(1, 0);
    t.recordFailure(1, 5 * MINUTE);
    expect(t.recordFailure(1, 10 * MINUTE).notify).toBe(true);

    // 之后每 5 分钟失败一次，直到 6 小时冷却期结束前都不告警
    for (let m = 15; m < 6 * 60 + 10; m += 5) {
      expect(t.recordFailure(1, m * MINUTE).notify).toBe(false);
    }
    expect(t.recordFailure(1, (6 * 60 + 10) * MINUTE).notify).toBe(true);
  });

  it("成功一次即清零，重新从 0 开始计数", () => {
    const t = makeTracker();
    t.recordFailure(1);
    t.recordFailure(1);
    t.recordSuccess(1);
    expect(t.recordFailure(1)).toEqual({ failures: 1, notify: false });
  });

  it("各账号独立计数", () => {
    const t = makeTracker();
    t.recordFailure(1);
    t.recordFailure(1);
    expect(t.recordFailure(2).notify).toBe(false);
    expect(t.recordFailure(1)).toEqual({ failures: 3, notify: true });
  });
});
