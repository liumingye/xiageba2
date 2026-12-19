/**
 * 账号健康检查的失败计数与告警去重（纯逻辑，进程内状态）。
 *
 * adapter.check 抛出的错误没有统一类型，无法区分登录过期与网络抖动 / 厂商限流，
 * 因此不按错误分类，而是按「连续失败次数」判定，成功一次即清零。
 *
 * 局限：状态只在进程内存。重启后计数从 0 开始（告警最多晚 threshold 个周期），
 * 多实例部署时各实例独立计数——两者都只会让告警延迟，不会造成误报。
 */

export interface FailureTrackerOptions {
  /** 连续失败达到该次数才告警 */
  threshold: number;
  /** 两次告警之间的最小间隔（毫秒） */
  cooldownMs: number;
}

export interface FailureRecord {
  failures: number;
  /** 上次告警的时间戳（毫秒），0 表示尚未告警 */
  notifiedAt: number;
}

export interface AccountFailureTracker {
  /** 记录一次失败，返回当前连续失败次数及本次是否应当告警 */
  recordFailure(accountId: number, now?: number): {
    failures: number;
    notify: boolean;
  };
  recordSuccess(accountId: number): void;
}

export function createAccountFailureTracker(
  opts: FailureTrackerOptions,
): AccountFailureTracker {
  const records = new Map<number, FailureRecord>();

  return {
    recordFailure(accountId: number, now = Date.now()) {
      const failures = (records.get(accountId)?.failures ?? 0) + 1;
      const record: FailureRecord = { failures, notifiedAt: 0 };

      if (failures < opts.threshold) {
        records.set(accountId, record);
        return { failures, notify: false };
      }

      const previous = records.get(accountId)?.notifiedAt ?? 0;
      if (previous && now - previous < opts.cooldownMs) {
        records.set(accountId, { failures, notifiedAt: previous });
        return { failures, notify: false };
      }

      records.set(accountId, { failures, notifiedAt: now });
      return { failures, notify: true };
    },

    recordSuccess(accountId: number) {
      records.delete(accountId);
    },
  };
}
