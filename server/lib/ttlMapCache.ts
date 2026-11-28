interface TtlMapCache<K, V> {
  /** 同步读有效缓存，已过期则顺手作废 */
  peek: () => Map<K, V> | null;
  clear: () => void;
  /** 有效则返回缓存；否则并发请求共享同一个查询 Promise，防止击穿 */
  getFull: () => Promise<Map<K, V>>;
}

/**
 * 「单飞 + TTL」的全量 Map 内存缓存。
 * 保证同一时刻最多只有一个 load 在跑，其结果按 ttlMs 缓存。
 */
export function createTtlMapCache<K, V>(
  load: () => Promise<Map<K, V>>,
  ttlMs: number,
): TtlMapCache<K, V> {
  let entry: { value: Map<K, V>; expireAt: number } | null = null;
  let inflight: Promise<Map<K, V>> | null = null;

  const peek = (): Map<K, V> | null => {
    if (entry && entry.expireAt > Date.now()) return entry.value;
    entry = null;
    return null;
  };

  const clear = () => {
    entry = null;
    inflight = null;
  };

  const getFull = (): Promise<Map<K, V>> => {
    const cached = peek();
    if (cached) return Promise.resolve(cached);
    if (inflight) return inflight;

    inflight = (async () => {
      try {
        const map = await load();
        entry = { value: map, expireAt: Date.now() + ttlMs };
        return map;
      } finally {
        // 无论成功失败都要释放，允许下一次过期时重新查询
        inflight = null;
      }
    })();

    return inflight;
  };

  return { peek, clear, getFull };
}
