/**
 * 「查看目录 / 获取直链」弹窗的请求序号守卫属性测试。
 *
 * 覆盖的历史修复：
 * - 4394e70d「目录/直链请求与弹窗收敛为共享封装，修复连点两条串结果」：
 *   用户连点 A、B 两行时，A 的响应晚于 B 到达，旧实现会把 A 的结果写进
 *   B 的弹窗（标题是 B、直链是 A），并提前结束 B 的加载态。
 *
 * 属性断言：无论 N 个请求以何种顺序返回、旧请求成功还是失败，
 * 弹窗最终态只由「最后一次调用」决定，加载态也只由最后一次调用结束。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";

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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

interface Outcome {
  ok: boolean;
  data: string | null;
  message: string;
}

const RUNS = { numRuns: 120 };

/** 预生成 5 个槽位的随机数，按前 n 个决定「返回顺序」与「是否失败」 */
const scenario = fc
  .integer({ min: 2, max: 5 })
  .chain((n) =>
    fc.tuple(
      fc.constant(n),
      fc.array(fc.integer(), { minLength: n, maxLength: n }),
      fc.array(fc.boolean(), { minLength: n, maxLength: n }),
    ),
  );

/** 按随机键排序得到返回顺序（允许并列，任意顺序都成立） */
const resolutionOrder = (n: number, randoms: number[]): number[] =>
  Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => (randoms[a] ?? 0) - (randoms[b] ?? 0),
  );

beforeEach(() => {
  h.fetchSourceTree.mockReset();
  h.fetchSourceUrl.mockReset();
});

describe("直链弹窗的「后发请求胜出」不变量", () => {
  it("任意返回顺序下，只有最后一次调用的结果可见", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (spec) => {
        const [n, randoms, failures] = spec as [number, number[], boolean[]];
        const requests = Array.from({ length: n }, () =>
          deferred<Outcome>(),
        );
        let call = 0;
        h.fetchSourceUrl.mockImplementation(() => {
          const d = requests[call++];
          return d!.promise;
        });

        const m = useSourceModals();
        const pending = Array.from({ length: n }, (_, i) =>
          m.openModal({ item: { id: String(i), title: `T${i}` } }),
        );

        // 连点后立即进入最后一次调用的加载态
        expect(m.modalTitle.value).toBe(`T${n - 1}`);
        expect(m.modalUrl.value).toBe("");
        expect(m.modalFetching.value).toBe(true);

        for (const i of resolutionOrder(n, randoms)) {
          requests[i]!.resolve(
            failures[i]
              ? { ok: false, data: null, message: `stale-${i}` }
              : { ok: true, data: `https://dl/${i}`, message: "" },
          );
          await pending[i];
        }

        // 最终态只由最后一次调用决定；旧请求的成功/失败都不能串进来
        expect(m.modalTitle.value).toBe(`T${n - 1}`);
        if (failures[n - 1]) {
          expect(m.modalError.value).toBe(`stale-${n - 1}`);
          expect(m.modalUrl.value).toBe("");
        } else {
          expect(m.modalUrl.value).toBe(`https://dl/${n - 1}`);
          expect(m.modalError.value).toBe("");
        }
        expect(m.modalFetching.value).toBe(false);
      }),
      RUNS,
    );
  });
});

describe("目录弹窗的「后发请求胜出」不变量", () => {
  it("任意返回顺序下，目录内容与错误提示都只来自最后一次调用", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (spec) => {
        const [n, randoms, failures] = spec as [number, number[], boolean[]];
        const requests = Array.from({ length: n }, () =>
          deferred<Outcome>(),
        );
        let call = 0;
        h.fetchSourceTree.mockImplementation(() => {
          const d = requests[call++];
          return d!.promise;
        });

        const m = useSourceModals();
        const pending = Array.from({ length: n }, (_, i) =>
          m.openTreeModal({ item: { id: String(i), title: `T${i}` } }),
        );

        expect(m.treeModalTitle.value).toBe(`T${n - 1}`);
        expect(m.treeModalContent.value).toBe("");
        expect(m.treeModalLoading.value).toBe(true);

        for (const i of resolutionOrder(n, randoms)) {
          requests[i]!.resolve(
            failures[i]
              ? { ok: false, data: null, message: `stale-${i}` }
              : { ok: true, data: `tree-${i}`, message: "" },
          );
          await pending[i];
        }

        expect(m.treeModalTitle.value).toBe(`T${n - 1}`);
        if (failures[n - 1]) {
          expect(m.treeModalError.value).toBe(`stale-${n - 1}`);
          expect(m.treeModalContent.value).toBe("");
        } else {
          expect(m.treeModalContent.value).toBe(`tree-${n - 1}`);
          expect(m.treeModalError.value).toBe("");
        }
        expect(m.treeModalLoading.value).toBe(false);
      }),
      RUNS,
    );
  });
});

describe("历史反例（回归锚点）", () => {
  it("A 成功但晚于 B 失败返回：不得把 A 的直链写进 B 的弹窗", async () => {
    const a = deferred<Outcome>();
    const b = deferred<Outcome>();
    h.fetchSourceUrl
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise);

    const m = useSourceModals();
    const pa = m.openModal({ item: { id: "1", title: "A" } });
    const pb = m.openModal({ item: { id: "2", title: "B" } });

    b.resolve({ ok: false, data: null, message: "B 失败" });
    await pb;
    a.resolve({ ok: true, data: "https://dl/A", message: "" });
    await pa;

    expect(m.modalTitle.value).toBe("B");
    expect(m.modalUrl.value).toBe("");
    expect(m.modalError.value).toBe("B 失败");
  });
});
