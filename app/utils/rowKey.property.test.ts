/**
 * 行 key 的稳定性属性测试。
 *
 * 覆盖的历史修复：
 * - e8beb621「可增删的列表行改用稳定 key，splice 删除后不再错位」：
 *   后台表单用 index 当 v-for key 时，删掉中间一行会让后续行的组件实例
 *   错位（输入框内容跳到别的行）。rowKey 按对象引用分配，必须与位置无关。
 *
 * 属性：
 * 1. 幂等：同一对象任意次取 key 结果不变
 * 2. 单射：同一次会话内不同对象不撞 key
 * 3. 删除任意子集后，幸存行的 key 与删除前完全一致
 * 4. 逆序 / 旋转后 key 不变（位置不是 key 的一部分）
 * 5. 新插入的行不会复用任何现存 key
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { rowKey } from "./rowKey";

const RUNS = { numRuns: 300 };

const rowArb = fc.record({
  label: fc.string({ maxLength: 12 }),
  value: fc.oneof(fc.string({ maxLength: 8 }), fc.integer()),
});

const rowsArb = fc.array(rowArb, { minLength: 1, maxLength: 14 });

/** 用整数的二进制位表示「删掉哪些行」，保证每次运行可复现 */
const deletionMask = (mask: number, length: number): boolean[] =>
  Array.from({ length }, (_, i) => ((mask >> (i % 30)) & 1) === 1);

describe("rowKey 的位置无关性", () => {
  it("任意对象：幂等、单射、key 为正整数", () => {
    fc.assert(
      fc.property(rowsArb, (rows) => {
        const keys = rows.map((row) => rowKey(row));
        for (let i = 0; i < rows.length; i++) {
          expect(rowKey(rows[i]!)).toBe(keys[i]);
          expect(Number.isInteger(keys[i])).toBe(true);
          expect(keys[i]!).toBeGreaterThan(0);
        }
        expect(new Set(keys).size).toBe(keys.length);
      }),
      RUNS,
    );
  });

  it("删除任意子集后，幸存行的 key 与删除前一致（splice 不错位）", () => {
    fc.assert(
      fc.property(
        rowsArb,
        fc.integer({ min: 0, max: 2 ** 30 - 1 }),
        (rows, mask) => {
          const keysBefore = rows.map((row) => rowKey(row));
          const removed = deletionMask(mask, rows.length);

          const survivors = rows.filter((_, i) => !removed[i]);
          const survivorIndexes = rows
            .map((_, i) => i)
            .filter((i) => !removed[i]);

          for (let k = 0; k < survivors.length; k++) {
            const originalIndex = survivorIndexes[k]!;
            expect(rowKey(survivors[k]!)).toBe(keysBefore[originalIndex]);
          }
        },
      ),
      RUNS,
    );
  });

  it("逆序 / 旋转后 key 不变（位置不是 key 的一部分）", () => {
    fc.assert(
      fc.property(
        rowsArb,
        fc.integer({ min: 0, max: 20 }),
        (rows, shift) => {
          const keys = new Map(rows.map((row) => [row, rowKey(row)]));
          const rotated = [
            ...rows.slice(shift % rows.length),
            ...rows.slice(0, shift % rows.length),
          ];

          expect(rotated.map((row) => rowKey(row))).toEqual(
            rotated.map((row) => keys.get(row)),
          );
          const reversed = [...rotated].reverse();
          expect(reversed.map((row) => rowKey(row))).toEqual(
            reversed.map((row) => keys.get(row)),
          );
        },
      ),
      RUNS,
    );
  });

  it("删除后新插入的行不会复用任何现存 key", () => {
    fc.assert(
      fc.property(
        rowsArb,
        fc.integer({ min: 0, max: 2 ** 30 - 1 }),
        rowsArb,
        (rows, mask, fresh) => {
          const removed = deletionMask(mask, rows.length);
          const survivors = rows.filter((_, i) => !removed[i]);

          const survivorKeys = new Set(survivors.map((row) => rowKey(row)));
          for (const row of fresh) {
            const key = rowKey(row);
            expect(survivorKeys.has(key)).toBe(false);
            // 新行也进入集合，避免新行之间互撞
            survivorKeys.add(key);
          }
        },
      ),
      RUNS,
    );
  });

  it("不同列表的对象互不撞 key（全局分配，不按列表重置）", () => {
    fc.assert(
      fc.property(rowsArb, rowsArb, (a, b) => {
        const keys = new Set<number>();
        for (const row of [...a, ...b]) {
          const key = rowKey(row);
          expect(keys.has(key)).toBe(false);
          keys.add(key);
        }
      }),
      RUNS,
    );
  });
});
