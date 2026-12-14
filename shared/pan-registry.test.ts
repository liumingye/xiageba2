/**
 * 网盘 host 注册表的属性测试：这张表是「判型 / 搜索 SQL 筛选 / 前端下拉」的唯一来源。
 *
 * 修复前反例：`search.vue` 的 panOptions 提供 189 / 123 / 115，
 * 而 `server/api/source/search.get.ts` 的 PAN_HOST_MAP 没有这三个键，
 * 命中 `!(panFilter in PAN_HOST_MAP)` 后直接返回空结果 —— 选任何一项都恒空。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  PAN_FILTER_HOSTS,
  PAN_FILTER_OPTIONS,
  PAN_REGISTRY,
  getPanTypeByHost,
  normalizePanHost,
  type PanFilter,
} from "./pan-registry";

const RUNS = { numRuns: 300 };

/** 注册表里所有 (host, 类型) 组合，供属性测试抽样 */
const vendorHost = fc.constantFrom(
  ...PAN_REGISTRY.flatMap((vendor) =>
    vendor.hosts.map((host) => ({ host, type: vendor.type })),
  ),
);

describe("PAN_REGISTRY：host → 类型 的单一事实源", () => {
  it("注册表里每个 host 都判回所属类型", () => {
    for (const vendor of PAN_REGISTRY) {
      for (const host of vendor.hosts) {
        expect(getPanTypeByHost(host)).toBe(vendor.type);
      }
    }
  });

  it("任意大小写与 www 变体都判回所属类型", () => {
    fc.assert(
      fc.property(vendorHost, fc.boolean(), fc.boolean(), ({ host, type }, upper, withWww) => {
        const base = normalizePanHost(host);
        const text = `${withWww ? "www." : ""}${upper ? base.toUpperCase() : base}`;
        expect(getPanTypeByHost(text)).toBe(type);
      }),
      RUNS,
    );
  });

  it("host 归一化幂等（大小写 / 空白 / www 只剥一层）", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const once = normalizePanHost(raw);
        expect(normalizePanHost(once)).toBe(once);
        expect(once).toBe(once.toLowerCase());
        expect(once.startsWith("www.")).toBe(false);
      }),
      RUNS,
    );
  });

  it("同一个 host 不会归属两个网盘", () => {
    const owner = new Map<string, PanFilter>();
    for (const vendor of PAN_REGISTRY) {
      for (const host of vendor.hosts) {
        const key = normalizePanHost(host);
        expect(owner.get(key) ?? vendor.type).toBe(vendor.type);
        owner.set(key, vendor.type);
      }
    }
  });

  it("未知 host 一律返回 null", () => {
    fc.assert(
      fc.property(
        fc.stringOf(
          fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-".split("")),
          { minLength: 3, maxLength: 12 },
        ),
        (label) => {
          expect(getPanTypeByHost(`${label}.invalid-tld`)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  it("空 host 返回 null（不匹配任何网盘）", () => {
    expect(getPanTypeByHost("")).toBeNull();
    expect(getPanTypeByHost("   ")).toBeNull();
  });
});

describe("搜索 SQL 的 host 表与注册表同源", () => {
  it("PAN_FILTER_HOSTS 覆盖注册表的全部 host（含 www 变体与分享子域）", () => {
    for (const vendor of PAN_REGISTRY) {
      const hosts = PAN_FILTER_HOSTS[vendor.type] ?? [];
      for (const host of vendor.hosts) {
        // SQL 侧是 `split_part(url,'//',2)` 的精确比较，不做 www 归一，
        // 所以 www 变体必须显式在列表里，否则「判型成功但筛选查不到」。
        expect(hosts).toContain(host);
        expect(getPanTypeByHost(host)).toBe(vendor.type);
      }
    }
  });

  it("模拟 search SQL 的 host 提取：带协议的链接都能命中 host 表", () => {
    // search.get.ts 用 `split_part(split_part(url,'//',2),'/',1) = host` 精确比较。
    // 注意：无协议 URL（`pan.baidu.com/s/x`）在这里提取为空串，属于本轮未改动的
    // 既有边界 —— SQL 侧不做协议补全（会破坏索引使用），入库依赖带协议的 URL。
    const extractSqlHost = (url: string) => url.split("//")[1]?.split("/")[0];
    for (const vendor of PAN_REGISTRY) {
      for (const host of vendor.hosts) {
        expect(PAN_FILTER_HOSTS[vendor.type]).toContain(
          extractSqlHost(`https://${host}/s/abc`),
        );
      }
    }
  });

  it("回归：189 / 123 / 115 三个筛选值都有非空 host 表", () => {
    expect(PAN_FILTER_HOSTS["189"]).toEqual(
      expect.arrayContaining(["cloud.189.cn", "ecloud.189.cn"]),
    );
    expect(PAN_FILTER_HOSTS["123"]).toEqual(
      expect.arrayContaining(["123pan.com", "www.123pan.com", "share.123pan.cn"]),
    );
    expect(PAN_FILTER_HOSTS["115"]).toEqual(
      expect.arrayContaining(["115.com", "115cdn.com"]),
    );
  });

  it("下拉项（all 除外）都能在 host 表里找到非空列表", () => {
    // 这是 search.get.ts 里 `!(pan in PAN_FILTER_HOSTS)` 的护栏：
    // 任何一项漏掉 host 表，用户选中即恒空结果。
    for (const option of PAN_FILTER_OPTIONS) {
      if (option.value === "all") {
        expect(PAN_FILTER_HOSTS.all).toEqual([]);
        continue;
      }
      expect(PAN_FILTER_HOSTS[option.value]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("all 正常：空列表表示不加网盘条件", () => {
    expect(PAN_FILTER_HOSTS.all).toHaveLength(0);
  });

  it("magnet / other 不作为筛选值（维持原行为：非法值 → 空结果）", () => {
    expect("magnet" in PAN_FILTER_HOSTS).toBe(false);
    expect("other" in PAN_FILTER_HOSTS).toBe(false);
  });
});

describe("前端下拉项与注册表一一对应", () => {
  it("顺序与取值都由注册表派生，all 固定第一", () => {
    const labelled = PAN_REGISTRY.filter(
      (vendor) => vendor.searchLabel,
    ).map((vendor) => vendor.type);
    expect(PAN_FILTER_OPTIONS.map((option) => option.value)).toEqual([
      "all",
      ...labelled,
    ]);
  });

  it("下拉项不重复，且每项都有文案", () => {
    const values = PAN_FILTER_OPTIONS.map((option) => option.value);
    expect(new Set(values).size).toBe(values.length);
    for (const option of PAN_FILTER_OPTIONS) {
      expect(option.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("没有 searchLabel 的网盘不进下拉框，但仍可判型与筛选", () => {
    for (const vendor of PAN_REGISTRY.filter((v) => !v.searchLabel)) {
      expect(PAN_FILTER_OPTIONS.some((o) => o.value === vendor.type)).toBe(
        false,
      );
      expect(PAN_FILTER_HOSTS[vendor.type]?.length ?? 0).toBeGreaterThan(0);
    }
  });
});
