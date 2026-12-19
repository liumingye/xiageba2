import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 开放 API 四个新接口的入口行为测试。
 *
 * 重点锁两件事：
 * 1. open 版不做人机验证、不做 IP 转存限额（Token 即准入凭证）
 * 2. open 版与站内共用同一份单飞锁 / 缓存键 —— 同一条链接并发请求只转存一次
 */

const h = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
  body: {} as any,
  /** resolveGeturl 收到的入参 */
  geturlInputs: [] as any[],
  /** resolveTree 收到的入参 */
  treeInputs: [] as any[],
  /** resolveCheck 收到的入参 */
  checkInputs: [] as any[],
  /** 是否有人调用了 BOT 防御闸门 */
  botDefenseCalls: 0,
  /** 是否有人查询了 IP 今日转存次数 */
  limitCalls: 0,
}));

vi.mock("#server/lib/pan/geturl-core", () => ({
  resolveGeturl: async (_event: any, input: any) => {
    h.geturlInputs.push(input);
    return { url: "https://pan.quark.cn/s/transferred" };
  },
}));

vi.mock("#server/lib/pan/tree-core", () => ({
  resolveTree: async (input: any) => {
    h.treeInputs.push(input);
    return { tree: "目录", success: true };
  },
}));

vi.mock("#server/lib/pan/check-core", () => ({
  resolveCheck: async (input: any) => {
    h.checkInputs.push(input);
    return { success: true, statuses: {} };
  },
}));

vi.mock("#server/utils/bot-defense", () => ({
  assertBotDefense: async () => {
    h.botDefenseCalls++;
  },
}));

// open-api → utils/admin → lib/config-cache → lib/prisma 会拉起 @@/prisma/generated，
// vitest 没有 @@ 别名，这里把配置缓存整层 mock 掉
vi.mock("#server/lib/config-cache", () => ({
  getConfigValue: async () => "",
  getConfigValues: async () => ({}),
  setConfigValues: async () => {},
}));

vi.mock("#server/lib/geturl-record", () => ({
  GETURL_DAILY_LIMIT: 10,
  getClientIp: () => "203.0.113.9",
  getTodayGeturlCount: async () => {
    h.limitCalls++;
    return 0;
  },
  incrementTodayGeturlCount: async () => {},
}));

vi.stubGlobal("defineEventHandler", (fn: any) => fn);
vi.stubGlobal("getQuery", () => h.query);
vi.stubGlobal("readBody", async () => h.body);
vi.stubGlobal("createError", (options: any) =>
  Object.assign(new Error(options?.message ?? "error"), options),
);

const geturlHandler = (await import("#server/api/open/source/geturl.post"))
  .default;
const treeHandler = (await import("#server/api/open/source/tree.get")).default;
const checkHandler = (await import("#server/api/open/source/check.post"))
  .default;

const event = () => ({ context: {}, method: "POST", headers: { set: () => {} } });

beforeEach(() => {
  h.query = {};
  h.body = {};
  h.geturlInputs = [];
  h.treeInputs = [];
  h.checkInputs = [];
  h.botDefenseCalls = 0;
  h.limitCalls = 0;
});

describe("POST /api/open/source/geturl", () => {
  it("明文链接直接透传给核心层，且不做人机验证与 IP 限额", async () => {
    h.body = { url: "https://pan.quark.cn/s/abc?pwd=1234" };

    const res: any = await geturlHandler(event() as any);

    expect(res).toEqual({ url: "https://pan.quark.cn/s/transferred" });
    expect(h.geturlInputs).toEqual([
      { url: "https://pan.quark.cn/s/abc?pwd=1234", id: undefined },
    ]);
    expect(h.botDefenseCalls).toBe(0);
    expect(h.limitCalls).toBe(0);
  });

  it("传 id 时走 id 分支", async () => {
    h.body = { id: "6742f1a2b3c4d5e6f7a8b9c0" };

    await geturlHandler(event() as any);

    expect(h.geturlInputs).toEqual([
      { url: undefined, id: "6742f1a2b3c4d5e6f7a8b9c0" },
    ]);
  });

  it("传站内 AES 密文会被拒", async () => {
    h.body = { url: "Y2lwaGVyLXRleHQ=" };

    await expect(geturlHandler(event() as any)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(h.geturlInputs).toHaveLength(0);
  });
});

describe("GET /api/open/source/tree", () => {
  it("明文链接透传给核心层，不做人机验证", async () => {
    h.query = { url: "https://pan.baidu.com/s/1abc?pwd=6666" };

    const res: any = await treeHandler(event() as any);

    expect(res).toEqual({ tree: "目录", success: true });
    expect(h.treeInputs).toEqual([
      { url: "https://pan.baidu.com/s/1abc?pwd=6666", id: undefined },
    ]);
    expect(h.botDefenseCalls).toBe(0);
  });

  it("url 与 id 同时存在时返回 400", async () => {
    h.query = { url: "https://pan.baidu.com/s/1abc", id: "x" };

    await expect(treeHandler(event() as any)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(h.treeInputs).toHaveLength(0);
  });
});

describe("POST /api/open/source/check", () => {
  it("明文链接不传 decryptUrls，且使用独立缓存键命名空间", async () => {
    h.body = { urls: ["https://pan.quark.cn/s/abc"] };

    const res: any = await checkHandler(event() as any);

    expect(res.success).toBe(true);
    expect(h.checkInputs).toEqual([
      {
        ids: undefined,
        urls: ["https://pan.quark.cn/s/abc"],
        urlKeyPrefix: "pancheck:open:status:url:",
      },
    ]);
    // 开放 API 的 urls 是明文，绝不能挂 decryptUrls
    expect(h.checkInputs[0].decryptUrls).toBeUndefined();
  });

  it("超过 20 条直接 400，不触达检测链路", async () => {
    h.body = {
      urls: Array.from({ length: 21 }, (_, i) => `https://pan.quark.cn/s/${i}`),
    };

    await expect(checkHandler(event() as any)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(h.checkInputs).toHaveLength(0);
  });
});
