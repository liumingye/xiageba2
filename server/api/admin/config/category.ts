import { createConfigKVHandler } from "#server/utils/admin";
import { clearCacheNitroHandlers } from "#server/utils/cache";

/**
 * 首页「最新资源」卡片的显示开关。
 *
 * 「最新资源」不是数据库里的分类，而是 /api/category 在 withLatest=true 时
 * 动态插入的 id=0 卡片，因此开关放在 Config KV 里，而不是 Category 表字段。
 * 默认显示：键不存在或值不是 "false" 都按显示处理，保持历史行为。
 */
const CATEGORY_CONFIG_KEYS = ["category_show_latest"];

export default createConfigKVHandler(CATEGORY_CONFIG_KEYS, {
  normalizeValue: (v) => (v === false || v === "false" ? "false" : "true"),
  // 首页分类数据带 30s Nitro 缓存，保存后立即失效，否则开关最长 30s 后才生效
  afterSave: () => clearCacheNitroHandlers("api-category-index-v1"),
});
