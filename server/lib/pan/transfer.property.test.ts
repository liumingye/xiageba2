/**
 * 网盘转存的分享域白名单属性测试。
 *
 * 覆盖的历史修复：
 * - 5f7bb9ef「geturl 白名单验证，防止 SSRF」：只有白名单域名才允许进入转存链路，
 *   否则任意 URL 都可能被拿去打内网 / 第三方接口。
 * - ce1878bf「验证最后响应的域名是否在白名单中」：同一条约束在转存入口必须
 *   先于「选账号 / 建客户端 / 调 SDK」发生，绝不能先发请求再校验。
 *
 * 属性断言的是「任意 URL 形态」下的短路顺序：
 * 非白名单 URL 恒不触达账号池与网盘适配器，且原样返回。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

const h = vi.hoisted(() => ({
  accountCalls: 0,
  adapterCalls: 0,
  clientCalls: 0,
  /** 适配器收到的上下文，用于核对 fid / passcode 是否被原样透传 */
  lastContext: null as null | {
    sourceUrl: string;
    fid: string;
    passcode: string;
    sourceId?: string;
  },
  shareUrl: "https://pan.quark.cn/s/transferred",
}));

vi.mock("#server/lib/prisma", () => ({
  prisma: {
    source: { update: async () => ({}) },
    sourceTemp: { create: async () => ({}) },
  },
}));

vi.mock("#server/lib/redis", () => ({
  setRedisCache: async () => {},
}));

vi.mock("#server/lib/pan-instance", () => ({
  getClientByAccount: async () => {
    h.clientCalls++;
    return { instance: true };
  },
}));

vi.mock("#server/lib/account-cache", () => ({
  getRandomAccountByType: async () => {
    h.accountCalls++;
    return { id: 1, type: "quark" };
  },
}));

vi.mock("#server/lib/const", () => ({ THIRTY_MINUTES: 1800 }));

vi.mock("#server/lib/pan/adapters", () => ({
  getAdapterByType: () => {
    h.adapterCalls++;
    return {
      types: ["quark", "baidu", "xunlei", "uc", "guangya", "c139"],
      transfer: async (
        _event: unknown,
        _account: unknown,
        _client: unknown,
        ctx: {
          sourceUrl: string;
          fid: string;
          passcode: string;
          sourceId?: string;
        },
      ) => {
        h.lastContext = ctx;
        return { shareUrl: h.shareUrl, fids: [`${ctx.fid}-copy`] };
      },
    };
  },
}));

vi.stubGlobal("createError", (options: any) =>
  Object.assign(new Error(options?.message ?? "error"), options),
);

const { transferShareUrl } = await import("#server/lib/pan/transfer");
const { ALLOWED_HOSTS } = await import("#server/lib/pan/share-url");

const RUNS = { numRuns: 300 };

const event = { waitUntil: () => {} } as any;

const resetCounters = () => {
  h.accountCalls = 0;
  h.adapterCalls = 0;
  h.clientCalls = 0;
  h.lastContext = null;
};

const isAllowedUrl = (raw: string): boolean => {
  try {
    return ALLOWED_HOSTS.has(new URL(raw).hostname.toLowerCase());
  } catch {
    return false;
  }
};

/** 明确不属于白名单的 URL 形态（含 userinfo、子域、回溯、IP、protocol-relative） */
const nonWhitelistedUrl = fc.oneof(
  fc.string({ maxLength: 48 }).filter((s) => !isAllowedUrl(s)),
  fc
    .tuple(
      fc.constantFrom(
        "evil.example",
        "pan.quark.cn.evil.example",
        "127.0.0.1",
        "localhost",
        "10.0.0.1",
        "[::1]",
        "evil.example/pan.quark.cn",
      ),
      fc.stringOf(fc.constantFrom("a", "b", "1", "-", "_"), { maxLength: 10 }),
    )
    .map(([host, fid]) => `https://${host}/s/${fid}`)
    .filter((u) => !isAllowedUrl(u)),
  // userinfo 伪装：真正的 hostname 是 evil.example
  fc.constant("https://pan.quark.cn:443@evil.example/s/abc"),
  fc.constant("https://pan.quark.cn%2eevil.example/s/abc"),
  fc.constant("https://evil.example/?next=https://pan.quark.cn/s/abc"),
  // protocol-relative
  fc.constant("//evil.example/s/abc"),
);

