/**
 * getRandomIp / truncateString 的属性测试。
 *
 * 修复前的反例：
 *  - `getRandomIp("0.0.0.0/0")` 连续 50 次全是 0.0.0.0：
 *    `(1 << 32)` 在 JS 里按 32 取模得到 1，hostMax 变成 0，随机主机位恒为 0；
 *  - `truncateString` 行数「恰好等于」maxLine 时也追加省略号，
 *    把完整内容伪装成已截断（搜索结果菜单、文件树都受影响）。
 */
import { describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

vi.mock("#server/lib/prisma", () => ({ prisma: {} }));
vi.mock("#server/lib/account-cache", () => ({ clearAccountCache: () => {} }));
vi.mock("#server/utils/jieba", () => ({ buildTokens: () => "" }));

const { getRandomIp, truncateString } = await import("#server/utils/source");

const RUNS = { numRuns: 200 };

/** IPv4 → uint32（与 getRandomIp 内部的位运算等价，但全部用无符号算术） */
const ipToUint = (ip: string) =>
  ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);

const octet = fc.integer({ min: 0, max: 255 });
const ipArb = fc
  .tuple(octet, octet, octet, octet)
  .map((parts) => parts.join("."));

describe("getRandomIp：输出必须落在给定 CIDR 内", () => {
  it("输出永远是 4 段、每段 0..255 的合法 IPv4", () => {
    fc.assert(
      fc.property(ipArb, fc.integer({ min: 0, max: 32 }), (ip, mask) => {
        const parts = getRandomIp(`${ip}/${mask}`).split(".");
        expect(parts).toHaveLength(4);
        for (const part of parts) {
          expect(part).toMatch(/^\d{1,3}$/);
          expect(Number(part)).toBeLessThanOrEqual(255);
        }
      }),
      RUNS,
    );
  });

  it("输出的网络前缀与基准地址相同（即落在该 CIDR 块内）", () => {
    fc.assert(
      fc.property(ipArb, fc.integer({ min: 0, max: 32 }), (ip, mask) => {
        const hostBits = 32 - mask;
        const blockSize = 2 ** hostBits;
        const out = getRandomIp(`${ip}/${mask}`);
        // 低 hostBits 位被随机化，高 mask 位必须保持与基准地址一致。
        // /0 时 blockSize = 2^32，两边恒为 0，等价于「任意 IPv4」。
        expect(Math.floor(ipToUint(out) / blockSize)).toBe(
          Math.floor(ipToUint(ip) / blockSize),
        );
      }),
      RUNS,
    );
  });

  it("/32 只返回该地址本身（主机位为 0）", () => {
    fc.assert(
      fc.property(ipArb, (ip) => {
        expect(getRandomIp(`${ip}/32`)).toBe(ip);
      }),
      RUNS,
    );
  });

  it("回归：/0 不再恒返回 0.0.0.0", () => {
    const ips = new Set(
      Array.from({ length: 50 }, () => getRandomIp("0.0.0.0/0")),
    );
    expect(ips.size).toBeGreaterThan(1);
  });

  it("/24 的 50 次采样全部落在同一 /24 内且不止一个地址", () => {
    const ips = Array.from({ length: 50 }, () => getRandomIp("1.14.51.0/24"));
    expect(
      new Set(ips.map((ip) => ip.split(".").slice(0, 3).join("."))),
    ).toEqual(new Set(["1.14.51"]));
    expect(new Set(ips).size).toBeGreaterThan(1);
  });

  it("非法 CIDR 一律抛错，不返回伪随机垃圾地址", () => {
    for (const bad of [
      "1.2.3.4",
      "1.2.3.4/abc",
      "1.2.3.4/-1",
      "1.2.3.4/33",
      "1.2.3.4/24.5",
    ]) {
      expect(() => getRandomIp(bad)).toThrow();
    }
  });
});

describe("truncateString：只有真正超出才截断", () => {
  const lineArb = fc.stringOf(
    fc.constantFrom("专辑", "01", ".mp3", "├", "─", "-", "a", " "),
    { maxLength: 6 },
  );

  /** 生成「行数 > maxLine」的用例 */
  const overflowCase = fc
    .integer({ min: 1, max: 20 })
    .chain((maxLine) =>
      fc
        .array(lineArb, { minLength: maxLine + 1, maxLength: 30 })
        .map((lines) => ({ maxLine, lines })),
    );

  /** 生成「行数 <= maxLine」的用例 */
  const withinCase = fc
    .integer({ min: 1, max: 20 })
    .chain((maxLine) =>
      fc
        .array(lineArb, { minLength: 1, maxLength: maxLine })
        .map((lines) => ({ maxLine, lines })),
    );

  it("行数不超过 maxLine 时原样返回（恰好等于也不追加省略号）", () => {
    fc.assert(
      fc.property(
        withinCase,
        fc.constantFrom("", "...", "\n(已截断)"),
        ({ maxLine, lines }, ellipsis) => {
          const str = lines.join("\n");
          expect(truncateString(str, maxLine, ellipsis)).toBe(str);
        },
      ),
      RUNS,
    );
  });

  it("行数超过 maxLine 时保留前 maxLine 行，且只在末尾追加一次省略号", () => {
    fc.assert(
      fc.property(
        overflowCase,
        fc.constantFrom("...", "\n(文件过多，已截断显示)"),
        ({ maxLine, lines }, ellipsis) => {
          const str = lines.join("\n");
          const kept = lines.slice(0, maxLine);
          const expected = [
            ...kept.slice(0, -1),
            kept[kept.length - 1] + ellipsis,
          ].join("\n");
          const out = truncateString(str, maxLine, ellipsis);

          expect(out).toBe(expected);
          expect(out.startsWith(kept[0] ?? "")).toBe(true);
          expect(out.endsWith(ellipsis)).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("回归：a\\nb\\nc 用 maxLine=3 不产生省略号", () => {
    expect(truncateString("a\nb\nc", 3, "...")).toBe("a\nb\nc");
  });

  it("默认 150 行：恰好 150 行不截断，151 行才截断", () => {
    const menu = Array.from({ length: 150 }, (_, i) => `line${i}`).join("\n");
    expect(truncateString(menu, 150, "...")).toBe(menu);
    expect(truncateString(`${menu}\nline150`, 150, "...")).toBe(`${menu}...`);
  });

  it("空串与 maxLine=0 的边界", () => {
    expect(truncateString("", 10, "...")).toBe("");
    expect(truncateString("a\nb", 0, "...")).toBe("");
  });
});
