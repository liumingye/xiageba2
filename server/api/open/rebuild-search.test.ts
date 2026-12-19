// 开放 API 重建索引：参数校验、全有或全无启动、与后台共用同一把运行锁。

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  body: undefined as unknown,
  bodyError: null as Error | null,
  query: {} as Record<string, unknown>,
  redisWrites: [] as Array<{ key: string; value: any }>,
  redisMap: {} as Record<string, any>,
  gate: null as Promise<void> | null,
}));

vi.mock("#server/lib/prisma", () => ({
  dbPool: {
    async query() {
      if (h.gate) await h.gate;
      return { rows: [] };
    },
  },
}));

vi.mock("#server/utils/jieba", () => ({
  buildTokens: () => "tokens",
}));

vi.mock("#server/utils/source", () => ({
  buildSourceSearchTokens: (s: any) => `tokens:${s.title ?? ""}`,
}));

vi.mock("#server/lib/redis", () => ({
  setRedisCache: async (key: string, value: any) => {
    h.redisMap[key] = value;
    h.redisWrites.push({ key, value });
  },
  getRedisCache: async (key: string) => h.redisMap[key] ?? null,
}));

vi.stubGlobal("defineEventHandler", (fn: any) => fn);
vi.stubGlobal("readBody", async () => {
  if (h.bodyError) throw h.bodyError;
  return h.body;
});
vi.stubGlobal("getQuery", () => h.query);
vi.stubGlobal("createError", (o: any) => Object.assign(new Error(o.message), o));

const { getSearchRebuildTask } = await import("#server/lib/rebuild-search");
const { default: openPost } = await import("#server/api/open/rebuild-search.post");
const { default: openStatus } = await import("#server/api/open/rebuild-status.get");
const { default: adminMusicPost } = await import(
  "#server/api/admin/music/rebuild-search.post"
);
const { default: adminSourcePost } = await import(
  "#server/api/admin/source/rebuild-search.post"
);

const tick = () => new Promise((r) => setTimeout(r, 20));

const waitIdle = async () => {
  for (let i = 0; i < 50; i++) {
    const busy =
      getSearchRebuildTask("music").isRunning() ||
      getSearchRebuildTask("source").isRunning();
    if (!busy) return;
    await tick();
  }
  throw new Error("重建任务未在预期时间内结束");
};

const post = (body: unknown) => {
  h.body = body;
  return openPost({} as any);
};

// 让后台任务卡在 dbPool.query 里，返回释放函数
const blockDb = () => {
  let release!: () => void;
  h.gate = new Promise<void>((r) => (release = r));
  return () => {
    h.gate = null;
    release();
  };
};

describe("开放 API 重建索引", () => {
  beforeEach(async () => {
    h.body = undefined;
    h.bodyError = null;
    h.query = {};
    h.redisWrites = [];
    h.redisMap = {};
    await waitIdle();
  });

  it("无请求体时同时启动 music 与 source", async () => {
    await expect(post(undefined)).resolves.toMatchObject({
      success: true,
      targets: ["music", "source"],
      mode: "inc",
    });

    await waitIdle();
    expect(h.redisMap["status:rebuild:music"].status).toBe("done");
    expect(h.redisMap["status:rebuild:source"].status).toBe("done");
  });

  it("指定 target 时只启动该目标", async () => {
    await post({ target: "music" });
    await waitIdle();

    const keys = new Set(h.redisWrites.map((w) => w.key));
    expect(keys).toEqual(new Set(["status:rebuild:music"]));
  });

  it("all: true 为全量重建", async () => {
    await expect(post({ target: "source", all: true })).resolves.toMatchObject({
      mode: "all",
    });
    await waitIdle();
    expect(h.redisMap["status:rebuild:source"].type).toBe("all");
  });

  it("all 只认布尔 true", async () => {
    await expect(post({ target: "music", all: "true" })).resolves.toMatchObject({
      mode: "inc",
    });
    await waitIdle();
    await expect(post({ target: "music", all: 1 })).resolves.toMatchObject({
      mode: "inc",
    });
    await waitIdle();
  });

  it("非法 target 或非对象请求体返回 400", async () => {
    for (const body of [{ target: "video" }, { target: 123 }, "music", [1]]) {
      await expect(post(body)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(h.redisWrites).toHaveLength(0);
  });

  it("目标运行中时返回 423 并附带目标", async () => {
    const release = blockDb();
    await post({ target: "music" });
    expect(getSearchRebuildTask("music").isRunning()).toBe(true);

    await expect(post({ target: "music" })).rejects.toMatchObject({
      statusCode: 423,
      data: { target: "music" },
    });

    release();
    await waitIdle();
  });

  it("无 target 时任一目标在运行则整单 423 且一个都不启动", async () => {
    const release = blockDb();
    await post({ target: "source" });

    h.redisWrites.length = 0;
    await expect(post(undefined)).rejects.toMatchObject({
      statusCode: 423,
      data: { target: "source" },
    });
    expect(getSearchRebuildTask("music").isRunning()).toBe(false);
    expect(h.redisWrites).toHaveLength(0);

    release();
    await waitIdle();
  });

  it("与后台共用运行锁：后台先启动，开放 API 得到 423", async () => {
    const release = blockDb();
    h.body = { all: false };
    await adminMusicPost({} as any);
    expect(getSearchRebuildTask("music").isRunning()).toBe(true);

    await expect(post({ target: "music" })).rejects.toMatchObject({
      statusCode: 423,
      data: { target: "music" },
    });

    release();
    await waitIdle();
  });

  it("与后台共用运行锁：开放 API 先启动，后台得到 423", async () => {
    const release = blockDb();
    await post({ target: "source" });

    h.body = { all: false };
    await expect(adminSourcePost({} as any)).rejects.toMatchObject({
      statusCode: 423,
    });

    release();
    await waitIdle();
  });

  it("readBody 抛错后锁保持可用，后续请求仍能启动", async () => {
    h.bodyError = new Error("invalid json");
    await expect(openPost({} as any)).rejects.toThrow("invalid json");

    h.bodyError = null;
    await expect(post({ target: "music" })).resolves.toMatchObject({
      success: true,
    });
    await waitIdle();
  });

  it("状态接口不带 target 时返回两个目标", async () => {
    await expect(openStatus({} as any)).resolves.toEqual({
      music: { status: "idle", current: 0 },
      source: { status: "idle", current: 0 },
    });
  });

  it("状态接口带 target 时返回扁平对象", async () => {
    h.redisMap["status:rebuild:source"] = {
      status: "running",
      current: 1200,
      type: "inc",
      updatedAt: 1730000000000,
    };
    h.query = { target: "source" };

    await expect(openStatus({} as any)).resolves.toEqual({
      status: "running",
      current: 1200,
      type: "inc",
      updatedAt: 1730000000000,
    });
  });

  it("状态接口非法 target 返回 400", async () => {
    for (const query of [{ target: "foo" }, { target: ["a", "b"] }]) {
      h.query = query;
      await expect(openStatus({} as any)).rejects.toMatchObject({
        statusCode: 400,
      });
    }
  });
});
