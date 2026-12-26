<script setup lang="ts">
import { ref, reactive, onMounted, computed } from "vue";
import { useWindowSize } from "@vueuse/core";
import { useRouter, useRoute } from "vue-router";
import { message } from "@/utils/message";
import { getPosts, deletePost, getPostCount } from "@/api/post";
import type { PostItem } from "@/api/post";
import { useRenderIcon } from "@/components/ReIcon/src/hooks";
import type { PaginationProps } from "@pureadmin/table";

defineOptions({ name: "PostIndex" });

const router = useRouter();
const loading = ref(false);
const dataList = ref<PostItem[]>([]);
const route = useRoute();
const status = route.query.status;
const statusFilter = ref(
  typeof status === "string" &&
    ["published", "draft", "archived"].includes(status)
    ? status
    : ""
);

function changeStatus(value?: string) {
  // The layout keys this view by fullPath. The new view loads page one.
  router.replace({ query: { ...route.query, status: value || undefined } });
}

const pagination = reactive<PaginationProps>({
  total: 0,
  pageSize: 20,
  currentPage: 1,
  background: true
});

const { width } = useWindowSize();
const columns = computed<TableColumnList>(() => [
  { label: "ID", prop: "id", width: 52 },
  { label: "标题", prop: "title", minWidth: 140 },
  { label: "分类", prop: "category", width: 84 },
  {
    label: "标签",
    prop: "tags",
    minWidth: 80,
    slot: "tags"
  },
  {
    label: "状态",
    prop: "status",
    width: 80,
    slot: "status"
  },
  ...(width.value < 1700
    ? [
        { label: "浏览/点赞", width: 100, slot: "traffic" },
        { label: "字数/分钟", width: 100, slot: "length" },
        { label: "发布/修改", width: 155, slot: "dates" }
      ]
    : [
        { label: "浏览", prop: "views", width: 70 },
        { label: "点赞", prop: "likes", width: 70 },
        { label: "字数", prop: "word_count", width: 70 },
        { label: "时长", prop: "reading_time", width: 70 },
        {
          label: "发布时间",
          prop: "published_at",
          minWidth: 160,
          formatter: ({ published_at }: PostItem) =>
            published_at ? published_at.replace("T", " ").slice(0, 19) : "-"
        },
        {
          label: "修改时间",
          prop: "updated_at",
          minWidth: 160,
          formatter: ({ updated_at }: PostItem) =>
            updated_at?.replace("T", " ").slice(0, 19) ?? ""
        }
      ]),
  {
    label: "操作",
    fixed: "right",
    width: 135,
    slot: "operation"
  }
]);

let lastRequest = 0;
async function onSearch() {
  const request = ++lastRequest;
  loading.value = true;
  try {
    const params = {
      status: statusFilter.value || undefined,
      page: pagination.currentPage,
      size: pagination.pageSize
    };
    const [list, countRes] = await Promise.all([
      getPosts(params),
      getPostCount({ status: params.status })
    ]);
    if (request !== lastRequest) return;
    dataList.value = list;
    pagination.total = countRes.count;
  } catch {
    if (request !== lastRequest) return;
    dataList.value = [];
    pagination.total = 0;
    message("文章列表加载失败，请刷新重试", { type: "error" });
  } finally {
    if (request === lastRequest) loading.value = false;
  }
}

function handleSizeChange(val: number) {
  pagination.pageSize = val;
  pagination.currentPage = 1;
  onSearch();
}

function handleCurrentChange(val: number) {
  pagination.currentPage = val;
  onSearch();
}

function handleEdit(row: PostItem) {
  router.push(`/post/edit/${row.id}`);
}

function handleCreate() {
  router.push("/post/edit");
}

async function handleDelete(row: PostItem) {
  try {
    await deletePost(row.id);
    message("删除成功", { type: "success" });
    onSearch();
  } catch (e: any) {
    message(e?.message ?? "删除失败", { type: "error" });
  }
}

onMounted(() => onSearch());
</script>

<template>
  <div class="p-4">
    <el-card shadow="never">
      <template #header>
        <div class="flex-bc">
          <div class="flex items-center gap-3">
            <span class="font-medium whitespace-nowrap">文章管理</span>
            <el-select
              v-model="statusFilter"
              placeholder="全部状态"
              clearable
              style="width: 130px"
              @change="changeStatus"
            >
              <el-option label="已发布" value="published" />
              <el-option label="草稿" value="draft" />
              <el-option label="已归档" value="archived" />
            </el-select>
          </div>
          <el-button
            type="primary"
            :icon="useRenderIcon('ri:add-circle-line')"
            @click="handleCreate"
          >
            写文章
          </el-button>
        </div>
      </template>

      <pure-table
        :data="dataList"
        :columns="columns"
        :loading="loading"
        :pagination="pagination"
        align-whole="center"
        row-key="id"
        table-layout="fixed"
        @page-size-change="handleSizeChange"
        @page-current-change="handleCurrentChange"
      >
        <template #traffic="{ row }"
          >{{ row.views }} / {{ row.likes }}</template
        >
        <template #length="{ row }"
          >{{ row.word_count }} / {{ row.reading_time }}</template
        >
        <template #dates="{ row }">
          <div
            v-for="(date, index) in [row.published_at, row.updated_at]"
            :key="index"
            :title="date"
          >
            {{ date?.replace("T", " ").slice(0, 16) || "-" }}
          </div>
        </template>
        <template #tags="{ row }">
          <el-tag v-for="tag in row.tags" :key="tag" size="small">
            {{ tag }}
          </el-tag>
        </template>

        <template #status="{ row }">
          <el-tag
            :type="
              row.status === 'published'
                ? 'success'
                : row.status === 'draft'
                  ? 'info'
                  : 'warning'
            "
            size="small"
          >
            {{
              row.status === "published"
                ? "已发布"
                : row.status === "draft"
                  ? "草稿"
                  : "已归档"
            }}
          </el-tag>
        </template>

        <template #operation="{ row }">
          <div class="flex-c gap-2">
            <el-button
              link
              type="primary"
              :icon="useRenderIcon('ri:edit-line')"
              @click="handleEdit(row)"
            >
              编辑
            </el-button>
            <el-popconfirm
              :title="`确认删除「${row.title}」？`"
              @confirm="handleDelete(row)"
            >
              <template #reference>
                <el-button
                  link
                  type="danger"
                  :icon="useRenderIcon('ri:delete-bin-line')"
                >
                  删除
                </el-button>
              </template>
            </el-popconfirm>
          </div>
        </template>
      </pure-table>
    </el-card>
  </div>
</template>

<style scoped>
:deep(.el-table th .cell) {
  padding-inline: 6px;
  font-size: 14px;
}
</style>