const fidArb = fc.stringOf(
  fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-_".split("")),
  { minLength: 1, maxLength: 20 },
);
const passcodeArb = fc.stringOf(
  fc.constantFrom(..."abcdABCD0123".split("")),
  { maxLength: 8 },
);
const panType = fc.constantFrom("quark", "baidu", "xunlei", "uc", "guangya", "c139");

beforeEach(resetCounters);

describe("分享域白名单的短路不变量", () => {
  it("非白名单 / 非法 URL：原样返回且绝不触达账号池与适配器", async () => {
    await fc.assert(
      fc.asyncProperty(nonWhitelistedUrl, panType, fidArb, async (url, type, fid) => {
        resetCounters();

        const result = await transferShareUrl(event, url, type as any, fid, "abcd");

        expect(result.transferred).toBe(false);
        expect(result.url).toBe(url);
        expect(h.accountCalls).toBe(0);
        expect(h.clientCalls).toBe(0);
        expect(h.adapterCalls).toBe(0);
      }),
      RUNS,
    );
  });

  it("任意字符串都不会让转存入口抛异常", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ maxLength: 64 }),
        fc.string({ maxLength: 16 }),
        async (url, fid) => {
          resetCounters();
          await expect(
            transferShareUrl(event, url, "quark", fid, ""),
          ).resolves.toMatchObject({ url });
        },
      ),
      RUNS,
    );
  });

  it("白名单域名：正常进入转存，fid / passcode 原样透传给适配器", async () => {
    const hosts = Array.from(ALLOWED_HOSTS);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...hosts),
        panType,
        fidArb,
        passcodeArb,
        fc.option(fc.uuid(), { nil: undefined }),
        async (host, type, fid, passcode, sourceId) => {
          resetCounters();
          const url = `https://${host}/s/${fid}`;

          const result = await transferShareUrl(
            event,
            url,
            type as any,
            fid,
            passcode,
            sourceId,
          );

          expect(result.transferred).toBe(true);
          expect(result.url).toBe(h.shareUrl);
          expect(h.accountCalls).toBe(1);
          expect(h.clientCalls).toBe(1);
          expect(h.adapterCalls).toBe(1);
          expect(h.lastContext).toEqual({
            sourceUrl: url,
            fid,
            passcode,
            sourceId,
          });
        },
      ),
      { numRuns: 120 },
    );
  });

  it("白名单域名 + unknown / 空 fid：仍然不转存（避免无意义地占账号配额）", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Array.from(ALLOWED_HOSTS)),
        fc.oneof(fc.constant("unknown"), panType),
        async (host, type) => {
          resetCounters();
          const url = `https://${host}/s/abc`;
          const result = await transferShareUrl(event, url, type as any, "", "");

          // unknown 类型与空 fid 都在选账号之前短路
          expect(result.transferred).toBe(false);
          expect(result.url).toBe(url);
          expect(h.accountCalls).toBe(0);
          expect(h.clientCalls).toBe(0);
          expect(h.adapterCalls).toBe(0);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("历史反例（回归锚点）", () => {
  it("userinfo 伪装不能绕过白名单", async () => {
    resetCounters();
    const url = "https://pan.quark.cn@evil.example/s/abc";
    const result = await transferShareUrl(event, url, "quark", "abc", "");
    expect(result.transferred).toBe(false);
    expect(h.adapterCalls).toBe(0);
    expect(h.accountCalls).toBe(0);
  });

  it("把白名单域名放在 path / query 里不算白名单", async () => {
    for (const url of [
      "https://evil.example/pan.quark.cn/s/abc",
      "https://evil.example/?u=https://pan.quark.cn/s/abc",
      "https://pan.quark.cn.evil.example/s/abc",
    ]) {
      resetCounters();
      const result = await transferShareUrl(event, url, "quark", "abc", "");
      expect(result.transferred, url).toBe(false);
      expect(h.adapterCalls, url).toBe(0);
    }
  });
});
