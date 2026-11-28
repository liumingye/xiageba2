import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fetchSourceTree: vi.fn(),
  fetchSourceUrl: vi.fn(),
}));

vi.mock("~/utils/sourceActions", () => ({
  fetchSourceTree: h.fetchSourceTree,
  fetchSourceUrl: h.fetchSourceUrl,
}));

vi.mock("~/composables/useFunnyLoading", () => ({
  useFunnyLoading: () => ({
    currentText: { value: "加载中" },
    bindFetching: () => {},
    start: () => {},
    stop: () => {},
  }),
}));

import { useSourceModals } from "./useSourceModals";

/** 可手动控制的未决请求 */
const deferred = () => {
  let resolve!: (v: any) => void;
  const promise = new Promise<any>((r) => (resolve = r));
  return { promise, resolve };
};

beforeEach(() => {
  h.fetchSourceTree.mockReset();
  h.fetchSourceUrl.mockReset();
});

describe("useSourceModals 序号守卫", () => {
  it("直链弹窗：连点两条，先发的请求后返回时被丢弃", async () => {
    const first = deferred();
    const second = deferred();
    h.fetchSourceUrl
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const m = useSourceModals();
    const p1 = m.openModal({ item: { id: "1", title: "A" } });
    const p2 = m.openModal({ item: { id: "2", title: "B" } });

    expect(m.modalTitle.value).toBe("B");

    second.resolve({ ok: true, data: "https://dl/B", message: "" });
    await p2;
    expect(m.modalUrl.value).toBe("https://dl/B");
    expect(m.modalFetching.value).toBe(false);

    first.resolve({ ok: true, data: "https://dl/A", message: "" });
    await p1;
    expect(m.modalTitle.value).toBe("B");
    expect(m.modalUrl.value).toBe("https://dl/B");
  });

  it("直链弹窗：旧请求在加载期间返回，不会提前结束新请求的加载态", async () => {
    const first = deferred();
    const second = deferred();
    h.fetchSourceUrl
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const m = useSourceModals();
    const p1 = m.openModal({ item: { id: "1", title: "A" } });
    const p2 = m.openModal({ item: { id: "2", title: "B" } });

    first.resolve({ ok: true, data: "https://dl/A", message: "" });
    await p1;
    expect(m.modalFetching.value).toBe(true);
    expect(m.modalUrl.value).toBe("");

    second.resolve({ ok: true, data: "https://dl/B", message: "" });
    await p2;
    expect(m.modalFetching.value).toBe(false);
  });

  it("目录弹窗：同样丢弃过期结果", async () => {
    const first = deferred();
    const second = deferred();
    h.fetchSourceTree
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const m = useSourceModals();
    const p1 = m.openTreeModal({ item: { id: "1", title: "A" } });
    const p2 = m.openTreeModal({ item: { title: "B", url: "https://x/1" }, type: "url" });

    expect(h.fetchSourceTree).toHaveBeenLastCalledWith({ url: "https://x/1" });

    second.resolve({ ok: true, data: "B 的目录", message: "" });
    await p2;
    first.resolve({ ok: false, data: null, message: "A 失败了" });
    await p1;

    expect(m.treeModalContent.value).toBe("B 的目录");
    expect(m.treeModalError.value).toBe("");
    expect(m.treeModalLoading.value).toBe(false);
  });

  it("单条请求：失败显示接口文案，空目录显示占位，网络异常显示兜底文案", async () => {
    h.fetchSourceUrl.mockResolvedValueOnce({ ok: false, data: null, message: "资源不存在" });
    h.fetchSourceUrl.mockResolvedValueOnce({ ok: false, data: null, message: "" });
    h.fetchSourceTree.mockResolvedValueOnce({ ok: true, data: "", message: "" });

    const m = useSourceModals();
    await m.openModal({ item: { id: "1", title: "A" } });
    expect(m.modalError.value).toBe("资源不存在");

    m.closeModal();
    await m.openModal({ item: { id: "1", title: "A" } });
    expect(m.modalError.value).toBe("获取下载链接失败");

    await m.openTreeModal({ item: { id: "1", title: "A" } });
    expect(m.treeModalContent.value).toBe("（空目录）");
  });
});
