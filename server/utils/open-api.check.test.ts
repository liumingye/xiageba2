import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 开放 API 参数解析测试（server/utils/open-api.ts 的新增部分）。
 *
 * 锁三件事：
 * 1. url 必须是 http(s) 开头的明文链接 —— 开放 API 不接受站内 AES 密文
 * 2. url / id 二选一，都缺或都传一律 400
 * 3. check 的数量上限在进入检测链路之前就拦掉
 */

// open-api → utils/admin → lib/config-cache → lib/prisma 会拉起 @@/prisma/generated，
// vitest 没有 @@ 别名，这里把配置缓存整层 mock 掉
vi.mock("#server/lib/config-cache", () => ({
  getConfigValue: async () => "",
  getConfigValues: async () => ({}),
  setConfigValues: async () => {},
}));

vi.stubGlobal("createError", (options: any) =>
  Object.assign(new Error(options?.message ?? "error"), options),
);

const {
  parseOpenShareUrl,
  parseOpenUrlOrId,
  parseOpenCheckBody,
} = await import("#server/utils/open-api");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("parseOpenShareUrl", () => {
  it("接受 http(s) 明文分享链接", () => {
    expect(parseOpenShareUrl(" https://pan.quark.cn/s/abc?pwd=1234 ")).toBe(
      "https://pan.quark.cn/s/abc?pwd=1234",
    );
    expect(parseOpenShareUrl("http://pan.baidu.com/s/1abc")).toBe(
      "http://pan.baidu.com/s/1abc",
    );
  });

  it("拒绝站内 AES 密文", () => {
    expect(() => parseOpenShareUrl("Y2lwaGVyLXRleHQ=")).toThrowError(
      /明文分享链接/,
    );
  });

  it("空值与超长链接返回 400", () => {
    expect(() => parseOpenShareUrl("")).toThrowError(/缺少参数/);
    expect(() => parseOpenShareUrl("https://" + "a".repeat(600))).toThrowError(
      /长度不能超过/,
    );
  });
});

describe("parseOpenUrlOrId", () => {
  it("只传 url 时返回明文链接", () => {
    expect(parseOpenUrlOrId({ url: "https://pan.quark.cn/s/abc" })).toEqual({
      url: "https://pan.quark.cn/s/abc",
    });
  });

  it("只传 id 时原样返回", () => {
    expect(parseOpenUrlOrId({ id: " 6742f1a2b3c4d5e6f7a8b9c0 " })).toEqual({
      id: "6742f1a2b3c4d5e6f7a8b9c0",
    });
  });

  it("两者都缺 / 都传都返回 400", () => {
    expect(() => parseOpenUrlOrId({})).toThrowError(/缺少参数/);
    expect(() =>
      parseOpenUrlOrId({ url: "https://pan.quark.cn/s/abc", id: "x" }),
    ).toThrowError(/只能传一个/);
  });

  it("id 超长返回 400", () => {
    expect(() => parseOpenUrlOrId({ id: "a".repeat(65) })).toThrowError(
      /长度不能超过/,
    );
  });
});

describe("parseOpenCheckBody", () => {
  it("ids 与 urls 二选一", () => {
    expect(parseOpenCheckBody({ ids: ["a", "b"] })).toEqual({ ids: ["a", "b"] });
    expect(
      parseOpenCheckBody({ urls: ["https://pan.quark.cn/s/abc"] }),
    ).toEqual({ urls: ["https://pan.quark.cn/s/abc"] });

    expect(() => parseOpenCheckBody({})).toThrowError(/缺少参数/);
    expect(() =>
      parseOpenCheckBody({ ids: ["a"], urls: ["https://pan.quark.cn/s/abc"] }),
    ).toThrowError(/只能传一个/);
  });

  it("数量超限直接 400", () => {
    expect(() =>
      parseOpenCheckBody({
        urls: Array.from({ length: 21 }, (_, i) => `https://x/${i}`),
      }),
    ).toThrowError(/单次最多 20 个/);
  });

  it("非数组 / 脏元素 / 非对象请求体都返回 400", () => {
    expect(() => parseOpenCheckBody({ ids: "a" })).toThrowError(/必须是数组/);
    expect(() => parseOpenCheckBody({ ids: ["a", null] })).toThrowError(
      /空值或非字符串/,
    );
    expect(() => parseOpenCheckBody(["a"])).toThrowError(/JSON 对象/);
    expect(() => parseOpenCheckBody(null)).toThrowError(/JSON 对象/);
  });
});
