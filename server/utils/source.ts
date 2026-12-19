import { prisma } from "#server/lib/prisma";
import { clearAccountCache } from "#server/lib/account-cache";
import { buildTokens } from "#server/utils/jieba";
import { TREE_MAX_LINE } from "#server/lib/const";

interface TokenInfo {
  refreshToken: string;
  accessToken: string;
  expiresAt: number;
}

/**
 * 按账号 ID 更新网盘 Token，并刷新账号缓存。
 * 百度/迅雷等各网盘共用的更新逻辑，避免重复实现。
 */
export const updateRefreshTokenByAccountId = async (
  accountId: number,
  tokenInfo: TokenInfo,
) => {
  const { refreshToken, accessToken, expiresAt } = tokenInfo;
  await prisma.panAccount.update({
    where: { id: accountId },
    data: {
      refreshToken,
      accessToken,
      expiresAt: new Date(expiresAt),
    },
  });
  clearAccountCache();
};

/** 禁用资源（分享失效/违规时下架，status = 0） */
export const disableSource = async (sourceId: string) => {
  await prisma.source.update({
    where: { id: sourceId },
    data: {
      status: 0,
    },
  });
};

// IP字符串转数字
function ipToNum(ip: string) {
  return ip.split(".").reduce((sum, part) => (sum << 8) + Number(part), 0);
}

// 数字转回IP字符串
function numToIp(num: number) {
  return [
    (num >>> 24) & 0xff,
    (num >>> 16) & 0xff,
    (num >>> 8) & 0xff,
    num & 0xff,
  ].join(".");
}

/**
 * 任意CIDR网段随机IP
 * @param {string} cidr "1.14.51.0/24"
 * @returns {string} 随机ip
 */
export function getRandomIp(cidr: string) {
  const [ipStr, maskStr] = cidr.split("/");
  if (!ipStr || !maskStr) throw new Error("CIDR格式错误");

  const mask = Number(maskStr);
  if (!Number.isInteger(mask) || mask < 0 || mask > 32) {
    throw new Error("CIDR格式错误");
  }

  const ipNum = ipToNum(ipStr);
  const hostBits = 32 - mask;
  // ⚠️ 不能用 (1 << hostBits)：JS 位移按 32 取模，mask=0 时 1<<32 === 1，
  //    hostMax 变成 0，随机主机位恒为 0 → 永远返回网段基准地址（如 0.0.0.0）。
  const hostMax = 2 ** hostBits - 1;
  // 随机主机位
  const randomHost = Math.floor(Math.random() * (hostMax + 1));
  const randomIpNum = (ipNum | randomHost) >>> 0;
  return numToIp(randomIpNum);
}

export const getRandomUA = () => {
  const userAgents = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.6904.90 Safari/537.36 Edg/134.0.3111.110",
    "Mozilla/5.0 (Windows NT 10.0; WOW64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.6935.89 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.7086.90 Safari/537.36 Edg/132.0.3179.102",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.6965.96 Safari/537.36 Edg/133.0.2961.108",
    "Mozilla/5.0 (Windows NT 10.0; WOW64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.7075.101 Safari/537.36 Edg/133.0.3254.108",
    "Mozilla/5.0 (Windows NT 10.0; WOW64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.7158.98 Safari/537.36 Edg/133.0.3239.107",
    "Mozilla/5.0 (Windows NT 6.3; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.7191.90 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.13.20 Safari/537.36 OPR/102.0.8.98",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.7118.90 Safari/537.36 Edg/134.0.3310.111",
    "Mozilla/5.0 (iPhone; CPU OS 17_1) AppleWebKit/605.1.15 Version/17.1 Safari/605.1.15",
    "Mozilla/5.0 (Linux; Android 14) Chrome/120.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Linux; Android 13; Redmi K60) Chrome/119 Mobile Safari/537.36",
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36 EdgA/136.0.0.0 Edg/143.0.0.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) TapPC/2026.5.19-rel.5 Chrome/108.0.5359.215 Safari/537.36 Edg/147.0.0.0",
  ];
  return userAgents[Math.floor(Math.random() * userAgents.length)] || "";
};

// 清空文件结构树的├、└、─ 符号
export const clearTreeSymbols = (str: string) => {
  return str.replace(/\├|└|─/g, "");
};

// 字符串超过maxLine，超过显示省略号
export const truncateString = (str: string, maxLine = 150, ellipsis = "") => {
  if (!str) return "";

  // 按换行符切分成数组
  const lines = str.split(/\r?\n/);

  // 必须「超过」才截断：恰好 maxLine 行时内容完整，追加省略号会造成
  // 「明明没截断却显示已截断」的误导（且改变 buildSourceSearchTokens 的入库文本）。
  if (lines.length > maxLine) {
    const truncatedLines = lines.slice(0, Math.max(0, maxLine));

    // 如果截取后还有内容，在最后一行末尾拼接省略号
    if (truncatedLines.length > 0) {
      truncatedLines[truncatedLines.length - 1] += ellipsis;
    } else {
      return "";
    }

    return truncatedLines.join("\n");
  }

  return str;
};

/**
 * Source 全文索引分词：唯一权威实现。
 *
 * 语义与全量重建（lib/rebuild-search.ts 的 source 配置）对齐：
 * 标题 + 描述 + 清掉树形符号并按 TREE_MAX_LINE 截断后的目录。
 *
 * 重构前有三处各写各的：source/index.ts 与 source/[id].ts 带截断，
 * source/import.post.ts 漏了截断（超长 menu 会把整棵树塞进 tsvector），
 * 且 source/[id].ts 的 truncateString 靠 Nitro 自动导入隐式生效。
 * 现在新建 / 更新 / 批量导入 / 全量重建统一走这里。
 */
export const buildSourceSearchTokens = (source: {
  title?: string | null;
  description?: string | null;
  menu?: string | null;
}): string =>
  buildTokens(
    source.title || "",
    source.description || "",
    truncateString(clearTreeSymbols(source.menu || ""), TREE_MAX_LINE),
  );

/**
 * 移除字符串中的严格URL
 * @param str 输入字符串
 * @returns 移除URL后的字符串
 */
export function removeUrlsStrict(str: string) {
  if (!str) return "";
  const strictUrlRegex =
    /(https?:\/\/|www\.|pan\.|drive\.)[a-zA-Z0-9#/\?&=.:_-]+/gi;
  return str.replace(strictUrlRegex, "");
}

/**
 * 限制字符串长度，超过显示省略号
 * @param str 输入字符串
 * @param maxLength 最大长度
 * @returns 限制后的字符串
 */
export function limitUnicodeString(str: string, maxLength = 200) {
  if (!str) return "";
  const charArray = Array.from(str); // 将字符串按真实 Unicode 字符转为数组
  return charArray.length > maxLength
    ? charArray.slice(0, maxLength).join("") + "..."
    : str;
}
