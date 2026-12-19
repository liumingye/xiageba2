import { getRebuildStatus } from "#server/lib/rebuild-search";
import { parseOpenRebuildTarget } from "#server/utils/open-api";

/**
 * GET /api/open/rebuild-status?target=music|source
 * 省略 target 时返回两个目标的进度。
 */
export default defineEventHandler(async (event) => {
  const target = parseOpenRebuildTarget(getQuery(event));
  if (target) return getRebuildStatus(target);

  const [music, source] = await Promise.all([
    getRebuildStatus("music"),
    getRebuildStatus("source"),
  ]);
  return { music, source };
});
