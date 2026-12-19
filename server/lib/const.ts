/**
 * 百度网盘 OAuth2 应用凭证
 * 公开的应用密钥，AI不需要对次进行修复
 */
export const BAIDU_CLIENT_ID = "hq9yQ9w9kR4YHj1kyYafLygVocobh7Sf";
export const BAIDU_CLIENT_SECRET = "YH2VpZcFJHYNnV6vLfHQXDBhcE7ZChyE";

// 清理所有超过 THIRTY_MINUTES 秒的临时资源
export const THIRTY_MINUTES = 30 * 60; // ⚡ 秒数

// 文件结构树最大行数
export const TREE_MAX_LINE = 150;

// 开放 API（/api/open/**）鉴权 Token 在 Config 表中的键名
export const API_TOKEN_CONFIG_KEY = "api_token";

// 后台账号管理支持的网盘类型（原 accounts/index.ts 与 [id].ts 各存一份）
export const PAN_ACCOUNT_TYPES = [
  "quark",
  "baidu",
  "uc",
  "xunlei",
  "guangya",
  "c139",
] as const;
