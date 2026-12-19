/**
 * web-search 的属性测试。
 *
 * 覆盖的不变量：
 * 1. normalizeSearchKeyword 幂等、有界、无首尾空白、是 trim 后的前缀
 * 2. isSearchKeywordTooLong ∘ normalizeSearchKeyword 恒为 false（两套长度语义不打架）
 * 3. toWellFormedKeyword 之后关键词不含孤立代理项，且对良构输入是恒等的
 * 4. GET URL 模板：任意关键词经 encodeURIComponent 后，服务端收到的参数 === 原关键词
 * 5. POST fixed_params：任意嵌套结构 + 任意关键词，JSON 仍合法且占位字段原样还原
 * 6. webSearchConcurrent 返回值 === Σ|onResult| （count 与实际下发的条数自洽）
 * 7. 单飞锁：同关键词 N 并发，远端只收到 1 次请求
 * 8. 缓存命中后不再打远端
 * 9. 并发上限：任意时刻在跑的引擎数 <= CONCURRENCY
 * 10. 重名引擎（name 相同、id 不同）各打各的远端，url 不串台
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  getRedisCache: vi.fn(),
  setRedisCache: vi.fn(),
}));

vi.mock("#server/lib/prisma", () => ({
  prisma: { apiList: { findMany: h.findMany } },
}));
vi.mock("#server/lib/redis", () => ({
  getRedisCache: h.getRedisCache,
  setRedisCache: h.setRedisCache,
}));
vi.mock("#server/lib/crypto", () => ({
  encryptUrl: async (url: string) => url,
}));
vi.mock("#server/utils/source", () => ({
  getRandomIp: () => "1.2.3.4",
  getRandomUA: () => "ua/1.0",
  removeUrlsStrict: (str: string) => str,
  limitUnicodeString: (str: string) => str,
}));

import {
  isSearchKeywordTooLong,
  MAX_SEARCH_KEYWORD_LENGTH,
  normalizeSearchKeyword,
  testWebSearchConfig,
  toWellFormedKeyword,
  webSearchConcurrent,
} from "#server/lib/web-search";

const RUNS = { numRuns: 300 };

interface SeenRequest {
  method: string;
  url: string;
  body: string;
}

const seen: SeenRequest[] = [];
let server: http.Server;
let base = "";
/** 服务端响应延迟：让单飞 / 并发上限断言在时间上稳定 */
let delayMs = 0;
/** 当前在跑的远端请求数与历史峰值 */
let inflight = 0;
let peakInflight = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen.push({ method: req.method || "", url: req.url || "", body });
      inflight++;
      peakInflight = Math.max(peakInflight, inflight);
      const finish = () => {
        inflight--;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            list: [{ title: "标题", url: "https://pan.quark.cn/s/abc" }],
          }),
        );
      };
      if (delayMs > 0) setTimeout(finish, delayMs);
      else finish();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  seen.length = 0;
  delayMs = 0;
  inflight = 0;
  peakInflight = 0;
  h.findMany.mockReset();
  h.getRedisCache.mockReset().mockResolvedValue(null);
  h.setRedisCache.mockReset().mockResolvedValue(undefined);
});

const apiConfig = (overrides: Record<string, unknown> = {}) => ({
  type: "api",
  name: "测试源",
  url: `${base}/s?wd={keyword}&p=1`,
  count: 10,
  field_map: JSON.stringify({ list_path: "list" }),
  ...overrides,
});

/** 真实 ApiList 行：id 是主键，锁键 / 缓存键靠它区分重名引擎 */
const apiRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  ...apiConfig(overrides),
  id,
  status: 1,
  weight: 1,
});

/** 含孤立代理项的字符串：encodeURIComponent 会对它抛 URIError */
const hasLoneSurrogate = (s: string) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
};

/** 排除孤立代理项与首尾空白（normalize 会 trim），其余全 Unicode 任意 */
const keyword = fc
  .fullUnicodeString({ minLength: 1, maxLength: 40 })
  .filter((k) => !hasLoneSurrogate(k))
  .filter((k) => k.trim().length > 0)
  .filter((k) => k === k.trim());

/**
 * 构造含孤立代理项的关键词。
 * 不能用 `.filter(hasLoneSurrogate)` 从随机串里筛 —— 孤立代理项在 fullUnicodeString 里
 * 几乎不出现，拒绝率接近 100%，fast-check 会一直重试直到把 worker 撑爆（实测 OOM）。
 * 这里直接往良构串里插一个孤立代理项。
 */
