<script setup lang="ts">
import {
  CheckCircle,
  XCircle,
  Loader2,
  CalendarDays,
  LayoutGrid,
} from "@lucide/vue";
import { getStorageTypeFriendFromFilter } from "#shared/utils";
import { type CheckStatus } from "@/composables/usePanCheck";
import { isWithinDays } from "@/utils";
import { type ISourceItem } from "#shared/type";

// 支持目录树查看的网盘类型：Set 常量，避免列表每行每次渲染重建数组做线性查找
const TREE_TYPES = new Set(["quark", "baidu", "uc", "xunlei", "guangya", "139"]);

// :ui 常量：避免列表每行每次渲染重建对象
const cardUi = { body: "sm:p-3 p-2" };
const separatorUi = { border: "border-muted" };
const actionBtnUi = { leadingIcon: "size-4" };

defineProps<{
  item: ISourceItem;
  checkStatus?: CheckStatus;
  highlightHtml?: string;
  highlightMenu?: string;
}>();

const emit = defineEmits<{
  openTree: [item: ISourceItem];
  openModal: [item: ISourceItem];
}>();
</script>

<template>
  <UCard
    as="article"
    class="relative hover:ring-primary/50"
    role="article"
    :ui="cardUi"
  >
    <div
      v-if="checkStatus === 'invalid'"
      class="absolute inset-0 bg-error/8 pointer-events-none"
    />
    <div class="flex-1 min-w-0 flex gap-2 flex-col">
      <NuxtLink
        :to="`/source/${item.id}`"
        class="hover:text-primary-400 cursor-pointer flex items-center gap-2"
      >
        <span
          class="min-w-0 break-all"
          v-if="highlightHtml"
          v-html="highlightHtml"
        />
        <template v-else>{{ item.title }}</template>
      </NuxtLink>

      <span class="text-xs text-muted flex items-center gap-1 max-sm:hidden">
        <template v-if="item.cat">
          <LayoutGrid class="size-3" />
          <div class="mr-1">{{ item.cat }}</div>
        </template>
        <CalendarDays class="size-3" />
        <NuxtTime
          :datetime="item.createdAt"
          year="numeric"
          month="short"
          day="numeric"
          hour="numeric"
          minute="numeric"
          second="numeric"
          :relative="isWithinDays(item.createdAt)"
        />
      </span>
      <div class="flex gap-2">
        <div
          class="bg-elevated px-2 py-1 rounded-sm text-sm self-start flex items-center"
        >
          <div
            v-if="item.type !== 'other'"
            :class="`icon-${item.type} size-4 mr-1`"
          ></div>
          {{ getStorageTypeFriendFromFilter(item.type) }}
        </div>
        <div
          v-if="item.isSelf"
          class="bg-linear-to-br from-amber-900 to-orange-500 text-white px-2 py-1 rounded-sm text-sm self-start flex items-center"
        >
          独家精选
        </div>
        <ClientOnly>
          <div
            v-if="checkStatus === 'valid'"
            class="dark:bg-success-600/60 bg-success-800/80 text-white px-2 py-1 rounded-sm text-sm self-start flex items-center"
          >
            <CheckCircle class="size-4 shrink-0 mr-1" />链接有效
          </div>
          <div
            v-else-if="checkStatus === 'invalid'"
            class="bg-error-800/90 text-white px-2 py-1 rounded-sm text-sm self-start flex items-center"
          >
            <XCircle class="size-4 shrink-0 mr-1" />可能失效
          </div>
          <div
            v-else-if="checkStatus === 'checking'"
            class="bg-elevated px-2 py-1 rounded-sm text-sm self-start flex items-center"
          >
            <Loader2 class="size-4 animate-spin shrink-0 mr-1" />正在检测
          </div>
        </ClientOnly>
      </div>
      <template v-if="item.menu">
        <pre
          v-if="highlightMenu"
          class="bg-elevated p-2 rounded-sm text-xs max-h-36 overflow-auto"
          v-html="highlightMenu"
        ></pre>
        <pre
          v-else
          class="bg-elevated p-2 rounded-sm text-xs max-h-36 overflow-auto"
          >{{ item.menu }}</pre
        >
      </template>
      <USeparator :ui="separatorUi" />
      <div class="flex items-center gap-2 max-sm:flex-row-reverse">
        <UButton
          variant="solid"
          @click.stop="emit('openModal', item)"
          icon="i-lucide-download"
          :ui="actionBtnUi"
          >获取链接</UButton
        >
        <UButton
          v-if="TREE_TYPES.has(item.type)"
          variant="outline"
          @click.stop="emit('openTree', item)"
          icon="i-lucide-folder"
          :ui="actionBtnUi"
          >目录</UButton
        >
        <span
          class="text-xs text-muted flex items-center gap-1 sm:hidden mr-auto"
        >
          <template v-if="item.cat">
            <LayoutGrid class="size-3" />
            <div class="mr-1">{{ item.cat }}</div>
          </template>
          <CalendarDays class="size-3" />
          <NuxtTime
            :datetime="item.createdAt"
            year="numeric"
            month="short"
            day="numeric"
            hour="numeric"
            minute="numeric"
            second="numeric"
            :relative="isWithinDays(item.createdAt)"
          />
        </span>
      </div>
    </div>
  </UCard>
</template>
