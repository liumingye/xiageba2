import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 后台「显示最新资源」配置接口。
 *
 * 锁定 Config KV 的 key 名、布尔值序列化，以及保存后清理首页分类缓存。
 */

const h = vi.hoisted(() => ({
  stored: "",
  writes: [] as { key: string; value: string }[],
  cleared: [] as string[],
  body: {} as any,
}));

vi.mock("#server/lib/config-cache", () => ({
  getConfigValues: async (keys: string[]) => ({ [keys[0]]: h.stored }),
  setConfigValues: async (configs: { key: string; value: string }[]) => {
    h.writes.push(...configs);
    return { success: true };
  },
}));

vi.mock("#server/utils/cache", () => ({
  clearCacheNitroHandlers: async (key: string) => {
    h.cleared.push(key);
  },
}));

// Nitro 自动导入
vi.stubGlobal("defineEventHandler", (fn: any) => fn);
vi.stubGlobal("readBody", async () => h.body);
vi.stubGlobal("createError", (o: any) => Object.assign(new Error(o.message), o));

const { default: handler } = await import("#server/api/admin/config/category");

const run = async (method: string, body: any = {}) => {
  h.body = body;
  try {
    return await handler({ method } as any);
  } catch (e) {
    return e as any;
  }
};

beforeEach(() => {
  h.stored = "";
  h.writes = [];
  h.cleared = [];
});

describe("admin config category", () => {
  it("GET 返回 category_show_latest 当前值", async () => {
    h.stored = "false";

    expect(await run("GET")).toEqual({
      data: { category_show_latest: "false" },
    });
  });

  it("POST false 写入 false 并清理首页分类缓存", async () => {
    expect(await run("POST", { category_show_latest: false })).toEqual({
      success: true,
    });

    expect(h.writes).toEqual([
      { key: "category_show_latest", value: "false" },
    ]);
    expect(h.cleared).toEqual(["api-category-index-v1"]);
  });

  it("POST true 写入 true", async () => {
    await run("POST", { category_show_latest: true });

    expect(h.writes).toEqual([{ key: "category_show_latest", value: "true" }]);
  });

  it("未知值归一为 true，默认保持显示", async () => {
    await run("POST", { category_show_latest: "yes" });

    expect(h.writes).toEqual([{ key: "category_show_latest", value: "true" }]);
  });

  it("不支持的方法返回 405", async () => {
    expect(await run("DELETE")).toMatchObject({ statusCode: 405 });
  });
});
