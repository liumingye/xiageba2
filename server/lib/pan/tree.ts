import { TREE_MAX_LINE } from "#server/lib/const";
import type { PanFile } from "#server/lib/pan/types";

/**
 * 网盘目录树的通用渲染。
 *
 * 重构前：tree.get.ts 里 5 个 walkXxx 各自实现了一遍「连接符 + 缩进 + 深度限制 +
 * 行数截断 + 递归」，那段 for 循环被逐字复制了 5 份，只有取名字段的写法不同。
 * 现在渲染骨架只此一份，各网盘只需回答一个问题：**给我某个目录 id 的子项**。
 */

const DEFAULT_MAX_DEPTH = 5;

/** 行数截断的余量：允许略微超出上限，避免刚好卡在边界把整棵子目录丢掉 */
const LINE_LIMIT_SLACK = 5;

/**
 * 目录标志位的宽容判定。
 *
 * 百度的 isdir 在不同接口/不同版本下出现过数字 1 与字符串 "1" 两种形态，
 * 严格 `=== 1` 会把子目录误判成文件导致不展开。容忍 1 | "1" | true。
 *
 * 原为 tree.get.ts 的私有函数；list-dir.get.ts 列根目录时同样需要，
 * 提升为网盘域共享工具。
 */
export function toIsDir(value: unknown): boolean {
  return value === 1 || value === "1" || value === true;
}

/**
 * 目录排在前面，同类型按文件名自然序排序（原地排序，与既有行为一致）
 */
export function sortEntries<T extends { name: string; isDir: boolean }>(
  items: T[],
): T[] {
  return items.sort((a, b) => {
    if (a.isDir && !b.isDir) return -1;
    if (!a.isDir && b.isDir) return 1;
    return a.name.localeCompare(b.name, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

export interface RenderTreeOptions {
  /**
   * 根节点 id。各网盘语义不同：夸克 "0"、百度 "/"、光鸭 ""、139 "root"。
   * 由调用方给出，渲染层不关心。
   */
  rootId: string;
  /** 列出某个目录的直接子项，网盘适配器负责分页、排序与广告过滤 */
  listChildren: (parentId: string) => Promise<PanFile[]>;
  maxLines?: number;
  maxDepth?: number;
}

/**
 * 全局行数预算。
 *
 * 旧实现用 `lines.length` 做判断，但 `break` 只退出当前层：深层目录写满后
 * 返回上层，上层循环会继续 push，最终行数会超过 maxLines + SLACK（实测
 * maxLines=10 时可达 17 行）。改成共享预算后，任何一层耗尽都会让整棵
 * 递归立即停下，总行数严格不超过上限。
 */
interface WalkBudget {
  remaining: number;
}

async function walk(
  listChildren: (parentId: string) => Promise<PanFile[]>,
  parentId: string,
  prefix: string,
  depth: number,
  budget: WalkBudget,
  maxDepth: number,
  /** 本层并行预取到的子项；未预取时回落到 listChildren */
  prefetched?: Promise<PanFile[]>,
): Promise<string[]> {
  if (depth >= maxDepth || budget.remaining <= 0) return [];

  const items = await (prefetched ?? listChildren(parentId));
  if (items.length === 0 || budget.remaining <= 0) return [];

  // 兄弟目录并行：先把本层目录的直接子项全部发起请求，渲染仍严格按 items
  // 顺序进行，因此连接符、缩进、排序与串行 DFS 完全一致，只是 RTT 重叠。
  //
  // 只预取前 budget.remaining 个条目：每个条目至少占 1 行，后面的条目不可能
  // 被渲染到，提前请求纯属浪费网盘配额。
  const prefetchLimit = Math.min(items.length, budget.remaining);
  const childListings: (Promise<PanFile[]> | undefined)[] = new Array(
    items.length,
  );
  // 子项位于 depth + 1；达到 maxDepth 的那一层不会再下探，无需预取
  const mayDescend = depth + 1 < maxDepth;
  for (let i = 0; mayDescend && i < prefetchLimit; i++) {
    const item = items[i];
    if (!item?.isDir) continue;
    const listing = listChildren(item.id);
    // 预算可能在本层提前耗尽，未 await 的 rejection 不能变成 unhandledRejection；
    // 挂一个空 catch 只标记已处理，后续 await 原 promise 仍会正常抛错。
    listing.catch(() => {});
    childListings[i] = listing;
  }

  const lines: string[] = [];
  for (let i = 0; i < items.length && budget.remaining > 0; i++) {
    const item = items[i];
    if (!item) continue;

    const isLast = i === items.length - 1;
    const connector = depth === 0 ? "" : isLast ? "└─ " : "├─ ";
    lines.push(`${prefix}${connector}${item.name}`);
    budget.remaining -= 1;
    if (budget.remaining <= 0) break;

    if (item.isDir) {
      const extension = depth === 0 ? "" : isLast ? "  " : "│  ";
      const childLines = await walk(
        listChildren,
        item.id,
        prefix + extension,
        depth + 1,
        budget,
        maxDepth,
        childListings[i],
      );
      lines.push(...childLines);
    }
  }

  return lines;
}

/**
 * 递归生成缩进式目录树文本
 */
export async function renderTree(options: RenderTreeOptions): Promise<string> {
  const { rootId, listChildren } = options;
  const maxLines = options.maxLines ?? TREE_MAX_LINE;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  const budget: WalkBudget = {
    remaining: maxLines + LINE_LIMIT_SLACK,
  };
  const lines = await walk(
    listChildren,
    rootId,
    "",
    0,
    budget,
    maxDepth,
  );
  return lines.join("\n");
}
