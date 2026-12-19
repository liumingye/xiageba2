<script setup lang="ts">
import { BookOpen, AlertTriangle, RotateCcw, Filter } from "@lucide/vue";
import { useDebounceFn } from "@vueuse/core";
import type { SampleReadBook } from "@/components/SampleReadModal.vue";
import { NuxtLink } from "#components";

defineOptions({
  name: "BookIndexPage",
});

definePageMeta({ hideHeaderSearch: true });

const route = useRoute();
const router = useRouter();

interface NovelBook {
  bookId: string;
  bookName: string;
  author: string;
  coverImage: string;
  category: string;
  bookStatus: number;
  cpName: string;
  tag: string;
}

const searchKeyword = computed(() => (route.query.q as string) || "");
const isSearchMode = computed(() => !!searchKeyword.value);

// UCard :ui 常量：避免列表每行每次渲染重建对象
const bookCardUi = { body: "p-3!" };

// 筛选参数（仅列表模式使用）
const bookStatusFilter = computed(
  () => (route.query.book_status as string) || "-1",
);
const novelCategoryFilter = computed(
  () => (route.query.category as string) || "all",
);

// 筛选选项
const bookStatusOptions = [
  { value: "-1", label: "全部" },
  { value: "1", label: "已完结" },
  { value: "0", label: "连载中" },
];

const novelCategoryOptions = [
  { value: "all", label: "全部" },
  ...[
    "现代言情",
    "青春校园",
    "婚姻家庭",
    "古代言情",
    "历史故事",
    "都市情感",
    "恐怖推理",
    "乡村故事",
    "幻想故事",
    "真实故事",
    "见闻杂谈",
    "特殊职业",
    "复仇爽文",
    "玄幻",
    "奇幻",
    "武侠",
    "都市",
    "历史",
    "军事",
    "游戏",
    "竞技",
    "科幻",
    "悬疑",
    "同人",
    "其他",
    "青春",
    "幻想言情",
    "纯爱",
    "成功励志",
    "计算机",
    "经济管理",
    "科技",
    "历史传记",
    "两性情感",
    "亲子少儿",
    "社会科学",
    "生活",
    "文学艺术",
  ].map((v) => ({ value: v, label: v })),
];

const hasFilters = computed(() => {
  return bookStatusFilter.value !== "-1" || novelCategoryFilter.value !== "all";
});

const updateFilter = (key: string, value: string) => {
  const query: Record<string, string> = {};
  if (value !== "-1" && value !== "all") {
    query[key] = value;
  }
  if (bookStatusFilter.value !== "-1" && key !== "book_status")
    query.book_status = bookStatusFilter.value;
  if (novelCategoryFilter.value !== "all" && key !== "category")
    query.category = novelCategoryFilter.value;
  router.push({ path: "/book", query });
};

const clearFilters = () => {
  router.push({ path: "/book" });
};

// 搜索
const searchInput = ref("");

watch(
  searchKeyword,
  (val) => {
    searchInput.value = val;
  },
  { immediate: true },
);

const handleSearch = () => {
  const q = searchInput.value.trim();
  if (!q) {
    // 空搜索回到列表模式
    if (isSearchMode.value) {
      router.push({ path: "/book" });
    }
    return;
  }
  router.push({ path: "/book", query: { q } });
};

const clearSearch = () => {
  searchInput.value = "";
  router.push({ path: "/book" });
};

// 列表数据（列表模式）
// 两个 fetch 始终挂载，靠 enabled 互斥。URL 返回 "" 跳不了请求——
// 那只会发出一次打到当前页面的空地址请求。
// 首屏 SSR 拉第一页，客户端滚动到底后逐页追加。
// shallowRef：无限滚动累积的书本对象只做整体替换，无需逐项深度代理
const accumulatedBooks = shallowRef<NovelBook[]>([]);
const hasMorePages = ref(false);
const nextPage = ref(1);
const loadingMore = ref(false);
const loadMoreError = ref<any>(null);

const buildListParams = (page: number) => {
  const params = new URLSearchParams({
    page: page.toString(),
    limit: "20",
  });
  if (bookStatusFilter.value !== "-1")
    params.set("book_status", bookStatusFilter.value);
  if (novelCategoryFilter.value !== "all")
    params.set("category", novelCategoryFilter.value);
  return params.toString();
};

const {
  data: novelData,
  pending: novelLoading,
  error: novelFetchError,
  refresh: novelRetryFetch,
} = await useLazyFetch<{ books: NovelBook[]; hasMore: boolean }>(
  () => `/api/novel/list?${buildListParams(0)}`,
  {
    key: () =>
      `novel-list-${bookStatusFilter.value}-${novelCategoryFilter.value}`,
    enabled: () => !isSearchMode.value,
    server: true,
    watch: [bookStatusFilter, novelCategoryFilter, isSearchMode],
  },
);

