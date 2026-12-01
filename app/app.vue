<script setup lang="ts">
import { zh_cn } from "@nuxt/ui/locale";
import { isPathNoindexed } from "#shared/noindex";

const keepalive = {
  include: ["IndexPage", "SearchPage"], // 指定需要缓存的页面 name
  max: 5, // 最多缓存 5 个页面
};

const map: Record<string, string> = {
  "so.liumingye.cn": "83440483142f4bb98429a5f41134ee70",
};

if (import.meta.client && map[location.host]) {
  useScriptCloudflareWebAnalytics({
    token: map[location.host],
    scriptOptions: {
      trigger: "onNuxtReady",
      // 防广告拦截
      // proxy: true,
    },
  });
}

const { siteDescription, siteShortTitle } = await useSiteSeo();

// 后台「安全配置 → 禁止搜索引擎收录」：全站开关 + 按页面范围的勾选
const route = useRoute();
const { data: noindexConfig } = await useFetch<{
  all: boolean;
  scopes: string[];
}>("/api/search-index", {
  key: "search-index",
  default: () => ({ all: false, scopes: [] as string[] }),
});

// 路由变化时重新求值，保证导航到被禁止的页面也带 noindex
const noindex = computed(() =>
  isPathNoindexed(
    route.path,
    noindexConfig.value.scopes,
    noindexConfig.value.all,
  ),
);

useSeoMeta({
  titleTemplate: () => `%s - ${siteShortTitle}`,
  description: siteDescription,
  ogDescription: siteDescription,
  twitterDescription: siteDescription,
  // 覆盖 nuxt.config 的静态 index,follow：命中禁止范围时不再被索引
  robots: () => (noindex.value ? "noindex,nofollow,noarchive" : "index,follow"),
});
</script>

<template>
  <UApp
    :locale="zh_cn"
    :tooltip="{
      delayDuration: 500,
    }"
  >
    <BrowserCompatCheck />
    <CaptchaModal />
    <NuxtAnnouncer />
    <NuxtRouteAnnouncer />
    <NuxtLoadingIndicator :height="1" />
    <NuxtLayout>
      <NuxtPage :keepalive="keepalive" />
    </NuxtLayout>
  </UApp>
</template>
