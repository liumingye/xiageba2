import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 首页分类接口（withLatest=true）对「最新资源」伪分类卡片的开关。
 *
 * 该卡片不是数据库分类，而是接口动态插入的 id=0 项；后台开关写
 * Config KV 的 category_show_latest。默认（不存在 / 空串）必须保持显示。
 */

const h = vi.hoisted(() => ({
  showLatest: "" as string,
  query: {} as Record<string, unknown>,
}));

vi.mock("#server/lib/config-cache", () => ({
  getConfigValue: async () => h.showLatest,
}));

vi.mock("#server/lib/prisma", () => ({
  prisma: {
    category: {
      findMany: async () => [{ id: 1, name: "电影", image: "" }],
    },
  },
  dbPool: {
    query: async () => ({ rows: [] }),
  },
}));

vi.mock("#shared/utils", () => ({
  getStorageType: () => "other",
}));

vi.stubGlobal("defineCachedEventHandler", (fn: any) => fn);
vi.stubGlobal("getQuery", () => h.query);

const { default: handler } = await import("#server/api/category/index.get");

const run = async () => handler({} as any);

beforeEach(() => {
  h.showLatest = "";
  h.query = { withLatest: "true" };
});

describe("GET /api/category?withLatest=true", () => {
  it("配置缺失时默认插入「最新资源」卡片（保持历史行为）", async () => {
    const res = await run();

    expect(res.data[0]).toMatchObject({ id: 0, name: "最新资源" });
    expect(res.data.some((cat: any) => cat.id === 1)).toBe(true);
  });

  it("配置为 true 时继续插入「最新资源」卡片", async () => {
    h.showLatest = "true";

    const res = await run();

    expect(res.data[0].id).toBe(0);
  });

  it("配置为 false 时不下发「最新资源」卡片，普通分类不受影响", async () => {
    h.showLatest = "false";

    const res = await run();

    expect(res.data.some((cat: any) => cat.id === 0)).toBe(false);
    expect(res.data.map((cat: any) => cat.id)).toEqual([1]);
  });
});