// 首屏数据与筛选变化后的重新拉取都会重置累积列表
watch(
  novelData,
  (val) => {
    if (!val) return;
    accumulatedBooks.value = val.books;
    hasMorePages.value = val.hasMore === true;
    nextPage.value = 1;
    loadMoreError.value = null;
  },
  { immediate: true },
);

const loadMore = async () => {
  if (isSearchMode.value || loadingMore.value || !hasMorePages.value) return;
  loadingMore.value = true;
  loadMoreError.value = null;
  try {
    const res = await $fetch<{ books: NovelBook[]; hasMore: boolean }>(
      `/api/novel/list?${buildListParams(nextPage.value)}`,
    );
    // shallowRef 必须整体替换才能触发更新
    accumulatedBooks.value = [...accumulatedBooks.value, ...res.books];
    hasMorePages.value = res.hasMore === true;
    nextPage.value += 1;
  } catch (err) {
    loadMoreError.value = err;
  } finally {
    loadingMore.value = false;
  }
};

// 搜索数据（搜索模式）
const {
  data: searchData,
  pending: searchLoading,
  error: searchFetchError,
  refresh: searchRetryFetch,
} = await useLazyFetch<{ books: NovelBook[]; isEnd: boolean }>(
  () => "/api/novel/search",
  {
    method: "POST",
    body: () => ({ query: searchKeyword.value }),
    key: () => `novel-search-${searchKeyword.value}`,
    enabled: () => isSearchMode.value,
    server: true,
    watch: [searchKeyword],
  },
);

// 统一的书本列表
const books = computed<NovelBook[]>(() => {
  if (isSearchMode.value) return searchData.value?.books || [];
  return accumulatedBooks.value;
});

const isLoading = computed(() =>
  isSearchMode.value ? searchLoading.value : novelLoading.value,
);

// 搜索接口一次性返回全部结果，仅列表模式支持无限滚动
const hasMore = computed(() => !isSearchMode.value && hasMorePages.value);

// 错误处理
interface ErrorInfo {
  type: "rate-limit" | "server" | "network" | "param";
  title: string;
  message: string;
  canRetry: boolean;
}

const errorInfo = computed<ErrorInfo | null>(() => {
  const err: any = isSearchMode.value
    ? searchFetchError.value
    : novelFetchError.value;
  if (!err) return null;
  const code = err?.statusCode || err?.status || err?.response?.status || 0;
  if (code === 429) {
    const retryAfter = (err?.data?.retryAfter as number | undefined) || 15;
    return {
      type: "rate-limit",
      title: "请求过于频繁",
      message: `请在 ${retryAfter} 秒后再次尝试。`,
      canRetry: false,
    };
  }
  if (code === 400) {
    return {
      type: "param",
      title: "参数错误",
      message: err?.data?.message || err?.message || "请检查输入后重试。",
      canRetry: false,
    };
  }
  if (code >= 500 && code < 600) {
    return {
      type: "server",
      title: "服务器开小差了",
      message: "我们正在排查问题，您可以稍后重试。",
      canRetry: true,
    };
  }
  return {
    type: "network",
    title: "网络连接异常",
    message: "请检查网络后重试。",
    canRetry: true,
  };
});

const handleRetry = () => {
  if (isSearchMode.value) searchRetryFetch();
  else novelRetryFetch();
};

const debounceRefresh = useDebounceFn(handleRetry, 200);

// 封面加载错误状态
const novelCoverError = reactive<Record<string, boolean>>({});

// 试读 / 口令弹窗
const showSampleReadModal = ref(false);
const sampleReadBook = ref<NovelBook | null>(null);
const showCodeModal = ref(false);
const codeModalBook = ref<NovelBook | SampleReadBook | null>(null);

const openSampleRead = (book: NovelBook) => {
  sampleReadBook.value = book;
  showSampleReadModal.value = true;
};

const openGetCode = (book: NovelBook) => {
  codeModalBook.value = book;
  showCodeModal.value = true;
};

// 试读内容里点击"获取口令"时，先关闭试读再打开口令弹窗
const onSampleReadGetCode = (book: SampleReadBook) => {
  showSampleReadModal.value = false;
  codeModalBook.value = book;
  showCodeModal.value = true;
};

const getTag = (tags: string): string[] => {
  return [
    ...new Set(
      tags
        .split(",")
        .map((v) => {
          const tagList = v.split("_");
          if (tagList.length >= 2) {
            return tagList[1];
          }
          return tagList[0];
        })
        .filter((v): v is string => v !== undefined && v != "*"),
    ),
  ].slice(0, 3);
};

