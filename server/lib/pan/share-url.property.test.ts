/**
 * parseShareUrl 的属性测试：判型依据必须是「链接位置」，不是规则表顺序。
 * 修复前的反例：一段「迅雷链接 + 夸克链接」返回 quark 且取了后一条的 fid。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { getStorageType } from "#shared/utils";
import { ALLOWED_HOSTS, normalizeShareUrl, parseShareUrl } from "#server/lib/pan/share-url";

const RUNS = { numRuns: 500 };
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-".split("");
const fid = fc.stringOf(fc.constantFrom(...ALNUM), { minLength: 3, maxLength: 14 });

const VENDORS = [
  { type: "quark", make: (f: string) => ({ link: `https://pan.quark.cn/s/${f}`, fid: f }) },
  { type: "xunlei", make: (f: string) => ({ link: `https://pan.xunlei.com/s/${f}`, fid: f }) },
  { type: "uc", make: (f: string) => ({ link: `https://drive.uc.cn/s/${f}`, fid: f }) },
  { type: "baidu", make: (f: string) => ({ link: `https://pan.baidu.com/s/${f}`, fid: f }) },
] as const;

const noise = fc
  .array(fc.constantFrom("合集", "速存", "提取码：ab12", "https://example.com/x"), {
    maxLength: 8,
  })
  .map((parts) => parts.join(" "));

const pickVendor = fc.oneof(...VENDORS.map((v) => fc.constant(v)));

describe("parseShareUrl 的位置优先不变量", () => {
  it("混合文本里，最靠前的链接决定 type 与 fid", () => {
    fc.assert(
      fc.property(
        pickVendor,
        pickVendor,
        fid,
        fid,
        fc.boolean(),
        noise,
        (a, b, f1, f2, swap, n) => {
          const first = swap ? b : a;
          const firstFid = swap ? f2 : f1;
          const second = swap ? a : b;
          const secondFid = swap ? f1 : f2;
          const text = `${n} ${first.make(firstFid).link} ${n} ${second.make(secondFid).link} ${n}`;
          const parsed = parseShareUrl(text);
          expect(parsed.type).toBe(first.type);
          expect(parsed.fid).toBe(first.make(firstFid).fid);
        },
      ),
      RUNS,
    );
  });

  it("任意单一链接都能识别出自身类型与 fid", () => {
    fc.assert(
      fc.property(pickVendor, fid, (v, f) => {
        const { link, fid: expected } = v.make(f);
        const parsed = parseShareUrl(link);
        expect(parsed.type).toBe(v.type);
        expect(parsed.fid).toBe(expected);
        expect(parsed.url).toBe(link);
        expect(ALLOWED_HOSTS.has(new URL(link).hostname)).toBe(true);
      }),
      RUNS,
    );
  });

  it("没有已知分享域的文本一律 unknown 且 fid 为空", () => {
    fc.assert(
      fc.property(fc.string().filter((s) => !/pan\.(quark|baidu|xunlei)\.cn|uc\.cn|guangyapan|139\.com/i.test(s)), (s) => {
        const parsed = parseShareUrl(s);
        expect(parsed.type).toBe("unknown");
        expect(parsed.fid).toBe("");
      }),
      RUNS,
    );
  });

  it("normalizeShareUrl 幂等且结果不含空白", () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const once = normalizeShareUrl(s);
        expect(normalizeShareUrl(once)).toBe(once);
        expect(once).not.toMatch(/\s/);
      }),
      RUNS,
    );
  });

  it("反例：迅雷在前 + 夸克在后，必须判 xunlei 且取迅雷的 fid", () => {
    const text =
      "https://pan.xunlei.com/s/VN_aaa-111 https://pan.quark.cn/s/qqqbbb222";
    const parsed = parseShareUrl(text);
    expect(parsed.type).toBe("xunlei");
    expect(parsed.fid).toBe("VN_aaa-111");
  });
});

/**
 * 判型双实现一致性：`getStorageType`（展示 / 搜索筛选）与
 * `parseShareUrl`（转存）必须对同一条绝对链接给出同一个网盘类型。
 * 修复前 `HTTPS://WWW.PAN.BAIDU.COM/s/x` 一侧 baidu、一侧 other。
 */
describe("getStorageType 与 parseShareUrl 判型一致", () => {
  const PAIRS = [
    ["quark", "https://pan.quark.cn/s/abc123"],
    ["baidu", "https://pan.baidu.com/s/1AbCdEf"],
    ["xunlei", "https://pan.xunlei.com/s/VN_abc-123"],
    ["uc", "https://drive.uc.cn/s/deadbeef"],
    ["uc", "https://fast.uc.cn/s/deadbeef"],
  ] as const;

  it("同一批绝对链接两边结论相同", () => {
    for (const [type, link] of PAIRS) {
      expect(parseShareUrl(link).type).toBe(type);
      expect(getStorageType(link)).toBe(type);
    }
  });

  it("协议大小写 / host 大小写 / www 变体不改变任一侧结论", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PAIRS),
        fc.constantFrom("http://", "HTTP://", "https://", "HTTPS://"),
        fc.boolean(),
        fc.boolean(),
        ([type, link], scheme, upperHost, withWww) => {
          const rest = link.replace(/^https?:\/\//i, "");
          const hostPart = rest.split("/")[0] ?? "";
          const tail = rest.slice(hostPart.length);
          const variant = `${scheme}${withWww ? "www." : ""}${upperHost ? hostPart.toUpperCase() : hostPart}${tail}`;
          expect(getStorageType(variant)).toBe(type);
          expect(parseShareUrl(variant).type).toBe(type);
        },
      ),
      RUNS,
    );
  });
});
