import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 后台分类接口契约测试。
 *
 * 重点锁定新增的 isShowLatest：
 * - 新增时不传 → 默认 true（与历史线上表现一致，首页照常展示最新资源）
 * - 编辑时不传 → 不覆盖数据库现值
 * - 非布尔脏值 → 400，而不是交给 Prisma 抛 500
 */

const h = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
  body: {} as any,
  rows: [] as any[],
  total: 0,
  createArgs: [] as any[],
  updateArgs: [] as any[],
}));

vi.mock("#server/lib/prisma", () => ({
  prisma: {
    category: {
      findMany: async () => h.rows,
      count: async () => h.total,
      create: async (args: any) => {
        h.createArgs.push(args);
        return { id: 1, ...args.data };
      },
      update: async (args: any) => {
        h.updateArgs.push(args);
        return { id: args.where.id, ...args.data };
      },
      delete: async () => ({ id: 1 }),
    },
  },
}));

vi.mock("#server/lib/categoryCache", () => ({
  clearCategoryNameMapCache: async () => {},
}));

// server/utils/admin.ts 顶层依赖 configCache，避免它把真实 prisma 拖进来
vi.mock("#server/lib/configCache", () => ({
  getConfigValues: async () => ({}),
  setConfigValues: async () => ({}),
}));

vi.stubGlobal("defineEventHandler", (fn: any) => fn);
vi.stubGlobal("getQuery", () => h.query);
vi.stubGlobal("readBody", async () => h.body);
vi.stubGlobal("createError", (o: any) => Object.assign(new Error(o.message), o));

const { default: indexHandler } = await import("./index");
const { default: idHandler } = await import("./[id]");

const runIndex = async (method: string) => {
  try {
    return await indexHandler({ method } as any);
  } catch (e) {
    return e as any;
  }
};

const runId = async (method: string, id = "3") => {
  try {
    return await idHandler({
      method,
      context: { params: { id } },
    } as any);
  } catch (e) {
    return e as any;
  }
};

beforeEach(() => {
  h.query = {};
  h.body = {};
  h.rows = [];
  h.total = 0;
  h.createArgs = [];
  h.updateArgs = [];
});

describe("GET /api/admin/category", () => {
  it("列表透出 isShowLatest 字段", async () => {
    h.rows = [{ id: 1, name: "电影", isShowLatest: false }];
    h.total = 1;

    const res = await runIndex("GET");

    expect(res).toMatchObject({
      data: [{ id: 1, name: "电影", isShowLatest: false }],
      total: 1,
    });
  });
});

describe("POST /api/admin/category", () => {
  it("未传 isShowLatest 时默认 true，保持现有线上表现", async () => {
    h.body = { name: " 电影 " };

    const res = await runIndex("POST");

    expect(res.success).toBe(true);
    expect(h.createArgs[0].data).toMatchObject({
      name: "电影",
      isShowLatest: true,
    });
  });

  it("显式传 false 时落库 false", async () => {
    h.body = { name: "电影", isShowLatest: false };

    await runIndex("POST");

    expect(h.createArgs[0].data.isShowLatest).toBe(false);
  });

  it("isShowLatest 传字符串时返回 400，而不是 500", async () => {
    h.body = { name: "电影", isShowLatest: "false" };

    const res = await runIndex("POST");

    expect(res).toMatchObject({
      statusCode: 400,
      message: "isShowLatest 必须是布尔值",
    });
    expect(h.createArgs).toHaveLength(0);
  });
});

describe("PUT /api/admin/category/:id", () => {
  it("未传 isShowLatest 时不覆盖数据库现值", async () => {
    h.body = { name: "电影" };

    await runId("PUT");

    expect(h.updateArgs[0].data).not.toHaveProperty("isShowLatest");
  });

  it("显式传 false 时更新为 false", async () => {
    h.body = { name: "电影", isShowLatest: false };

    await runId("PUT");

    expect(h.updateArgs[0].data.isShowLatest).toBe(false);
  });

  it("isShowLatest 传数字时返回 400", async () => {
    h.body = { name: "电影", isShowLatest: 1 };

    const res = await runId("PUT");

    expect(res).toMatchObject({ statusCode: 400 });
    expect(h.updateArgs).toHaveLength(0);
  });
});
