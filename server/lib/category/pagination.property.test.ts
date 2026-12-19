/**
 * 分类接口纯逻辑的属性测试。
 *
 * 覆盖 4 类不变量：ID 白名单、分页钳制、total 汇总、缓存键单射。
 * 末尾的「反例」用例是历史上真实出现过的 bug，作为回归锚点保留。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  MAX_PAGE,
  MAX_PAGE_SIZE,
  categoryCacheKey,
  parseCategoryId,
  parsePagination,
  summarizeTotal,
} from "#server/lib/category/pagination";

const RUNS = { numRuns: 2000 };

/** getQuery 能给出的任意脏值 */
const dirtyQuery = fc.oneof(
  fc.integer(),
  fc.string(),
  fc.double(),
  fc.constantFrom(undefined, null, NaN, Infinity, -Infinity, "", "1e999", "0x10"),
  fc.array(fc.oneof(fc.string(), fc.integer())),
);

describe("parseCategoryId", () => {
  it("任意安全非负整数的十进制串都能原样还原", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 32767 }), (n) => {
        expect(parseCategoryId(String(n))).toBe(n);
        expect(parseCategoryId(n)).toBe(n);
      }),
      RUNS,
    );
  });

  it("非纯十进制串一律拒绝，绝不把脏值交给 Prisma", () => {
    fc.assert(
      fc.property(fc.string().filter((s) => !/^\d+$/.test(s)), (s) => {
        expect(parseCategoryId(s)).toBeNull();
      }),
      RUNS,
    );
  });

  it("接受的值必然是 <=32767 的安全整数（Source.cid 是 SmallInt）", () => {
    fc.assert(
      fc.property(dirtyQuery, (v) => {
        const cid = parseCategoryId(v);
        if (cid !== null) {
          expect(Number.isSafeInteger(cid)).toBe(true);
          expect(cid).toBeGreaterThanOrEqual(0);
          expect(cid).toBeLessThanOrEqual(32767);
        }
      }),
      RUNS,
    );
  });

  it("反例：小数 / 科学计数 / 超大整数不再混进数据库", () => {
    // 旧版 Number(id) 把 1.5 交给 PG 截断成分类 1，把 32768 变成 500
    for (const bad of ["1.5", "1e1", "1e999", "0x10", "-1", " 1", "32768", "50000", "2147483648"]) {
      expect(parseCategoryId(bad)).toBeNull();
    }
  });
});

describe("parsePagination", () => {
  it("任意脏 query 都落在安全域内，skip 有硬上限", () => {
    fc.assert(
      fc.property(dirtyQuery, dirtyQuery, (p, ps) => {
        const { page, pageSize, skip } = parsePagination(p, ps);
        expect(Number.isInteger(page)).toBe(true);
        expect(Number.isInteger(pageSize)).toBe(true);
        expect(page).toBeGreaterThanOrEqual(1);
        expect(page).toBeLessThanOrEqual(MAX_PAGE);
        expect(pageSize).toBeGreaterThanOrEqual(1);
        expect(pageSize).toBeLessThanOrEqual(MAX_PAGE_SIZE);
        expect(skip).toBe((page - 1) * pageSize);
        // Source 130 万行，OFFSET 无上限会拖垮深分页
        expect(skip).toBeLessThanOrEqual((MAX_PAGE - 1) * MAX_PAGE_SIZE);
      }),
      RUNS,
    );
  });

  it("归一化是不动点：再喂一次结果不变", () => {
    fc.assert(
      fc.property(dirtyQuery, dirtyQuery, (p, ps) => {
        const a = parsePagination(p, ps);
        const b = parsePagination(a.page, a.pageSize);
        expect(b).toEqual(a);
      }),
      RUNS,
    );
  });

  it("整数与其十进制串等价（缓存键用归一化值的前提）", () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (p, ps) => {
        expect(parsePagination(String(p), String(ps))).toEqual(
          parsePagination(p, ps),
        );
      }),
      RUNS,
    );
  });

  it("反例：page=abc / 0 / -5 / 1e5 都归一到同一分页参数", () => {
    const base = parsePagination(1, 20);
    for (const p of ["abc", "0", "-5", "1e5", "", undefined, null, NaN]) {
      expect(parsePagination(p, 20)).toEqual(base);
    }
  });
});

