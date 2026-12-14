import { spawnSync } from "node:child_process";

/**
 * typecheck 门禁：运行 vue-tsc，并把 prisma/generated 生成物的诊断排除在外。
 *
 * 为什么不用 tsconfig 的 exclude：
 * `.nuxt/tsconfig.app.json` 里的 exclude 只对 include 的 glob 生效；生成物是被
 * import 链拖进程序的（.nuxt/server-routes.d.ts → server/api/** → server/lib/prisma.ts
 * → "@@/prisma/generated/sql"），exclude 拦不住。
 *
 * 为什么可以排除：
 * prisma/generated 是 `prisma generate` 的产物（已在 .gitignore 中），本仓库不维护；
 * 它同时与项目的 noUncheckedIndexedAccess / 严格函数型变不兼容，错误无法在本仓库修。
 * 因此只豁免该目录下的诊断，其余源码诊断照常让门禁失败。
 */
const GENERATED_PATH = /^prisma[\\/]generated[\\/]/;
// 一条诊断的首行形如 `app/foo.vue(1,2): error TS1234: ...`，后续缩进行是类型展开说明
const DIAGNOSTIC_START = /^\S+\(\d+,\d+\): (?:error|warning) TS\d+:/;

const result = spawnSync(
  process.platform === "win32" ? "vue-tsc.cmd" : "vue-tsc",
  ["--noEmit", "-p", ".nuxt/tsconfig.app.json", "--pretty", "false"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
);

if (result.error) {
  console.error(`[typecheck] 无法运行 vue-tsc：${result.error.message}`);
  process.exit(1);
}

// 按「首行 + 缩进续行」把输出切成一条条诊断
const diagnostics = [];
let current = null;
for (const line of (result.stdout ?? "").split(/\r?\n/)) {
  if (DIAGNOSTIC_START.test(line)) {
    current = [line];
    diagnostics.push(current);
  } else if (current && /^\s+\S/.test(line)) {
    current.push(line);
  } else {
    current = null;
  }
}

const sourceDiagnostics = diagnostics.filter(
  (lines) => !GENERATED_PATH.test(lines[0]),
);
const ignored = diagnostics.length - sourceDiagnostics.length;

if (ignored > 0) {
  console.log(`[typecheck] 已忽略 ${ignored} 条 prisma/generated 生成物诊断`);
}
for (const lines of sourceDiagnostics) {
  console.error(lines.join("\n"));
}

if (sourceDiagnostics.length > 0) process.exit(1);
// 没有任何可解析的诊断、但 vue-tsc 自身失败（配置错误、内部异常等）时同样要拦住
if (diagnostics.length === 0 && result.status !== 0) process.exit(1);