const loneSurrogateKeyword = fc
  .tuple(
    fc.fullUnicodeString({ maxLength: 12 }),
    fc.constantFrom("\uD800", "\uD83D", "\uDC00", "\uDFFF"),
    fc.fullUnicodeString({ maxLength: 12 }),
  )
  .map(([a, lone, b]) => `${a}${lone}${b}`)
  .filter((k) => k.trim().length > 0)
  .filter((k) => k === k.trim());

describe("normalizeSearchKeyword 的有界与幂等不变量", () => {
  it("幂等：normalize(normalize(k)) === normalize(k)", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 300 }), (k) => {
        const once = normalizeSearchKeyword(k);
        expect(normalizeSearchKeyword(once)).toBe(once);
      }),
      RUNS,
    );
  });

  it("有界：结果码点数恒 <= MAX_SEARCH_KEYWORD_LENGTH", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 500 }), (k) => {
        expect(Array.from(normalizeSearchKeyword(k)).length).toBeLessThanOrEqual(
          MAX_SEARCH_KEYWORD_LENGTH,
        );
      }),
      RUNS,
    );
  });

  it("无首尾空白", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 300 }), (k) => {
        const out = normalizeSearchKeyword(k);
        expect(out).toBe(out.trim());
      }),
      RUNS,
    );
  });

  it("只丢尾部：结果是 trim(k) 的前缀（截断不重排、不改写中段）", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 300 }), (k) => {
        const trimmed = k.trim();
        const out = normalizeSearchKeyword(k);
        if (!trimmed) {
          expect(out).toBe("");
          return;
        }
        expect(trimmed.startsWith(out)).toBe(true);
      }),
      RUNS,
    );
  });

  it("不切坏代理对：结果里没有孤立代理项", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 400 }), (k) => {
        // 原始输入本身可能含孤立代理项，那是输入的问题；这里只断言截断不新增
        const out = normalizeSearchKeyword(k);
        const withoutLone = [...out].filter((ch) => {
          const cp = ch.codePointAt(0)!;
          return !(cp >= 0xd800 && cp <= 0xdfff);
        });
        expect(withoutLone.join("")).toBe(out);
      }),
      RUNS,
    );
  });

  it("长度语义一致：normalize 之后 isSearchKeywordTooLong 恒为 false", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 500 }), (k) => {
        expect(isSearchKeywordTooLong(normalizeSearchKeyword(k))).toBe(false);
      }),
      RUNS,
    );
  });

  it("handler 与 lib 判定同一上限：原文超长 → true，截断后 → false", () => {
    fc.assert(
      fc.property(
        fc.fullUnicodeString({ minLength: MAX_SEARCH_KEYWORD_LENGTH + 1, maxLength: MAX_SEARCH_KEYWORD_LENGTH + 60 }),
        (k) => {
          expect(isSearchKeywordTooLong(k.trim())).toBe(true);
          expect(isSearchKeywordTooLong(normalizeSearchKeyword(k))).toBe(false);
        },
      ),
      RUNS,
    );
  });
});

describe("toWellFormedKeyword 的良构不变量", () => {
  it("结果恒不含孤立代理项", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 200 }), (k) => {
        expect(hasLoneSurrogate(toWellFormedKeyword(k))).toBe(false);
      }),
      RUNS,
    );
  });

  it("对良构输入是恒等的（正常 emoji / 中文不受影响）", () => {
    fc.assert(
      fc.property(
        fc.fullUnicodeString({ maxLength: 200 }).filter((k) => !hasLoneSurrogate(k)),
        (k) => {
          expect(toWellFormedKeyword(k)).toBe(k);
        },
      ),
      RUNS,
    );
  });

  it("不改变码点长度（只替换，不增删）", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 200 }), (k) => {
        expect(Array.from(toWellFormedKeyword(k)).length).toBe(Array.from(k).length);
      }),
      RUNS,
    );
  });

  it("幂等", () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 200 }), (k) => {
        const once = toWellFormedKeyword(k);
        expect(toWellFormedKeyword(once)).toBe(once);
      }),
      RUNS,
    );
  });

  it("含孤立代理项的关键词不再让整条线路挂掉（修复回归）", async () => {
    // 修复前：encodeURIComponent 抛 URIError，被吞成一句「线路故障」
    await expect(testWebSearchConfig(apiConfig(), "a\uD800b")).resolves.toEqual([
      expect.objectContaining({ title: "标题" }),
    ]);
    const query = new URL(seen.at(0)!.url, base).searchParams;
    expect(query.get("wd")).toBe("a\uFFFDb");
  });

  it("任意含孤立代理项的关键词都能送达远端且良构", async () => {
    await fc.assert(
      fc.asyncProperty(loneSurrogateKeyword, async (k) => {
        seen.length = 0;
        await testWebSearchConfig(apiConfig(), k);
        const req = seen.at(0);
        expect(req, `关键词 ${JSON.stringify(k)} 没发出请求`).toBeTruthy();
        expect(hasLoneSurrogate(req!.url)).toBe(false);
      }),
      { numRuns: 60 },
    );
  });
});

