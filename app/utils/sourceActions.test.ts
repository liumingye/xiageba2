import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  captchaFetch: vi.fn(),
}));

vi.mock("~/utils/captchaFetch", () => ({
  captchaFetch: h.captchaFetch,
}));

vi.mock("~/composables/useFunnyLoading", () => ({
  useFunnyLoading: () => ({
    currentText: { value: "加载中" },
    bindFetching: () => {},
    start: () => {},
    stop: () => {},
  }),
}));

import { fetchSourceTree, fetchSourceUrl } from "./sourceActions";

const jsonResponse = (body: unknown, ok = true) =>
  ({ ok, json: async () => body }) as Response;

describe("sourceActions 请求封装", () => {
  beforeEach(() => h.captchaFetch.mockReset());

  it("目录：success 为真时 ok，空目录返回空串", async () => {
    h.captchaFetch.mockResolvedValue(
      jsonResponse({ success: true, tree: "" }),
    );
    expect(await fetchSourceTree({ id: "1" })).toEqual({
      ok: true,
      data: "",
      message: "",
    });
    expect(h.captchaFetch).toHaveBeenCalledWith("/api/source/tree?id=1");
  });

  it("目录：success 为假时带回接口的 message", async () => {
    h.captchaFetch.mockResolvedValue(
      jsonResponse({ success: false, message: "资源不存在" }, false),
    );
    expect(await fetchSourceTree({ url: "https://x.com/s?k=1" })).toEqual({
      ok: false,
      data: null,
      message: "资源不存在",
    });
    expect(h.captchaFetch).toHaveBeenCalledWith(
      "/api/source/tree?url=https%3A%2F%2Fx.com%2Fs%3Fk%3D1",
    );
  });

  it("直链：以 url 非空判定成功（响应没有 success 字段）", async () => {
    h.captchaFetch.mockResolvedValue(jsonResponse({ url: "https://dl/1" }));
    expect(await fetchSourceUrl({ id: "7" })).toEqual({
      ok: true,
      data: "https://dl/1",
      message: "",
    });
    expect(h.captchaFetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ id: "7" }),
    });
  });

  it("直链：接口返回 error 而无 message 时带回 error", async () => {
    h.captchaFetch.mockResolvedValue(
      jsonResponse({ error: "需要人机验证" }, false),
    );
    expect(await fetchSourceUrl({ id: "7" })).toEqual({
      ok: false,
      data: null,
      message: "需要人机验证",
    });
  });

  it("网络异常 / 非 JSON 响应都不抛错，ok 为 false 且 message 为空", async () => {
    h.captchaFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await fetchSourceTree({ id: "1" })).toEqual({
      ok: false,
      data: null,
      message: "",
    });

    h.captchaFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error("not json");
      },
    } as unknown as Response);
    expect(await fetchSourceUrl({ id: "1" })).toEqual({
      ok: false,
      data: null,
      message: "",
    });
  });
});
