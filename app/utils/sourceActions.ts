import { captchaFetch } from "~/utils/captchaFetch";

export type SourceTarget = { id: string } | { url: string };

export interface SourceResult {
  ok: boolean;
  data: string | null;
  /** 接口返回的错误文案，网络异常时为空串 */
  message: string;
}

/** 两个接口的成功判定不同：目录看 success 字段，直链看 url 非空，所以由调用方各自判定 */
async function readJson(
  res: Response,
  judge: (body: any) => SourceResult,
): Promise<SourceResult> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const result = judge(body);
  return {
    ...result,
    ok: res.ok && result.ok,
    message: body?.message || body?.error || "",
  };
}

function treeQuery(target: SourceTarget): string {
  return "url" in target
    ? `url=${encodeURIComponent(target.url)}`
    : `id=${encodeURIComponent(target.id)}`;
}

/** 获取资源的网盘目录树（/api/source/tree）。永不抛错，失败通过 ok / message 表达 */
export async function fetchSourceTree(
  target: SourceTarget,
): Promise<SourceResult> {
  try {
    const res = await captchaFetch(`/api/source/tree?${treeQuery(target)}`);
    return await readJson(res, (body) => {
      if (!body?.success) return { ok: false, data: null, message: "" };
      return { ok: true, data: typeof body.tree === "string" ? body.tree : "", message: "" };
    });
  } catch {
    return { ok: false, data: null, message: "" };
  }
}

/** 获取资源的下载直链（/api/source/geturl）。永不抛错，失败通过 ok / message 表达 */
export async function fetchSourceUrl(
  target: SourceTarget,
): Promise<SourceResult> {
  try {
    const res = await captchaFetch("/api/source/geturl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(target),
    });
    return await readJson(res, (body) => {
      if (!body?.url) return { ok: false, data: null, message: "" };
      return { ok: true, data: String(body.url), message: "" };
    });
  } catch {
    return { ok: false, data: null, message: "" };
  }
}