describe("summarizeTotal", () => {
  const rawTotal = fc.oneof(
    fc.integer(),
    fc.double(),
    fc.constantFrom(NaN, Infinity, -Infinity, -1, 0),
  );

  it("任意 total 都产出合法、非负、整数、有上界的结果", () => {
    fc.assert(
      fc.property(rawTotal, fc.integer({ min: 1, max: MAX_PAGE_SIZE }), (t, size) => {
        const { total, totalPages } = summarizeTotal(t, size);
        expect(Number.isInteger(total)).toBe(true);
        expect(Number.isInteger(totalPages)).toBe(true);
        expect(total).toBeGreaterThanOrEqual(0);
        expect(total).toBeLessThanOrEqual(MAX_PAGE * size);
        expect(totalPages).toBeGreaterThanOrEqual(0);
        expect(totalPages).toBeLessThanOrEqual(MAX_PAGE);
        expect(totalPages).toBe(Math.ceil(total / size));
        expect(total === 0).toBe(totalPages === 0);
      }),
      RUNS,
    );
  });

  it("与旧公式在有限非负整数域上逐点等价（重构不改行为）", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 1, max: MAX_PAGE_SIZE }),
        (t, size) => {
          const oldTotal = Math.min(t, MAX_PAGE * size);
          const oldPages = Math.min(MAX_PAGE, Math.ceil(t / size));
          expect(summarizeTotal(t, size)).toEqual({
            total: oldTotal,
            totalPages: oldPages,
          });
        },
      ),
      RUNS,
    );
  });

  it("反例：reltuples = -1（表从未 ANALYZE）不再返回 total:-1 / totalPages:-0", () => {
    // 本库实测存在 4 张 reltuples=-1 的表（Admin / Announcement / S3Config / Page）
    expect(summarizeTotal(-1, 20)).toEqual({ total: 0, totalPages: 0 });
    expect(summarizeTotal(NaN, 20)).toEqual({ total: 0, totalPages: 0 });
    expect(summarizeTotal(Infinity, 20)).toEqual({ total: 0, totalPages: 0 });
  });
});

describe("categoryCacheKey", () => {
  it("合法定义域内是单射：不同三元组必不撞键", () => {
    const keys = new Set<string>();
    for (const cid of [null, 0, 1, 2, 100, 32767]) {
      for (const page of [1, 2, 50, MAX_PAGE]) {
        for (const size of [1, 20, 50, MAX_PAGE_SIZE]) {
          keys.add(categoryCacheKey(cid, page, size));
        }
      }
    }
    expect(keys.size).toBe(6 * 4 * 4);
  });

  it("键形状固定且可解析回三元组", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 32767 })),
        fc.integer({ min: 1, max: MAX_PAGE }),
        fc.integer({ min: 1, max: MAX_PAGE_SIZE }),
        (cid, page, size) => {
          const parts = categoryCacheKey(cid, page, size).split(":");
          expect(parts).toEqual(["cat", String(cid ?? "x"), String(page), String(size)]);
        },
      ),
      RUNS,
    );
  });

  it("反例：旧的 encodeURIComponent + '_' 拼接会碰撞，新键不会", () => {
    const oldKey = (parts: (string | number)[]) =>
      parts.map((v) => encodeURIComponent(String(v ?? ""))).join("_");
    // /api/category/1?page=2_3 与 /api/category/1_2?page=3 撞同一个键
    expect(oldKey(["1", "2_3", ""])).toBe(oldKey(["1_2", "3", ""]));
    expect(categoryCacheKey(1, 1, 20)).not.toBe(categoryCacheKey(null, 1, 20));
  });
});
