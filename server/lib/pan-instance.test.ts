import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  class MockClient {}
  const client = new MockClient();

  return {
    client,
    adapter: {
      types: ["quark"],
      clientClass: MockClient,
      createClient: vi.fn(() => client),
      createTempClient: vi.fn(),
      listRootDirs: vi.fn(),
      check: vi.fn(),
      getAccountName: vi.fn(),
      deleteFiles: vi.fn(),
      transfer: vi.fn(),
      buildTree: vi.fn(),
      keepAlive: vi.fn(),
    },
  };
});

vi.mock("#server/lib/pan/adapters", () => ({
  getAdapterByType: vi.fn(() => h.adapter),
  getAdapterByClient: vi.fn(() => h.adapter),
}));

vi.mock("#server/utils/source", () => ({
  disableSource: vi.fn(),
  updateRefreshTokenByAccountId: vi.fn(),
}));

vi.mock("#server/lib/pan/ad-filter", () => ({
  scheduleAdCleanup: vi.fn(),
  filterAdFiles: vi.fn((files) => files),
}));

vi.useFakeTimers();
const { cleanClient, getClientByAccount } = await import(
  "#server/lib/pan-instance"
);

const account = {
  id: 1,
  type: "quark",
  cookie: "cookie",
  refreshToken: "",
  accessToken: "",
  expiresAt: null,
  tempDir: "",
  status: 1,
  createdAt: new Date(),
  updatedAt: null,
};

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  cleanClient(account.id);
  h.adapter.createClient.mockClear();
  h.adapter.keepAlive.mockReset();
});

describe("网盘客户端定时保活", () => {
  it("异步保活失败会被捕获，不会形成未处理 Promise 拒绝", async () => {
    const error = new Error("network down");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    h.adapter.keepAlive.mockRejectedValue(error);

    try {
      await getClientByAccount(account);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(h.adapter.keepAlive).toHaveBeenCalledTimes(1);
      expect(errorLog).toHaveBeenCalledWith(
        "[pan-instance] 账号 1 保活失败:",
        error,
      );
    } finally {
      errorLog.mockRestore();
    }
  });

  it("夸克适配器将客户端保活 Promise 交给调度方捕获", async () => {
    const { quarkUCAdapter } = await vi.importActual(
      "#server/lib/pan/adapters/quarkuc",
    );
    const keepAlivePromise = Promise.resolve();
    const client = { keepAlive: vi.fn(() => keepAlivePromise) };

    const result = quarkUCAdapter.keepAlive?.(client as any);

    expect(result).toBe(keepAlivePromise);
    await result;
  });
});
