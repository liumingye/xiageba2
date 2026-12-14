/**
 * 「禁止搜索引擎收录」的页面范围定义。
 *
 * 前后端共用：
 * - robots.txt 用 robotsPaths 生成 Disallow 规则；
 * - 页面 head 用 match 判定当前路径是否要输出 noindex；
 * - 后台「安全配置」用 label / description 渲染勾选项。
 *
 * 配置存 Config 表 site_noindex_scopes（逗号分隔的 key），
 * site_noindex = "1" 表示全站禁止，优先级高于任何范围。
 */
export interface NoindexScope {
  key: string;
  label: string;
  description: string;
  /** robots.txt 里要 Disallow 的路径；空数组表示无法用 robots 表达，只靠页面 meta */
  robotsPaths: string[];
  /** 页面路径是否属于该范围 */
  match: (path: string) => boolean;
}

const under =
  (prefix: string) =>
  (path: string): boolean =>
    path === prefix || path.startsWith(`${prefix}/`);

export const NOINDEX_SCOPES: NoindexScope[] = [
  {
    key: "home",
    label: "首页",
    description: "站点首页 /",
    robotsPaths: ["/"],
    match: (path) => path === "/",
  },
  {
    key: "music",
    label: "音乐页",
    description: "/music/*",
    robotsPaths: ["/music"],
    match: under("/music"),
  },
  {
    key: "source",
    label: "资源详情页",
    description: "/source/*",
    robotsPaths: ["/source"],
    match: under("/source"),
  },
  {
    key: "categorie",
    label: "分类页",
    description: "/categorie/*",
    robotsPaths: ["/categorie"],
    match: under("/categorie"),
  },
  {
    key: "page",
    label: "自定义页",
    description: "/page/*（含自定义单页、APP 下载页等）",
    robotsPaths: ["/page"],
    match: under("/page"),
  },
  {
    key: "search",
    label: "搜索结果页",
    description: "/search",
    robotsPaths: ["/search"],
    match: under("/search"),
  },
  {
    key: "other",
    label: "其他页面",
    description: "/book、/announcement 等未单独列出的页面",
    robotsPaths: ["/book", "/announcement"],
    match: () => false, // 兜底范围，见 resolveNoindexScope
  },
];

export const NOINDEX_SCOPE_KEYS = NOINDEX_SCOPES.map((s) => s.key);

/** 兜底范围 key：不属于任何具体范围的页面归到这里 */
export const FALLBACK_SCOPE = "other";

/** 归一化路径：去掉 query、hash 与尾斜杠，根路径保留 "/" */
export const normalizePath = (path: string): string => {
  const withoutHash = (path || "/").split("#")[0] ?? "";
  const clean = withoutHash.split("?")[0] ?? "";
  // 相对路径（如 "music/abc"）补前导斜杠，否则前缀匹配会直接落到兜底 other，
  // 后台勾选「音乐页禁止收录」对这类路径不生效。
  const absolute = clean.startsWith("/") ? clean : `/${clean}`;
  return absolute.replace(/\/+$/, "") || "/";
};

/** 路径所属的页面范围；未命中具体范围时返回兜底范围 */
export const resolveNoindexScope = (path: string): string => {
  const normalized = normalizePath(path);
  const hit = NOINDEX_SCOPES.find((s) => s.match(normalized));
  return hit?.key ?? FALLBACK_SCOPE;
};

/** 只保留合法 key，去重且按 NOINDEX_SCOPES 顺序排列 */
export const parseNoindexScopes = (
  raw: string | null | undefined,
): string[] => {
  if (!raw) return [];
  const set = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => NOINDEX_SCOPE_KEYS.includes(s)),
  );
  return NOINDEX_SCOPE_KEYS.filter((k) => set.has(k));
};

/** 当前路径是否应禁止收录（all 为全站开关） */
export const isPathNoindexed = (
  path: string,
  scopes: string[],
  all = false,
): boolean => {
  if (all) return true;
  return scopes.includes(resolveNoindexScope(path));
};

/** robots.txt 的 Disallow 行（去重，首页禁止等价全站禁止） */
export const buildRobotsDisallow = (
  scopes: string[],
  all = false,
): string[] => {
  if (all) return ["/"];
  const paths = new Set<string>();
  for (const scope of NOINDEX_SCOPES) {
    if (scopes.includes(scope.key))
      scope.robotsPaths.forEach((p) => paths.add(p));
  }
  // 首页被禁止时单独列其它路径毫无意义
  if (paths.has("/")) return ["/"];
  return [...paths];
};
