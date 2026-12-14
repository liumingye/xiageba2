/**
 * 纯函数基准：这些函数被搜索/资源详情/后台录入等热路径高频调用。
 *
 * 运行：pnpm bench
 * 输出：vitest 的 bench reporter 会给出 hz（ops/sec）、mean、p99 等指标。
 * 说明：只测量 CPU 侧纯计算，不含数据库、Redis、网盘 RTT。
 */
import { bench, describe } from "vitest";
import { getStorageType } from "#shared/utils";
import { parseShareUrl } from "#server/lib/pan/share-url";
import { purifyUrl } from "~/utils/purifyUrl";
import { analyzeQuery, cutForSearch } from "#server/utils/jieba";

const QUARK_URL = "https://pan.quark.cn/s/0123456789abcdef";
const BAIDU_INIT =
  "https://pan.baidu.com/share/init?surl=AbCdEf-123&pwd=x7k9";
const MIXED_SHARE =
  "看这个: https://pan.quark.cn/s/0123456789abcdef 提取码: a1b2";
const LONG_PASTE =
  "周杰伦 晴天 无损音质 下载 https://pan.baidu.com/s/1AbCdEf_123?pwd=x7k9 提取码：x7k9 复制这段内容后打开百度网盘手机App";
const CN_QUERY = "我想听周杰伦的晴天 无损 在线";
const CN_TITLE = "周杰伦 - 晴天（Live版）[FLAC无损]";

describe("getStorageType", () => {
  bench("命中 host 映射（夸克）", () => {
    getStorageType(QUARK_URL);
  });

  bench("非网盘链接（走 URL 解析后回落 other）", () => {
    getStorageType("https://example.com/some/path?q=1");
  });
});

describe("parseShareUrl", () => {
  bench("单独夸克链接", () => {
    parseShareUrl(QUARK_URL);
  });

  bench("混合文本 + 提取码", () => {
    parseShareUrl(MIXED_SHARE);
  });

  bench("百度 share/init（surl 需补前导 1）", () => {
    parseShareUrl(BAIDU_INIT);
  });
});

describe("purifyUrl", () => {
  bench("长文本中提取百度链接并收敛 pwd", () => {
    purifyUrl(LONG_PASTE);
  });

  bench("普通夸克链接", () => {
    purifyUrl(QUARK_URL);
  });
});

describe("analyzeQuery", () => {
  bench("中文口语查询（含冗余词）", () => {
    analyzeQuery(CN_QUERY);
  });

  bench("exact 模式", () => {
    analyzeQuery(CN_QUERY, true);
  });
});

describe("cutForSearch", () => {
  bench("中文标题分词", () => {
    cutForSearch(CN_TITLE);
  });
});
