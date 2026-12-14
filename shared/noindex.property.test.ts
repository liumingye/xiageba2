/**
 * 禁止收录范围的属性测试。
 * 覆盖已修过的反例：normalizePath 漏给相对路径补前导斜杠，
 * 导致 "music/abc" 落兜底 other，后台勾了「音乐页」也不生效。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  FALLBACK_SCOPE,
  NOINDEX_SCOPE_KEYS,
  buildRobotsDisallow,
  isPathNoindexed,
  normalizePath,
  parseNoindexScopes,
  resolveNoindexScope,
} from "./noindex";

const RUNS = { numRuns: 1000 };
const SEG = "abcdefghijklmnopqrstuvwxyz0123456789-_".split("");
const segment = fc.stringOf(fc.constantFrom(...SEG), { minLength: 1, maxLength: 12 });
const pathLike = fc.oneof(
  fc.constant("/"),
  fc.tuple(fc.array(segment, { maxLength: 4 }), fc.boolean()).map(([parts, leading]) =>
    `${leading ? "/" : ""}${parts.join("/")}`,
  ),
);
const suffix = fc.oneof(
  fc.constant(""),
  fc.constant("?a=1"),
  fc.constant("#top"),
  fc.constant("/?a=1#top"),
);

describe("normalizePath 的结构不变量", () => {
  it("任意输入：以 / 开头、无尾斜杠、无 query/hash、幂等", () => {
    fc.assert(
      fc.property(pathLike, suffix, (p, s) => {
        const out = normalizePath(p + s);
        expect(out.startsWith("/")).toBe(true);
        expect(out.endsWith("/") ? out === "/" : true).toBe(true);
        expect(out).not.toMatch(/[?#]/);
        expect(normalizePath(out)).toBe(out);
      }),
      RUNS,
    );
  });

  it("相对路径与对应绝对路径解析到同一范围", () => {
    fc.assert(
      fc.property(pathLike.filter((p) => p !== "/" && !p.startsWith("/")), (p) => {
        expect(resolveNoindexScope(p)).toBe(resolveNoindexScope(`/${p}`));
      }),
      RUNS,
    );
  });

  it("任意路径都解析到合法 scope key", () => {
    fc.assert(
      fc.property(pathLike, suffix, (p, s) => {
        expect(NOINDEX_SCOPE_KEYS).toContain(resolveNoindexScope(p + s));
      }),
      RUNS,
    );
  });

  it("全站开关恒为 true，空 scopes 恒为 false", () => {
    fc.assert(
      fc.property(pathLike, (p) => {
        expect(isPathNoindexed(p, [], true)).toBe(true);
        expect(isPathNoindexed(p, [], false)).toBe(false);
      }),
      RUNS,
    );
  });
});

describe("parseNoindexScopes / buildRobotsDisallow 的不变量", () => {
  const raw = fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.array(fc.oneof(...NOINDEX_SCOPE_KEYS.map((k) => fc.constant(k)), fc.string()), {
      maxLength: 12,
    }).map((a) => a.join(",")),
  );

  it("输出是 NOINDEX_SCOPE_KEYS 的有序子集、无重复，且幂等", () => {
    fc.assert(
      fc.property(raw, (r) => {
        const out = parseNoindexScopes(r);
        expect(out).toEqual(NOINDEX_SCOPE_KEYS.filter((k) => out.includes(k)));
        expect(new Set(out).size).toBe(out.length);
        expect(parseNoindexScopes(out.join(","))).toEqual(out);
      }),
      RUNS,
    );
  });

  it("全站禁止只输出一条 Disallow: /", () => {
    fc.assert(
      fc.property(raw, (r) => {
        const scopes = parseNoindexScopes(r);
        expect(buildRobotsDisallow(scopes, true)).toEqual(["/"]);
        if (scopes.includes("home")) expect(buildRobotsDisallow(scopes)).toEqual(["/"]);
      }),
      RUNS,
    );
  });

  it("反例：reltuples 无关的边界 —— 相对路径 music/abc 必须归到 music", () => {
    expect(normalizePath("music/abc")).toBe("/music/abc");
    expect(resolveNoindexScope("music/abc")).toBe("music");
    expect(resolveNoindexScope("/musical")).toBe(FALLBACK_SCOPE);
  });

  it("已知未修的不一致（登记为反例，不是断言通过）：robots 前缀匹配会连带封 /musical", () => {
    // buildRobotsDisallow(["music"]) => ["Disallow: /music"]，robots.txt 是文本前缀匹配，
    // 会顺带封掉 /musical；但页面 meta 判定 resolveNoindexScope("/musical") === "other"。
    // 当前路由表没有撞车路径，新增路由时要留意。
    expect(buildRobotsDisallow(["music"])).toEqual(["/music"]);
    expect(resolveNoindexScope("/musical")).toBe("other");
  });
});
