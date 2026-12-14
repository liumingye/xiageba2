/**
 * getStorageType 的属性测试。
 *
 * 修复前的反例（`new URL()` + 全局 `url.replace("www.", "")` 造成的）：
 *  - `HTTPS://WWW.PAN.BAIDU.COM/s/x` → other（www 前缀大小写敏感，未剥离）；
 *  - `pan.baidu.com/s/x`（无协议）→ other（new URL 抛错）；
 *  - 而 `parseShareUrl` 对同一串文本都判 baidu。
 * 现在协议、大小写、www 与无协议形态统一走注册表归一。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { getStorageType } from "./index";
import { PAN_REGISTRY, normalizePanHost, type PanFilter } from "../pan-registry";

const RUNS = { numRuns: 300 };

const SCHEMES = ["", "https://", "http://", "HTTPS://", "Http://"];

/** 注册表 host 去掉 www 后的 (host, 类型) 组合 */
const baseVendorHost = fc.constantFrom(
  ...PAN_REGISTRY.flatMap((vendor) =>
    vendor.hosts.map((host) => ({
      host: normalizePanHost(host),
      type: vendor.type,
    })),
  ),
);

const ALL_TYPES: ReadonlySet<PanFilter> = new Set([
  "all",
  ...PAN_REGISTRY.map((vendor) => vendor.type),
  "magnet",
  "other",
]);

describe("getStorageType 归一化不变量", () => {
  it("协议大小写 / www / host 大小写 / 无协议 都不改变判型", () => {
    fc.assert(
      fc.property(
        baseVendorHost,
        fc.constantFrom(...SCHEMES),
        fc.boolean(),
        fc.boolean(),
        ({ host, type }, scheme, upperHost, withWww) => {
          const text = `${scheme}${withWww ? "www." : ""}${upperHost ? host.toUpperCase() : host}/s/AbC123`;
          expect(getStorageType(text)).toBe(type);
        },
      ),
      RUNS,
    );
  });

  it("前后空白不影响判型", () => {
    fc.assert(
      fc.property(baseVendorHost, fc.constantFrom(...SCHEMES), ({ host, type }, scheme) => {
        const text = `${scheme}${host}/s/AbC123`;
        expect(getStorageType(`  ${text}  `)).toBe(type);
      }),
      RUNS,
    );
  });

  it("任意字符串都不抛异常，且返回值落在合法取值内", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const type = getStorageType(raw);
        expect(ALL_TYPES.has(type)).toBe(true);
      }),
      RUNS,
    );
  });

  it("无法识别的 host 返回 other，不会误判成某个网盘", () => {
    fc.assert(
      fc.property(
        fc.stringOf(
          fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-".split("")),
          { minLength: 3, maxLength: 12 },
        ),
        (label) => {
          expect(getStorageType(`https://${label}.invalid-tld/s/x`)).toBe(
            "other",
          );
        },
      ),
      RUNS,
    );
  });
});

describe("getStorageType 反例回归", () => {
  it("大写协议 + 大写 www：HELLO 形态不再判 other", () => {
    expect(getStorageType("HTTPS://WWW.PAN.BAIDU.COM/s/1AbCdEf")).toBe("baidu");
  });

  it("无协议链接与带协议链接判型一致", () => {
    expect(getStorageType("pan.baidu.com/s/1AbCdEf")).toBe("baidu");
    expect(getStorageType("www.pan.baidu.com/s/1AbCdEf")).toBe("baidu");
    expect(getStorageType("WWW.PAN.BAIDU.COM/s/1AbCdEf")).toBe("baidu");
  });

  it("magnet 不依赖协议大小写", () => {
    const hash = "abcdef1234567890abcdef1234567890abcdef12";
    expect(getStorageType(`magnet:?xt=urn:btih:${hash}`)).toBe("magnet");
    expect(getStorageType(`MAGNET:?xt=urn:btih:${hash}`)).toBe("magnet");
  });

  it("magnet 判定不受 host 相似字符干扰", () => {
    fc.assert(
      fc.property(fc.hexaString({ minLength: 40, maxLength: 40 }), (hash) => {
        expect(getStorageType(`magnet:?xt=urn:btih:${hash}`)).toBe("magnet");
      }),
      RUNS,
    );
  });

  it("协议写成 host:port 形态（pan.baidu.com:8080）仍能识别", () => {
    expect(getStorageType("pan.baidu.com:8080/s/1AbCdEf")).toBe("baidu");
  });
});
