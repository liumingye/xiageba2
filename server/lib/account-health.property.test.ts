/**
 * 账号健康检查失败计数的属性测试。
 *
 * 覆盖的历史修复：
 * - 66b4d27a「定时任务健壮性：账号告警加阈值与去重」：
 *   旧实现任一瞬时错误（网络抖动 / 厂商限流）都会推送「账号失效」，且每轮重复。
 *   修复后：连续失败达到阈值才告警，同一账号冷却期内不重复告警，成功一次即清零。
 *
 * 属性用「参考模型」对照实现：对任意事件序列（任意账号、任意时间间隔、
 * 任意成功/失败穿插），返回的 failures 与 notify 都与规范逐点一致；
 * 并额外锁定两条安全性质：未达阈值绝不告警、冷却期内绝不二次告警。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { createAccountFailureTracker } from "#server/lib/account-health";

const RUNS = { numRuns: 300 };

interface Event {
  accountId: number;
  kind: "fail" | "success";
  /** 距上一次事件的毫秒数 */
  dt: number;
}

const ACCOUNTS = [1, 2, 3] as const;

const eventArb = fc.record({
  accountId: fc.constantFrom(...ACCOUNTS),
  kind: fc.constantFrom("fail" as const, "success" as const),
  dt: fc.integer({ min: 0, max: 90 * 60 * 1000 }),
});

const timelineArb = fc.array(eventArb, { maxLength: 40 });

const optionsArb = fc.record({
  threshold: fc.integer({ min: 1, max: 5 }),
  cooldownMs: fc.constantFrom(0, 1, 60_000, 6 * 60 * 60 * 1000),
});

/** 与源码注释语义一致的参考模型 */
function createModel(threshold: number, cooldownMs: number) {
  const records = new Map<number, { failures: number; notifiedAt: number }>();

  return {
    failure(accountId: number, now: number) {
      const failures = (records.get(accountId)?.failures ?? 0) + 1;

      if (failures < threshold) {
        records.set(accountId, { failures, notifiedAt: 0 });
        return { failures, notify: false };
      }

      const previous = records.get(accountId)?.notifiedAt ?? 0;
      if (previous && now - previous < cooldownMs) {
        records.set(accountId, { failures, notifiedAt: previous });
        return { failures, notify: false };
      }

      records.set(accountId, { failures, notifiedAt: now });
      return { failures, notify: true };
    },
    success(accountId: number) {
      records.delete(accountId);
    },
  };
}

describe("失败计数 / 告警去重与参考模型逐点一致", () => {
  it("任意事件序列：failures 与 notify 恒等于规范行为", () => {
    fc.assert(
      fc.property(optionsArb, timelineArb, (options, timeline) => {
        const tracker = createAccountFailureTracker(options);
        const model = createModel(options.threshold, options.cooldownMs);

        let now = 1_000_000_000;
        const lastNotifyAt = new Map<number, number>();

        for (const event of timeline) {
          now += event.dt;

          if (event.kind === "success") {
            tracker.recordSuccess(event.accountId);
            model.success(event.accountId);
            // 成功清零后冷却也重新开始：下一次告警不受历史告警时间约束
            lastNotifyAt.delete(event.accountId);
            continue;
          }

          const actual = tracker.recordFailure(event.accountId, now);
          const expected = model.failure(event.accountId, now);

          expect(actual).toEqual(expected);

          // 安全性质 1：未达阈值绝不告警
          if (actual.notify) {
            expect(actual.failures).toBeGreaterThanOrEqual(options.threshold);

            // 安全性质 2：同一账号冷却期内绝不二次告警
            const previous = lastNotifyAt.get(event.accountId);
            if (previous !== undefined && options.cooldownMs > 0) {
              expect(now - previous).toBeGreaterThanOrEqual(options.cooldownMs);
            }
            lastNotifyAt.set(event.accountId, now);
          }
        }
      }),
      RUNS,
    );
  });

  it("成功一次即清零：后续失败从 1 重新计数", () => {
    fc.assert(
      fc.property(
        optionsArb,
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 0, max: 3 * 60 * 60 * 1000 }),
        (options, failuresBefore, elapsed) => {
          const tracker = createAccountFailureTracker(options);
          let now = 1_000_000_000;

          for (let i = 0; i < failuresBefore; i++) {
            now += 1000;
            tracker.recordFailure(1, now);
          }

          tracker.recordSuccess(1);
          now += elapsed;

          expect(tracker.recordFailure(1, now)).toEqual({
            failures: 1,
            // 成功清零后没有历史 notifiedAt，阈值 1 时首次失败立即告警
            notify: options.threshold <= 1,
          });
        },
      ),
      RUNS,
    );
  });

  it("不同账号的记录互相独立", () => {
    fc.assert(
      fc.property(optionsArb, timelineArb, (options, timeline) => {
        // 全量 tracker 接收所有账号的事件；隔离 tracker 只接收账号 2 的事件。
        // 两者对账号 2 的输出必须逐点一致。
        const tracker = createAccountFailureTracker(options);
        const isolated = createAccountFailureTracker(options);

        let now = 1_000_000_000;
        for (const event of timeline) {
          now += event.dt;

          if (event.kind === "success") {
            tracker.recordSuccess(event.accountId);
            if (event.accountId === 2) isolated.recordSuccess(2);
            continue;
          }

          const actual = tracker.recordFailure(event.accountId, now);
          if (event.accountId === 2) {
            expect(actual).toEqual(isolated.recordFailure(2, now));
          }
        }

        now += 1000;
        expect(tracker.recordFailure(2, now)).toEqual(
          isolated.recordFailure(2, now),
        );
      }),
      { numRuns: 200 },
    );
  });
});

describe("历史反例（回归锚点）", () => {
  it("单次瞬时失败在阈值 2 下不告警，连续第二次才告警", () => {
    const tracker = createAccountFailureTracker({
      threshold: 2,
      cooldownMs: 60 * 60 * 1000,
    });
    expect(tracker.recordFailure(1, 1_000)).toEqual({ failures: 1, notify: false });
    expect(tracker.recordFailure(1, 2_000)).toEqual({ failures: 2, notify: true });
  });

  it("冷却期内重复失败不重复告警，冷却结束后才再次告警", () => {
    const cooldown = 60 * 60 * 1000;
    const tracker = createAccountFailureTracker({ threshold: 1, cooldownMs: cooldown });

    expect(tracker.recordFailure(1, 0 + 1).notify).toBe(true);
    expect(tracker.recordFailure(1, 10 * 60 * 1000)).toEqual({
      failures: 2,
      notify: false,
    });
    // 距上次告警正好达到冷却时长（跨过边界）才再次告警
    expect(tracker.recordFailure(1, 1 + cooldown)).toEqual({
      failures: 3,
      notify: true,
    });
  });

  it("成功一次后清零，不会因为历史失败累计而误报", () => {
    const tracker = createAccountFailureTracker({
      threshold: 3,
      cooldownMs: 0,
    });
    tracker.recordFailure(1, 1_000);
    tracker.recordFailure(1, 2_000);
    tracker.recordSuccess(1);
    expect(tracker.recordFailure(1, 3_000)).toEqual({ failures: 1, notify: false });
  });
});
