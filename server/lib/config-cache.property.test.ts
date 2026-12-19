/**
 * 配置读写的属性测试（配置合并 / 缓存一致性）。
 *
 * 覆盖的历史修复（config-cache.ts 顶部注释里的两条硬约束）：
 * 1. 冷缓存写入时，绝不能用「只含本次 key 的 Map」当全量缓存锁 24h，
 *    否则其余配置（redis_host / aes_key / pancheck_servers）会凭空读成空串。
 * 2. 批量写入必须整批事务化；value 为 undefined 表示「不修改」，
 *    DB 与缓存都不能被写成空串；事务失败时缓存不得被污染。
 *
 * 属性断言的是「任意初始配置集 + 任意写入批次」下的合并结果：
 * 写入后的可见值恒等于「DB 当前值」，且集合里没被写的 key 一个都不能丢。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

const h = vi.hoisted(() => ({
  db: new Map<string, string>(),
  txCount: 0,
  failTx: false,
  findManyCount: 0,
}));

vi.mock("#server/lib/prisma", () => {
  /**
   * upsert 返回惰性 thenable：只有被 await（单条写入）或被
   * $transaction 内部的 Promise.all 消费时才真正落库。
   * 这样「事务失败 → 整批不落库」与真实 Prisma 语义一致。
   */
  const upsert = (args: {
    where: { key: string };
    update: { value: string };
  }) => {
    const apply = () => {
      h.db.set(args.where.key, args.update.value);
      return { key: args.where.key, value: args.update.value };
    };
    return {
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve().then(apply).then(resolve, reject),
    };
  };

  return {
    prisma: {
      config: {
        findMany: async () => {
          h.findManyCount++;
          return Array.from(h.db, ([key, value]) => ({ key, value }));
        },
        upsert,
      },
      $transaction: async (ops: unknown[]) => {
        if (h.failTx) throw new Error("transaction rolled back");
        h.txCount++;
        // 失败时提前抛错，惰性 upsert 不会被消费 → 整批未落库
        return Promise.all(ops);
      },
    },
  };
});

const {
  clearConfigCache,
  getConfigValue,
  setConfigValue,
  setConfigValues,
} = await import("#server/lib/config-cache");

beforeEach(() => {
  h.db.clear();
  h.txCount = 0;
  h.failTx = false;
  h.findManyCount = 0;
  clearConfigCache();
});

const KEYS = [
  "aes_key",
  "aes_iv",
  "redis_host",
  "redis_port",
  "pancheck_servers",
  "site_url",
  "extra_a",
  "extra_b",
] as const;
const keyArb = fc.constantFrom(...KEYS);
const valueArb = fc.oneof(
  fc.string({ maxLength: 24 }),
  fc.constant(""),
  fc.constant("0"),
  fc.constant("change-me"),
);

/** 任意初始配置集（key 唯一） */
const initialDb = fc.uniqueArray(fc.tuple(keyArb, valueArb), {
  maxLength: 6,
  selector: ([k]) => k,
});

/** 任意写入批次（key 唯一，value 可为 undefined 表示「不修改」） */
const batch = fc.uniqueArray(
  fc.tuple(keyArb, fc.option(valueArb, { nil: undefined })),
  { maxLength: 6, selector: ([k]) => k },
);

function resetDb(entries: [string, string][]) {
  h.db.clear();
  for (const [k, v] of entries) h.db.set(k, v);
  clearConfigCache();
}

/** 当前配置的可见值快照（走公开读路径） */
async function snapshot(keys: readonly string[]) {
  const out: Record<string, string> = {};
  for (const k of keys) out[k] = await getConfigValue(k);
  return out;
}

const RUNS = { numRuns: 120 };

