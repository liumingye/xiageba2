/**
 * renderTree 的属性测试：并行预取只改变 RTT 重叠，不改变输出语义。
 *
 * 用一个「共享预算的串行参考实现」作为 oracle，随机生成目录树 / maxLines /
 * maxDepth，断言两者输出逐字节一致。参考实现不做任何预取，因此这个不变量
 * 同时覆盖了：连接符、缩进、排序、深度限制、全局行数上限。
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { renderTree, sortEntries } from "#server/lib/pan/tree";
import type { PanFile } from "#server/lib/pan/types";

interface Node {
  id: string;
  name: string;
  isDir: boolean;
  children?: Node[];
}

const NAME = fc.constantFrom("A", "B", "专辑", "01.mp3", "x");

const nodeArb = (depth: number): fc.Arbitrary<Node> => {
  const leaf: fc.Arbitrary<Node> = fc.record({
    id: fc.uuid(),
    name: NAME,
    isDir: fc.constant(false),
  });
  if (depth <= 0) return leaf;
  const branch: fc.Arbitrary<Node> = fc.record({
    id: fc.uuid(),
    name: NAME,
    isDir: fc.constant(true),
    children: fc.array(nodeArb(depth - 1), { maxLength: 3 }),
  });
  return fc.oneof(leaf, branch);
};

type Listing = Record<string, PanFile[]>;

function buildListing(roots: Node[]): Listing {
  const toPanFile = (n: Node): PanFile => ({
    id: n.id,
    name: n.name,
    isDir: n.isDir,
  });

  const listing: Listing = { root: sortEntries(roots.map(toPanFile)) };
  const visit = (nodes: Node[]) => {
    for (const node of nodes) {
      if (!node.isDir) continue;
      const children = node.children ?? [];
      listing[node.id] = sortEntries(children.map(toPanFile));
      visit(children);
    }
  };
  visit(roots);
  return listing;
}

/** 参考实现：严格串行 + 共享预算（与修复后的语义一致，但不做预取） */
async function renderSerial(
  listing: Listing,
  maxLines: number,
  maxDepth: number,
): Promise<string> {
  let remaining = maxLines + 5;
  const lines: string[] = [];

  const walk = async (
    parentId: string,
    prefix: string,
    depth: number,
  ): Promise<void> => {
    if (depth >= maxDepth || remaining <= 0) return;
    const items = listing[parentId] ?? [];

    for (let i = 0; i < items.length && remaining > 0; i++) {
      const item = items[i];
      if (!item) continue;

      const isLast = i === items.length - 1;
      const connector = depth === 0 ? "" : isLast ? "└─ " : "├─ ";
      lines.push(`${prefix}${connector}${item.name}`);
      remaining -= 1;
      if (remaining <= 0) return;

      if (item.isDir) {
        const extension = depth === 0 ? "" : isLast ? "  " : "│  ";
        await walk(item.id, prefix + extension, depth + 1);
      }
    }
  };

  await walk("root", "", 0);
  return lines.join("\n");
}

describe("renderTree 的并行/行数不变量", () => {
  it("并行预取与串行渲染输出逐字节一致", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(nodeArb(3), { maxLength: 4 }),
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 1, max: 4 }),
        async (roots, maxLines, maxDepth) => {
          const listing = buildListing(roots);
          const listChildren = async (parentId: string) =>
            listing[parentId] ?? [];

          const [parallel, serial] = await Promise.all([
            renderTree({ rootId: "root", listChildren, maxLines, maxDepth }),
            renderSerial(listing, maxLines, maxDepth),
          ]);

          expect(parallel).toBe(serial);
          expect(parallel.split("\n").filter(Boolean).length).toBeLessThanOrEqual(
            maxLines + 5,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
