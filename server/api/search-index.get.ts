import { getConfigValues } from "#server/lib/config-cache";
import { parseNoindexScopes } from "#shared/noindex";

/**
 * 前台读取「禁止搜索引擎收录」配置（后台「系统配置 → 安全配置」）
 *
 * 刻意不做 Nitro 缓存：配置变更后要尽快反映到页面 head，
 * config-cache 的内存缓存已在保存时同步更新，读库成本可忽略。
 */
export default defineEventHandler(async () => {
  const values = await getConfigValues(["site_noindex", "site_noindex_scopes"]);

  return {
    all: values.site_noindex === "1",
    scopes: parseNoindexScopes(values.site_noindex_scopes),
  };
});