// 标签解析结果按 bookId 预计算：getTag 内部要做 split、去重、Set 转换，
// 放在模板里意味着每次重渲染（封面加载失败等）都对全部卡片重跑一遍
const bookTags = computed(() => {
  const map: Record<string, string[]> = {};
  for (const book of books.value) {
    map[book.bookId] = book.tag ? getTag(book.tag) : [];
  }
  return map;
});

const { siteShortTitle } = await useSiteSeo();

useSeoMeta({
  title: () => {
    if (isSearchMode.value && books.value.length > 0) {
      return `"${searchKeyword.value}" - 搜小说`;
    }
    if (isSearchMode.value) return `"${searchKeyword.value}" - 搜小说`;
    return "搜小说";
  },
  description: `${siteShortTitle}小说搜索 - 百度网盘小说免费在线阅读，支持试读和获取口令。`,
});
</script>

<template>
  <!-- 搜索栏 -->
  <div class="flex items-center gap-2 mb-4">
    <div class="flex items-center relative flex-1">
      <UInput
        v-model="searchInput"
        placeholder="搜你想看的小说"
        class="w-full"
        :ui="{ trailing: 'pe-1' }"
        size="xl"
        @keyup.enter="handleSearch"
      >
        <template v-if="searchInput?.length" #trailing>
          <UButton
            color="neutral"
            variant="link"
            icon="i-lucide-circle-x"
            aria-label="清除"
            @click="clearSearch"
          />
        </template>
      </UInput>
    </div>
    <UButton size="xl" @click="handleSearch" icon="i-lucide-search"></UButton>
  </div>

  <main>
    <!-- 错误提示 -->
    <UCard v-if="errorInfo" class="text-center" role="alert">
      <div
        class="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-3 text-inverted"
        :class="
          errorInfo.type === 'rate-limit' || errorInfo.type === 'param'
            ? 'bg-yellow-500'
            : 'bg-red-500'
        "
        aria-hidden="true"
      >
        <AlertTriangle class="w-7 h-7" />
      </div>
      <h3 class="text-lg font-medium mb-1">
        {{ errorInfo.title }}
      </h3>
      <p class="text-sm text-gray-500">{{ errorInfo.message }}</p>
      <UButton
        v-if="errorInfo.canRetry"
        class="mt-4"
        @click="handleRetry"
        size="md"
      >
        <RotateCcw class="w-4 h-4" />
        重新加载
      </UButton>
    </UCard>

    <!-- 加载骨架屏 -->
    <div
      v-else-if="isLoading"
      class="space-y-2"
      aria-busy="true"
      aria-label="正在加载小说列表"
    >
      <!-- 筛选骨架（仅列表模式） -->
      <template v-if="!isSearchMode">
        <div class="flex items-center gap-2 my-3">
          <Filter class="w-4 h-4 text-primary-400" />
          <h2 class="text-muted text-sm">筛选条件</h2>
        </div>
        <div class="flex flex-wrap gap-2 mb-2 h-9">
          <USkeleton class="flex-1 min-w-24" />
          <USkeleton class="flex-1 min-w-24" />
          <USkeleton class="w-24" />
        </div>
      </template>
      <USkeleton class="h-5 w-46 my-3.5" />
      <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
        <UCard v-for="(_, i) in 8" :key="i" :ui="bookCardUi">
          <USkeleton class="aspect-3/4 mb-2 bg-accented" />
          <USkeleton class="h-5 w-2/3 mb-1 bg-accented" />
          <USkeleton class="h-4 w-full mb-1 bg-elevated" />
          <USkeleton class="h-4.5 w-1/3 mb-4 bg-elevated" />
          <div class="flex gap-3">
            <USkeleton class="h-8 w-1/2 bg-accented" />
            <USkeleton class="h-8 w-1/2 bg-accented" />
          </div>
        </UCard>
      </div>
    </div>

    <!-- 小说内容 -->
    <div v-else class="space-y-2">
      <!-- 筛选条件（仅列表模式） -->
      <template v-if="!isSearchMode">
        <div class="flex items-center gap-2 my-3">
          <Filter class="w-4 h-4 text-primary-400" />
          <h2 class="text-muted text-sm">筛选条件</h2>
        </div>
        <div class="flex flex-wrap items-center gap-2 mb-4">
          <USelect
            class="flex-1 min-w-24"
            color="neutral"
            variant="outline"
            value-key="value"
            size="lg"
            :items="bookStatusOptions"
            :model-value="bookStatusFilter"
            aria-label="选择连载状态"
            @update:model-value="updateFilter('book_status', $event as string)"
          />

          <USelect
            class="flex-1 min-w-24"
            color="neutral"
            variant="outline"
            value-key="value"
            size="lg"
            :items="novelCategoryOptions"
            :model-value="novelCategoryFilter"
            aria-label="选择小说分类"
            @update:model-value="updateFilter('category', $event as string)"
          />

          <UButton
            variant="outline"
            color="neutral"
            size="lg"
            @click="clearFilters"
            :disabled="!hasFilters"
            icon="i-lucide-rotate-ccw-square"
          >
            清除筛选
          </UButton>
        </div>
      </template>

      <h2 v-if="books.length > 0" class="text-muted text-sm mb-3">
        <template v-if="isSearchMode">
          搜索"<span class="text-primary-400">{{ searchKeyword }}</span
          >"找到 {{ books.length }} 本小说
        </template>
        <template v-else> 共找到 {{ books.length }} 本小说 </template>
      </h2>

      <!-- 小说列表网格 -->
      <template v-if="books.length > 0">
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          <UCard
            :as="NuxtLink"
            :to="`/book/${encodeURIComponent(book.bookId)}`"
            v-for="book in books"
            :key="book.bookId"
            class="hover:ring-primary-500/50"
            :ui="bookCardUi"
          >
            <!-- 封面 -->
            <div
              class="relative aspect-3/4 mb-2 overflow-hidden rounded-lg shrink-0"
            >
              <img
                v-if="!novelCoverError[book.bookId]"
                :src="book.coverImage"
                :alt="book.bookName"
                class="w-full h-full object-cover"
                loading="lazy"
                decoding="async"
                @error="novelCoverError[book.bookId] = true"
              />
              <div
                v-else
                class="w-full h-full flex items-center justify-center"
              >
                <BookOpen class="w-10 h-10 text-muted" />
              </div>
              <!-- 完结/连载标签 -->
              <div
                class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-medium text-white"
                :class="book.bookStatus === 1 ? 'bg-green-600' : 'bg-blue-600'"
              >
                {{ book.bookStatus === 1 ? "已完结" : "连载中" }}
              </div>
            </div>

            <!-- 小说名 -->
            <h3
              class="text-sm font-medium truncate mb-0.5"
              :title="book.bookName"
            >
              {{ book.bookName }}
            </h3>

            <!-- 作者 -->
            <p class="text-xs text-muted truncate mb-1" :title="book.author">
              {{ book.author
              }}<template v-if="book.cpName"> · {{ book.cpName }}</template>
            </p>

            <!-- 标签 -->
            <div class="flex flex-wrap gap-1 mb-2 min-h-4">
              <template v-if="book.tag">
                <UBadge
                  v-for="(tag, idx) in bookTags[book.bookId] || []"
                  :key="idx"
                  size="sm"
                  variant="soft"
                  >{{ tag }}</UBadge
                >
              </template>
            </div>

            <!-- 操作按钮 -->
            <div class="flex gap-2 mt-auto pt-2">
              <UButton
                variant="outline"
                @click.prevent="openSampleRead(book)"
                icon="i-lucide-eye"
                block
              >
                试读
              </UButton>

              <UButton
                @click.prevent="openGetCode(book)"
                icon="i-lucide-key-round"
                block
              >
                口令
              </UButton>
            </div>
          </UCard>
        </div>
      </template>

      <template v-else>
        <div class="text-center py-20 space-y-4">
          <div
            class="size-20 bg-elevated rounded-full flex items-center justify-center mx-auto"
            aria-hidden="true"
          >
            <BookOpen class="size-8 text-toned" />
          </div>
          <p class="text-toned">
            {{
              isSearchMode
                ? "服务器当前繁忙或未找到相关小说"
                : "暂无小说，试试其他筛选条件"
            }}
          </p>
          <UButton size="lg" @click="debounceRefresh()">重试</UButton>
        </div>
      </template>

      <!-- 加载更多（仅列表模式无限滚动） -->
      <template v-if="!isSearchMode && books.length > 0">
        <div v-if="loadMoreError" class="text-center py-4">
          <p class="text-sm text-muted mb-2">加载失败</p>
          <UButton variant="outline" @click="loadMore()">重试</UButton>
        </div>
        <div
          v-else-if="loadingMore"
          class="text-center py-4 text-sm text-muted"
          aria-busy="true"
        >
          加载中...
        </div>
        <InfiniteLoad v-else-if="hasMore" @infinite-load="loadMore" />
        <div v-else class="text-center py-4 text-sm text-muted">
          — 已经到底了 —
        </div>
      </template>
    </div>
  </main>

  <!-- 试读弹窗 -->
  <SampleReadModal
    v-model="showSampleReadModal"
    :book="sampleReadBook"
    @get-code="onSampleReadGetCode"
  />

  <!-- 口令弹窗 -->
  <GetCodeModal v-model="showCodeModal" :book="codeModalBook" />
</template>
