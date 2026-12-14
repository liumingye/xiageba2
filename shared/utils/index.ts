import { getPanTypeByHost } from "#shared/pan-registry";
import type { PanFilter } from "#shared/pan-registry";

export type { PanFilter } from "#shared/pan-registry";

export type PanFilterFriend =
  | "夸克网盘"
  | "百度网盘"
  | "迅雷云盘"
  | "UC网盘"
  | "光鸭云盘"
  | "阿里云盘"
  | "天翼云盘"
  | "移动云盘"
  | "123云盘"
  | "115网盘"
  | "PikPak"
  | "磁力链接"
  | "其他链接";

export type PanFilterFriendShort =
  | "夸克"
  | "百度"
  | "迅雷"
  | "UC"
  | "光鸭"
  | "阿里"
  | "天翼"
  | "移动"
  | "123"
  | "115"
  | "PikPak"
  | "磁力"
  | "其他";

/**
 * 宽松解析 URL 的 host 与协议。
 *
 * 判型必须和 `parseShareUrl`（正则匹配原文）对同一串链接给出一致结论，
 * 而 `new URL()` 有两处会误判：
 *  - 自定义协议被写成 `pan.baidu.com:8080/s/x` 这种形态时，`pan.baidu.com`
 *    被当成协议名、hostname 为空；
 *  - 无协议链接（`pan.baidu.com/s/x`）直接抛错。
 * 所以先按原样解析，拿不到 host 且不是 magnet 时再补 `https://` 重试。
 */
function resolveUrlParts(
  input: string,
): { host: string; protocol: string } | null {
  const text = input.trim();
  if (!text) return null;

  let parsed: URL | null = null;
  try {
    parsed = new URL(text);
  } catch {
    parsed = null;
  }

  if (parsed?.hostname) {
    return { host: parsed.hostname, protocol: parsed.protocol.toLowerCase() };
  }
  if (parsed?.protocol.toLowerCase() === "magnet:") {
    return { host: "", protocol: "magnet:" };
  }

  try {
    const withScheme = new URL(`https://${text.replace(/^\/+/, "")}`);
    if (withScheme.hostname) {
      return { host: withScheme.hostname, protocol: "https:" };
    }
  } catch {
    // 落到下面按「无法识别」处理
  }

  return parsed
    ? { host: "", protocol: parsed.protocol.toLowerCase() }
    : null;
}

export const getStorageType = (url: string): PanFilter => {
  if (!url?.trim()) return "other";

  const parts = resolveUrlParts(url);
  if (!parts) return "other";
  if (parts.protocol === "magnet:") return "magnet";

  // host 的大小写、www. 前缀统一在 registry 里归一，判型与搜索筛选共用同一张 host 表
  return getPanTypeByHost(parts.host) ?? "other";
};

const map: Partial<Record<PanFilter, PanFilterFriend>> = {
  quark: "夸克网盘",
  baidu: "百度网盘",
  xunlei: "迅雷云盘",
  uc: "UC网盘",
  guangya: "光鸭云盘",
  ali: "阿里云盘",
  189: "天翼云盘",
  139: "移动云盘",
  123: "123云盘",
  115: "115网盘",
  pikpak: "PikPak",
  magnet: "磁力链接",
  other: "其他链接",
};

// 短字符
const mapShort: Partial<Record<PanFilter, PanFilterFriendShort>> = {
  quark: "夸克",
  baidu: "百度",
  xunlei: "迅雷",
  uc: "UC",
  guangya: "光鸭",
  ali: "阿里",
  189: "天翼",
  139: "移动",
  123: "123",
  115: "115",
  pikpak: "PikPak",
  magnet: "磁力",
  other: "其他",
};

export const getStorageTypeFriend = (url: string): PanFilterFriend => {
  return map[getStorageType(url)] || "其他链接";
};

export const getStorageTypeFriendShort = (
  url: string,
): PanFilterFriendShort => {
  return mapShort[getStorageType(url)] || "其他";
};

export const getStorageTypeFriendFromFilter = (
  pan: PanFilter,
): PanFilterFriend => {
  return map[pan] || "其他链接";
};

export const getStorageTypeFriendShortFromFilter = (
  pan: PanFilter,
): PanFilterFriendShort => {
  return mapShort[pan] || "其他";
};
