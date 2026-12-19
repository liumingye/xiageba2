/**
 * 网盘 host 注册表 —— 「host → 网盘类型」的唯一事实源。
 *
 * 修复前这张表散落在三处并各自漂移：
 *  - `shared/utils` 的 STORAGE_HOST_MAP（判型）；
 *  - `server/api/source/search.get` 的 PAN_HOST_MAP（搜索 SQL 精确 host 匹配）；
 *  - `app/pages/search.vue` 的 panOptions（搜索页筛选取值）。
 * search.vue 提供 189 / 123 / 115 三个筛选项，而 PAN_HOST_MAP 没有这三个键，
 * 命中 `!(panFilter in PAN_HOST_MAP)` 后直接返回空结果 —— 选择即空列表。
 *
 * 现在判型、SQL 筛选、前端筛选项全部从 PAN_REGISTRY 派生：新增网盘只改这张表，
 * 三方不可能再漂移（`shared/pan-registry.test.ts` 用属性测试钉死）。
 */

/** 网盘判型与搜索筛取的取值（也是 `?pan=` 的合法值） */
export type PanFilter =
  | "all"
  | "quark"
  | "baidu"
  | "xunlei"
  | "uc"
  | "guangya"
  | "ali"
  | "189"
  | "139"
  | "123"
  | "115"
  | "pikpak"
  | "magnet"
  | "other";

export interface PanVendor {
  type: PanFilter;
  /**
   * 搜索页筛选下拉的文案。
   * 缺省表示该网盘可被识别、也可被 `?pan=` 筛选，但不进搜索页下拉框。
   */
  searchLabel?: string;
  /**
   * 判型与搜索 SQL 精确匹配共用的全部 host。
   * 必须是小写，且 www 变体与非 www 变体都要列出：
   * 判型侧会剥掉 www，但 SQL 侧是 `split_part(url, '//', 2)` 的精确比较。
   */
  hosts: readonly string[];
  /** 分享子域：host 等于或以 `.suffix` 结尾时归入该网盘（SQL 侧需显式列入 hosts） */
  hostSuffixes?: readonly string[];
}

/**
 * 顺序即搜索页下拉顺序。
 * ⚠️ 每个新网盘都必须给出 hosts，否则 `?pan=<type>` 会被 search 接口判为非法并返回空。
 */
export const PAN_REGISTRY: readonly PanVendor[] = [
  { type: "quark", searchLabel: "夸克网盘", hosts: ["pan.quark.cn"] },
  { type: "baidu", searchLabel: "百度网盘", hosts: ["pan.baidu.com"] },
  { type: "xunlei", searchLabel: "迅雷云盘", hosts: ["pan.xunlei.com"] },
  {
    type: "guangya",
    searchLabel: "光鸭云盘",
    hosts: ["guangyapan.com", "www.guangyapan.com"],
  },
  {
    type: "139",
    searchLabel: "移动网盘",
    hosts: ["yun.139.com", "caiyun.139.com"],
  },
  { type: "uc", searchLabel: "UC网盘", hosts: ["fast.uc.cn", "drive.uc.cn"] },
  {
    type: "ali",
    searchLabel: "阿里网盘",
    hosts: [
      "alipan.com",
      "www.alipan.com",
      "aliyundrive.com",
      "www.aliyundrive.com",
    ],
  },
  {
    type: "189",
    // searchLabel: "天翼网盘",
    hosts: ["cloud.189.cn", "ecloud.189.cn"],
  },
  {
    type: "123",
    // searchLabel: "123网盘",
    hosts: [
      "123pan.com",
      "www.123pan.com",
      "123pan.cn",
      "www.123pan.cn",
      "share.123pan.cn",
      "123684.com",
      "123865.com",
      "123912.com",
    ],
    hostSuffixes: ["share.123pan.cn"],
  },
  {
    type: "115",
    // searchLabel: "115网盘",
    hosts: ["115.com", "www.115.com", "115cdn.com", "www.115cdn.com"],
  },
  // PikPak 只做判型/API 筛选，搜索页不提供下拉项（与修复前一致）
  { type: "pikpak", hosts: ["toapp.mypikpak.com"] },
];

const WWW_PREFIX = /^www\./i;

/** host 归一化：去空白、转小写、剥掉 www. 前缀。判型与查表必须走这里 */
export function normalizePanHost(host: string): string {
  return host.trim().toLowerCase().replace(WWW_PREFIX, "");
}

const HOST_TYPE = new Map<string, PanFilter>();
for (const vendor of PAN_REGISTRY) {
  for (const host of vendor.hosts) {
    HOST_TYPE.set(normalizePanHost(host), vendor.type);
  }
}

/** host → 网盘类型（已归一化 www 与大小写）；无法识别返回 null */
export function getPanTypeByHost(host: string): PanFilter | null {
  const normalized = normalizePanHost(host);
  if (!normalized) return null;

  const exact = HOST_TYPE.get(normalized);
  if (exact) return exact;

  for (const vendor of PAN_REGISTRY) {
    if (
      vendor.hostSuffixes?.some(
        (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`),
      )
    ) {
      return vendor.type;
    }
  }

  return null;
}

/**
 * 搜索 SQL 用的 host 列表（`PanFilter` → 精确 host）。
 *
 * `all` 为空数组表示不加网盘条件；`magnet` / `other` 没有 host，
 * 因此不在这里 —— 它们作为 `?pan=` 取值时会被接口判为非法（维持原行为）。
 */
const hostsByFilter: Partial<Record<PanFilter, readonly string[]>> = {
  all: [],
};
for (const vendor of PAN_REGISTRY) {
  hostsByFilter[vendor.type] = vendor.hosts;
}
export const PAN_FILTER_HOSTS: Readonly<
  Partial<Record<PanFilter, readonly string[]>>
> = hostsByFilter;

/** 搜索页网盘下拉项：值域与顺序全部来自注册表，`all` 固定第一 */
export const PAN_FILTER_OPTIONS: { value: PanFilter; label: string }[] = [
  { value: "all", label: "所有网盘" },
  ...PAN_REGISTRY.flatMap((vendor) =>
    vendor.searchLabel
      ? [{ value: vendor.type, label: vendor.searchLabel }]
      : [],
  ),
];
