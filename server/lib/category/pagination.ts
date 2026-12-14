/**
 * 分类接口的纯逻辑：入参校验/钳制、缓存键、分页汇总。
 *
 * 放在 server/lib 下并**不 import h3**（遵守 server/lib 的既定约定），
 * 这样 vitest 可以直接对全部边界做属性测试，不用起 Nitro dev server。
 */

/** 分页最大页数（与前端 InfiniteLoad 的 100 页上限一致） */
export const MAX_PAGE = 100;
/** 单页最大条数 */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 20;
/** 首页/分类宫格每个分类展示的最新条数 */
export const LATEST_PER_CATEGORY = 13;

/**
 * 分类 ID 只接受十进制非负整数字符串。
 *
 * 旧实现用 `Number(id)` + `if (!cid && (cid !== 0 || isNaN(cid)))`，
 * 会把 `1.5` / `1e1` / `Infinity` / `0x10` 悄悄喂给 Prisma，
 * 小数被 PG 截断成别的分类（`/api/category/1.5` 返回「短剧」），
 * 超大数直接 500。这里收紧为白名单。
 */
export function parseCategoryId(raw: unknown): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw);
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  // Source.cid 是 SmallInt：超过 32767 会让 PG 抛 "smallint out of range" → 500。
  // 这类 ID 不可能有资源，直接判非法（实测 /api/category/32768 旧版 500）。
  return Number.isSafeInteger(n) && n <= 32767 ? n : null;
}

const clamp = (n: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, n));

/** query 值可能是 string / string[] / number / undefined（h3 的 getQuery） */
const toInt = (v: unknown): number => {
  const one = Array.isArray(v) ? v[0] : v;
  const n = typeof one === "number" ? one : parseInt(String(one ?? ""), 10);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
};

export interface Pagination {
  page: number;
  pageSize: number;
  skip: number;
}

/**
 * 把任意 query 钳制到安全范围。
 * 不变量：1 <= page <= MAX_PAGE，1 <= pageSize <= MAX_PAGE_SIZE，
 * skip = (page-1)*pageSize <= (MAX_PAGE-1)*MAX_PAGE_SIZE = 9900。
 * skip 有上限是硬要求：Source 130 万行，OFFSET 无上限会拖垮深分页。
 */
export function parsePagination(
  rawPage: unknown,
  rawPageSize: unknown,
): Pagination {
  const p = toInt(rawPage);
  const ps = toInt(rawPageSize);
  const page = clamp(Number.isNaN(p) ? 1 : p, 1, MAX_PAGE);
  const pageSize = clamp(
    Number.isNaN(ps) ? DEFAULT_PAGE_SIZE : ps,
    1,
    MAX_PAGE_SIZE,
  );
  return { page, pageSize, skip: (page - 1) * pageSize };
}

/**
 * 由原始 total 生成响应里的 total / totalPages。
 *
 * 旧实现直接 `Math.min(total, MAX_PAGE*pageSize)` + `Math.ceil(total/pageSize)`，
 * 当 reltuples = -1（表从未 ANALYZE）时会返回 `total: -1, totalPages: -0`。
 * 这里先归一化再算；对有限非负输入，结果与旧公式逐点等价（见属性测试）。
 */
export function summarizeTotal(
  rawTotal: number,
  pageSize: number,
): { total: number; totalPages: number } {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? pageSize : DEFAULT_PAGE_SIZE;
  const cap = MAX_PAGE * size;
  const safe = Number.isFinite(rawTotal) ? Math.max(0, Math.trunc(rawTotal)) : 0;
  const total = Math.min(safe, cap);
  const totalPages = Math.min(MAX_PAGE, Math.ceil(total / size));
  return { total, totalPages };
}

/**
 * 缓存键必须是单射。
 *
 * 旧实现 `[id, page, pageSize].map(encodeURIComponent).join("_")`：
 * encodeURIComponent 不编码 `_`，所以 `/1?page=2_3` 与 `/1_2?page=3`
 * 会撞同一个键，返回另一个请求的响应。改用定长分段的结构化键。
 * 用**归一化后**的值做键，顺带消除 `page=abc` / `page=0` / `page=1`
 * 生成三份同内容缓存的碎片问题。
 */
export function categoryCacheKey(
  cid: number | null,
  page: number,
  pageSize: number,
): string {
  return `cat:${cid ?? "x"}:${page}:${pageSize}`;
}
