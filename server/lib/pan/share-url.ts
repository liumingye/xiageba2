import { isGuangyaURL, parseGuangyaShareURL } from "@netdisk-sdk/guangya-sdk";
import { isC139URL, parseC139ShareURL } from "@netdisk-sdk/c139-sdk";
import type { ParsedShare, PanType } from "#server/lib/pan/types";

/**
 * 分享链接识别与规范化。
 *
 * 原实现是 8 段平铺 if + 两处 if-else listFn 选择，规则改动要同时动多个分支。
 * 这里把「正则 → 类型」抽成规则表，解析器退化为一次查表；新增网盘只需追加一条规则。
 */

/** 允许转存的分享域名白名单（O(1) 判断） */
export const ALLOWED_HOSTS = new Set([
  "pan.quark.cn",
  "pan.baidu.com",
  "drive.uc.cn",
  "fast.uc.cn",
  "pan.xunlei.com",
  "www.guangyapan.com",
  "guangyapan.com",
  "yun.139.com",
  "caiyun.139.com",
]);

/** 提取码提取：严格限制字符集，防正则穿透 */
const PASSCODE_RE =
  /(?:密|提取|访问|訪問|key=|pwd=|password=|code=|passcode=|:|：|[码碼])\s*([a-zA-Z0-9]{4})/i;

function extractPasscode(url: string): string {
  const m = url.match(PASSCODE_RE);
  return m && m[1] ? m[1] : "";
}

interface ShareRule {
  type: PanType;
  pattern: RegExp;
  /** 默认取第一个捕获组作为 fid，个别规则需要改写（如百度 surl 要补前缀 1） */
  toFid?: (captured: string) => string;
}

const SHARE_RULES: ShareRule[] = [
  { type: "quark", pattern: /pan\.quark\.cn\/s\/([a-zA-Z0-9-_]+)/i },
  { type: "uc", pattern: /(?:drive|fast)\.uc\.cn\/s\/([a-zA-Z0-9-_]+)/i },
  { type: "baidu", pattern: /pan\.baidu\.com\/s\/([a-zA-Z0-9-_]+)/i },
  {
    type: "baidu",
    pattern: /pan\.baidu\.com\/share\/init\?surl=([a-zA-Z0-9-_]+)/i,
    // init 形式拿到的是 surl，真实 fid 需要补一个前导 1
    toFid: (surl) => `1${surl}`,
  },
  { type: "xunlei", pattern: /pan\.xunlei\.com\/s\/([a-zA-Z0-9-_]+)/i },
];

/** 需要借助各 SDK 自带解析器的网盘（URL 形态多，正则维护不划算） */
const SDK_PARSERS: {
  type: PanType;
  /** 用于在混合文本里定位该网盘链接的位置（判型依据是位置，不是规则表顺序） */
  hostPattern: RegExp;
  detect: (url: string) => boolean;
  parse: (url: string) => { fid: string; passcode: string } | null;
}[] = [
  {
    type: "guangya",
    hostPattern: /guangyapan\.com/i,
    detect: isGuangyaURL,
    parse: (url) => {
      const parsed = parseGuangyaShareURL(url);
      return parsed.shareId
        ? { fid: parsed.shareId, passcode: parsed.passcode }
        : null;
    },
  },
  {
    type: "c139",
    hostPattern: /(?:cai)?yun\.139\.com/i,
    detect: isC139URL,
    parse: (url) => {
      const parsed = parseC139ShareURL(url);
      return parsed.linkId
        ? { fid: parsed.linkId, passcode: parsed.passcode }
        : null;
    },
  },
];

interface Candidate {
  /** 链接在文本中的起始位置，越小越优先 */
  index: number;
  /** 同位置时的稳定次序（规则表在前，SDK 解析器在后） */
  order: number;
  type: PanType;
  fid: string;
  passcode?: string;
}

/**
 * 解析分享链接，识别网盘类型并提取 fid 和提取码。
 *
 * **判型依据是「链接位置」，不是规则表顺序**：把所有规则与 SDK 解析器的
 * 命中收集成候选，再按 match.index 取最靠前的那个。
 * 改回「先命中先返回」会让「迅雷链接 + 夸克链接」的混合文本判错类型并取错 fid。
 */
export function parseShareUrl(url: string): ParsedShare {
  const candidates: Candidate[] = [];

  SHARE_RULES.forEach((rule, order) => {
    const match = url.match(rule.pattern);
    if (match?.[1]) {
      candidates.push({
        index: match.index ?? 0,
        order,
        type: rule.type,
        fid: rule.toFid ? rule.toFid(match[1]) : match[1],
      });
    }
  });

  SDK_PARSERS.forEach((parser, i) => {
    const index = url.search(parser.hostPattern);
    if (index < 0 || !parser.detect(url)) return;
    const parsed = parser.parse(url);
    if (parsed) {
      candidates.push({
        index,
        order: SHARE_RULES.length + i,
        type: parser.type,
        fid: parsed.fid,
        passcode: parsed.passcode,
      });
    }
  });

  if (candidates.length === 0) {
    return { type: "unknown", fid: "", passcode: "", url };
  }

  const best = candidates.reduce((a, b) =>
    b.index < a.index || (b.index === a.index && b.order < a.order) ? b : a,
  );

  return {
    type: best.type,
    fid: best.fid,
    passcode: best.passcode ?? extractPasscode(url),
    url,
  };
}

/**
 * 规范化用户粘贴的分享链接：全角符号转半角、去掉所有空白
 */
export function normalizeShareUrl(rawURL: string): string {
  return rawURL
    .trim()
    .replace(/？/g, "?")
    .replace(/＆/g, "&")
    .split(/\s+/)
    .join("");
}