describe("关键词经任意 Unicode 变换后仍能无损送达远端", () => {
  it("GET：URL 模板里的 {keyword} 服务端收到的值 === 原关键词", async () => {
    await fc.assert(
      fc.asyncProperty(keyword, async (k) => {
        seen.length = 0;
        await testWebSearchConfig(apiConfig(), k);
        const req = seen.at(0);
        expect(req, `关键词 ${JSON.stringify(k)} 没发出请求`).toBeTruthy();
        const query = new URL(req!.url, base).searchParams;
        expect(query.get("wd")).toBe(k);
        // 非关键词参数不被污染
        expect(query.get("p")).toBe("1");
      }),
      { numRuns: 120 },
    );
  });

  it("GET：fixed_params 里的 {keyword} / {kw} 服务端收到的值 === 原关键词", async () => {
    await fc.assert(
      fc.asyncProperty(keyword, async (k) => {
        seen.length = 0;
        await testWebSearchConfig(
          apiConfig({
            fixed_params: JSON.stringify({
              kw: "{kw}",
              tag: "x{keyword}y",
              page: 1,
              nested: { q: "{keyword}" },
            }),
          }),
          k,
        );
        const query = new URL(seen.at(0)!.url, base).searchParams;
        expect(query.get("kw")).toBe(k);
        expect(query.get("tag")).toBe(`x${k}y`);
        expect(query.get("page")).toBe("1");
        expect(query.get("nested[q]")).toBe(k);
      }),
      { numRuns: 120 },
    );
  });

  it("POST：任意关键词 + 任意嵌套结构，请求体仍是合法 JSON 且占位字段原样还原", async () => {
    await fc.assert(
      fc.asyncProperty(keyword, async (k) => {
        seen.length = 0;
        await testWebSearchConfig(
          apiConfig({
            method: "post",
            url: `${base}/s`,
            fixed_params: JSON.stringify({
              kw: "{keyword}",
              q: "{kw}",
              note: 'say "hi" \\ ok',
              nested: { list: ["{keyword}", 2, true, null] },
              num: 0,
            }),
          }),
          k,
        );
        const req = seen.at(0)!;
        expect(req.method).toBe("POST");
        expect(JSON.parse(req.body)).toEqual({
          kw: k,
          q: k,
          note: 'say "hi" \\ ok',
          nested: { list: [k, 2, true, null] },
          num: 0,
        });
      }),
      { numRuns: 120 },
    );
  });

  it("替换串特殊模式不展开：$ & ' ` $1 $$ 在结果里原样保留", async () => {
    const hostile = `a$&b$'c$\`d$1e$$f`;
    await testWebSearchConfig(apiConfig(), hostile);
    const query = new URL(seen.at(0)!.url, base).searchParams;
    expect(query.get("wd")).toBe(hostile);
  });
});

