/**
 * purifyUrl 的属性测试：聚焦已修过的 O(n²) 跨空白段正则回溯。
 * 修复前的反例：105k 字符 936ms、210k 字符 4.4s（约 O(n²)）。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { purifyUrl } from "./purifyUrl";

const RUNS = { numRuns: 500 };
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split("");

const linkId = fc.stringOf(fc.constantFrom(...ALNUM), { minLength: 6, maxLength: 12 });
const code = fc.stringOf(fc.constantFrom(...ALNUM), { minLength: 4, maxLength: 4 });
const c139Link = fc
  .tuple(linkId, code)
  .map(([id, c]) => `https://yun.139.com/shareweb/#/w/i/${id}&${c}`);
const noise = fc
  .array(
    fc.constantFrom(
      "电影合集",
      "速存",
      "https://example.com/x",
      "https://pan.quark.cn/s/none",
      "提取码：abcd",
      "链接：",
    ),
    { maxLength: 20 },
  )
  .map((parts) => parts.join(" "));

describe("purifyUrl 的跨段隔离不变量", () => {
  it("任意噪声上下文不改变分享链接的净化结果（不跨空白段扫描）", () => {
    fc.assert(
      fc.property(noise, c139Link, noise, (before, link, after) => {
        expect(purifyUrl(`${before} ${link} ${after}`.trim())).toBe(
          purifyUrl(link),
        );
      }),
      RUNS,
    );
  });

  it("对已识别的链接是幂等的", () => {
    fc.assert(
      fc.property(c139Link, (link) => {
        const once = purifyUrl(link);
        expect(purifyUrl(once)).toBe(once);
      }),
      RUNS,
    );
  });

  it("结果不含空白，且统一 https", () => {
    fc.assert(
      fc.property(noise, c139Link, (n, link) => {
        const out = purifyUrl(`${n} ${link}`);
        expect(out).not.toMatch(/\s/);
        expect(out.startsWith("https://")).toBe(true);
      }),
      RUNS,
    );
  });

  it("复杂度回归：大量协议头输入保持线性（200k 字符 < 300ms）", () => {
    const unit = "https://pan.quark.cn/s/abcdef ";
    const text = unit.repeat(Math.ceil(200_000 / unit.length));
    const start = performance.now();
    purifyUrl(text);
    expect(performance.now() - start).toBeLessThan(300);
  });

  it("反例：混杂文本仍能抠出移动云盘链接与末尾 4 位提取码", () => {
    expect(
      purifyUrl("电影合集 链接：https://yun.139.com/shareweb/#/w/i/2xop65sqZtC7x&123agyn 速存"),
    ).toBe("https://yun.139.com/shareweb/#/w/i/2xop65sqZtC7x&agyn");
  });
});
