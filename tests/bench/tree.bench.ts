/**
 * 目录树渲染基准。
 *
 * 关键边界：真实网盘目录树的耗时几乎全部在 listChildren 的外部 RTT 上，
 * 这里用可控的 setTimeout 模拟单次目录请求延迟，用来验证「兄弟目录并行」
 * 是否真的缩短了关键路径；它不是端到端网盘性能，也不包含 HTTP/DB。
 *
 * 运行：pnpm bench tree
 */
import { bench, describe } from "vitest";
import { renderTree } from "#server/lib/pan/tree";
import type { PanFile } from "#server/lib/pan/types";

/** 模拟单次目录列表请求的 RTT */
const LIST_LATENCY_MS = 2;

const file = (id: string, name: string): PanFile => ({
  id,
  name,
  isDir: false,
});
const dir = (id: string, name: string): PanFile => ({
  id,
  name,
  isDir: true,
});

/** 根目录 6 个兄弟目录，每个目录 5 个文件：兄弟层可完全并行 */
const TREE: Record<string, PanFile[]> = {
  root: Array.from({ length: 6 }, (_, i) => dir(`d${i}`, `专辑${i}`)),
};
for (let i = 0; i < 6; i++) {
  TREE[`d${i}`] = Array.from({ length: 5 }, (_, j) =>
    file(`f${i}-${j}`, `0${j}.mp3`),
  );
}

async function listChildren(parentId: string): Promise<PanFile[]> {
  await new Promise((resolve) => setTimeout(resolve, LIST_LATENCY_MS));
  return TREE[parentId] ?? [];
}

describe("renderTree（模拟 2ms/次目录 RTT）", () => {
  bench("6 个兄弟目录 × 5 文件", async () => {
    const output = await renderTree({ rootId: "root", listChildren });
    if (!output) throw new Error("empty tree");
  });
});