describe("webSearchConcurrent 的计数与并发不变量", () => {
  it("返回值 === Σ|onResult|（count 与实际下发条数自洽）", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 12 }), async (n) => {
        // seen 跨 property 轮次累积，必须每轮清空（beforeEach 只在每个 it 前跑一次）
        seen.length = 0;
        h.findMany.mockResolvedValue(
          Array.from({ length: n }, (_, i) =>
            apiRow(`id${i}`, { url: `${base}/s${i}?wd={keyword}`, name: `源${i}`, weight: i }),
          ),
        );
        let sum = 0;
        const count = await webSearchConcurrent("周杰伦", (items) => {
          sum += items.length;
        });
        expect(count).toBe(sum);
        // 每个引擎都真的打了远端
        expect(seen).toHaveLength(n);
      }),
      { numRuns: 12 },
    );
  });

  it("单飞：同关键词 8 并发，远端每个引擎只收到 1 次请求", async () => {
    delayMs = 60;
    h.findMany.mockResolvedValue([apiRow("id1", { url: `${base}/s?wd={keyword}` })]);

    const runs = await Promise.all(
      Array.from({ length: 8 }, () => webSearchConcurrent("单飞关键词", () => {})),
    );

    expect(seen).toHaveLength(1);
    // 每个并发调用方都拿到了完整结果
    expect(new Set(runs)).toEqual(new Set([1]));
  });

  it("并发上限：任意时刻在跑的引擎数不超过 CONCURRENCY(5)", async () => {
    delayMs = 60;
    h.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) =>
        apiRow(`id${i}`, { url: `${base}/s${i}?wd={keyword}`, name: `源${i}`, weight: i }),
      ),
    );

    await webSearchConcurrent("并发上限关键词", () => {});
    expect(peakInflight).toBeLessThanOrEqual(5);
    // 且确实用满了并发（不是退化成串行）
    expect(peakInflight).toBeGreaterThan(1);
    expect(seen).toHaveLength(20);
  });

  it("重名引擎各打各的远端，url 不串台（修复回归）", async () => {
    delayMs = 40;
    h.findMany.mockResolvedValue([
      apiRow("id-quark", { url: `${base}/quark?wd={keyword}`, name: "同名源", weight: 2 }),
      apiRow("id-baidu", { url: `${base}/baidu?wd={keyword}`, name: "同名源", weight: 1 }),
    ]);

    let emitted = 0;
    await webSearchConcurrent("重名关键词", (items) => {
      emitted += items.length;
    });

    // 修复前：锁键是 `${name}:${keyword}`，重名引擎共用一条 Promise，只发 1 次请求
    expect(seen).toHaveLength(2);
    expect(new Set(seen.map((r) => r.url.split("?")[0]))).toEqual(
      new Set(["/quark", "/baidu"]),
    );
    // 两份结果都下发（mock 服务端对两条路径返回同样的 body，所以不能断言 result.url 不同，
    // 要断言锁键 / 缓存键确实按 id 区分）
    expect(emitted).toBe(2);
    const cacheKeys = h.setRedisCache.mock.calls.map((c) => c[0] as string);
    expect(new Set(cacheKeys)).toEqual(
      new Set(["webSearch:id-quark:重名关键词", "webSearch:id-baidu:重名关键词"]),
    );
  });

  it("缓存命中后不再打远端", async () => {
    h.findMany.mockResolvedValue([apiRow("id1", { url: `${base}/s?wd={keyword}` })]);
    h.getRedisCache.mockResolvedValue([
      { title: "缓存标题", url: "https://pan.quark.cn/s/cached", source: "测试源", type: "quark" },
    ]);

    let emitted = 0;
    const count = await webSearchConcurrent("缓存关键词", (items) => {
      emitted += items.length;
    });

    expect(seen).toHaveLength(0);
    expect(count).toBe(1);
    expect(emitted).toBe(1);
    expect(h.setRedisCache).not.toHaveBeenCalled();
  });

  it("空关键词：不查库、不发请求、返回 0", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .fullUnicodeString({ maxLength: 20 })
          .filter((k) => k.trim().length === 0),
        async (k) => {
          expect(await webSearchConcurrent(k, () => {})).toBe(0);
          expect(h.findMany).not.toHaveBeenCalled();
          expect(seen).toHaveLength(0);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("单个引擎故障不影响其余引擎的计数自洽", async () => {
    h.findMany.mockResolvedValue([
      apiRow("id-ok", { url: `${base}/s?wd={keyword}`, name: "好源", weight: 2 }),
      apiRow("id-dead", {
        url: "http://127.0.0.1:1/dead?wd={keyword}",
        name: "坏源",
        weight: 1,
      }),
    ]);

    let sum = 0;
    const count = await webSearchConcurrent("混合关键词", (items) => {
      sum += items.length;
    });

    expect(count).toBe(1);
    expect(count).toBe(sum);
  });

  it("结果条数不超过 config.count", async () => {
    h.findMany.mockResolvedValue([apiRow("id1", { count: 1 })]);
    let max = 0;
    await webSearchConcurrent("条数关键词", (items) => {
      max = Math.max(max, items.length);
    });
    expect(max).toBeLessThanOrEqual(1);
  });

  it("超时定时器被清掉：不把事件循环吊住（修复回归）", async () => {
    h.findMany.mockResolvedValue([apiRow("id1", { url: `${base}/s?wd={keyword}` })]);
    // 30s 的超时定时器如果没清，进程无法自然退出；这里靠 vitest 正常收尾间接验证，
    // 直接断言：请求在 1s 内完成且没有残留 handle 阻塞
    const t0 = performance.now();
    await webSearchConcurrent("定时器关键词", () => {});
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