describe("冷缓存写入不投毒", () => {
  it("单条写入后，未参与写入的配置仍读到数据库真实值", async () => {
    await fc.assert(
      fc.asyncProperty(
        initialDb,
        keyArb,
        valueArb,
        async (initial, key, value) => {
          resetDb(initial);
          h.txCount = 0;

          await setConfigValue(key, value);

          const expected = new Map(initial);
          expected.set(key, value);
          const visible = await snapshot(KEYS);
          for (const k of KEYS) {
            expect(visible[k], `key=${k}`).toBe(expected.get(k) ?? "");
          }
        },
      ),
      RUNS,
    );
  });

  it("批量写入后，未参与的 key 一个都不丢（含空串与 0 这类假值）", async () => {
    await fc.assert(
      fc.asyncProperty(
        initialDb,
        batch.filter((entries) => entries.some(([, v]) => v !== undefined)),
        async (initial, entries) => {
          resetDb(initial);

          await setConfigValues(
            entries.map(([key, value]) => ({ key, value })) as {
              key: string;
              value?: string;
            }[],
          );

          const expected = new Map(initial);
          for (const [key, value] of entries) {
            if (value !== undefined) expected.set(key, value);
          }

          const visible = await snapshot(KEYS);
          for (const k of KEYS) {
            expect(visible[k], `key=${k}`).toBe(expected.get(k) ?? "");
          }
        },
      ),
      RUNS,
    );
  });
});

describe("undefined 语义与事务原子性", () => {
  it("value 为 undefined 的条目：DB、事务、缓存三处都不参与", async () => {
    await fc.assert(
      fc.asyncProperty(
        initialDb,
        fc.array(fc.tuple(keyArb, fc.constant(undefined as string | undefined)), {
          maxLength: 6,
        }),
        async (initial, undefinedEntries) => {
          resetDb(initial);
          // 先建立热缓存，才能观察缓存是否被误写
          await snapshot(KEYS);
          const before = await snapshot(KEYS);
          h.txCount = 0;

          await setConfigValues(
            undefinedEntries.map(([key, value]) => ({ key, value })),
          );

          expect(h.txCount).toBe(0);
          expect(await snapshot(KEYS)).toEqual(before);
          for (const [k, v] of initial) expect(h.db.get(k)).toBe(v);
        },
      ),
      RUNS,
    );
  });

  it("事务失败：整批抛出，缓存与数据库都保持写入前状态", async () => {
    await fc.assert(
      fc.asyncProperty(
        initialDb,
        batch.filter((entries) => entries.some(([, v]) => v !== undefined)),
        async (initial, entries) => {
          resetDb(initial);
          await snapshot(KEYS); // 热缓存
          const before = await snapshot(KEYS);
          const beforeDb = new Map(h.db);

          h.failTx = true;
          await expect(
            setConfigValues(
              entries.map(([key, value]) => ({ key, value })) as {
                key: string;
                value?: string;
              }[],
            ),
          ).rejects.toThrow(/rolled back/);
          h.failTx = false;

          expect(await snapshot(KEYS)).toEqual(before);
          expect(Object.fromEntries(h.db)).toEqual(Object.fromEntries(beforeDb));
        },
      ),
      RUNS,
    );
  });

  it("任意类型的 value 都按 String(value ?? \"\") 归一后落库", async () => {
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        fc.oneof(
          fc.string({ maxLength: 16 }),
          fc.integer(),
          fc.boolean(),
          fc.constant(null),
        ),
        async (key, value) => {
          resetDb([]);
          await setConfigValues([
            { key, value: value as unknown as string },
          ]);

          const expected = String(value ?? "");
          expect(h.db.get(key)).toBe(expected);
          expect(await getConfigValue(key)).toBe(expected);
        },
      ),
      RUNS,
    );
  });
});

describe("读路径的稳定性", () => {
  it("同一 key 连续读取结果稳定，且不随其它 key 的写入而改变", async () => {
    await fc.assert(
      fc.asyncProperty(
        initialDb,
        fc.array(fc.tuple(keyArb, valueArb), { maxLength: 4 }),
        async (initial, writes) => {
          resetDb(initial);
          const first = await snapshot(KEYS);
          // 第二次读命中缓存，必须与第一次完全一致
          expect(await snapshot(KEYS)).toEqual(first);

          for (const [key, value] of writes) {
            await setConfigValue(key, value);
          }

          const after = await snapshot(KEYS);
          const expected = new Map(initial);
          for (const [k, v] of writes) expected.set(k, v);
          for (const k of KEYS) {
            expect(after[k], `key=${k}`).toBe(expected.get(k) ?? "");
          }
        },
      ),
      RUNS,
    );
  });
});
