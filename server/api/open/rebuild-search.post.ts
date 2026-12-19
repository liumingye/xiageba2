import {
  getRebuildStatus,
  getSearchRebuildTask,
  rebuildAlreadyRunning,
  REBUILD_TARGET_LABELS,
  startRebuildChain,
} from "#server/lib/rebuild-search";
import { parseOpenRebuildBody } from "#server/utils/open-api";

export default defineEventHandler(async (event) => {
  // 先解析请求体；startRebuildChain 同步完成检查与置锁，避免并发任务同时启动。
  const { targets, all } = parseOpenRebuildBody(await readBody(event));

  if (!startRebuildChain(targets, all)) {
    const busy = targets.find((t) => getSearchRebuildTask(t).isRunning())!;
    throw rebuildAlreadyRunning(REBUILD_TARGET_LABELS[busy], {
      target: busy,
      ...(await getRebuildStatus(busy)),
    });
  }

  return {
    success: true,
    targets,
    mode: all ? "all" : "inc",
    message:
      "全文索引重建任务已在后台异步启动，请轮询 GET /api/open/rebuild-status 获取进度。",
  };
});
