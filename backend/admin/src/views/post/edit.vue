<script setup lang="ts">
import { ref, onMounted, shallowRef } from "vue";
import { useRouter, useRoute } from "vue-router";
import { usePostDraft } from "./usePostDraft";
import { message } from "@/utils/message";
import { getPostById, createPost, updatePost } from "@/api/post";
import { uploadImage } from "@/api/album";
import { getCategories } from "@/api/category";
import { getTags } from "@/api/tag";
import type { CategoryItem } from "@/api/category";
import type { TagItem } from "@/api/tag";
import Vditor from "@/views/markdown/components/Vditor.vue";
import type VditorInstance from "vditor";
import { isAxiosError } from "axios";

defineOptions({ name: "PostEdit" });

const router = useRouter();
const route = useRoute();
const loading = ref(true);
const saving = ref(false);
const loadError = ref("");

let postId = Number(route.params.id || 0);
const previous = router.options.history.state.back;
const listPath =
  typeof previous === "string" && previous.split("?")[0] === "/post/index"
    ? previous
    : "/post/index";

const form = ref({
  title: "",
  slug: "",
  description: "",
  content: "",
  cover: "",
  category_id: null as number | null,
  tags: [] as string[],
  status: "draft",
  is_pinned: false,
  reading_time: 0,
  word_count: 0
});

const categoryList = ref<CategoryItem[]>([]);
const tagList = ref<TagItem[]>([]);
const tagInputVisible = ref(false);
const tagInputValue = ref("");
const coverUploading = ref(false);
const contentUploading = ref(false);
const contentEditor = shallowRef<VditorInstance | null>(null);
const coverInputRef = ref<HTMLInputElement>();

// Vditor defers its input event. Read the actual editor for saves and navigation.
let initialMarkdown = "";
let savedMarkdown = "";
function snapshot() {
  const markdown = contentEditor.value?.getValue() ?? form.value.content;
  return {
    ...form.value,
    tags: [...form.value.tags],
    // Keep the stored bytes when Vditor only normalized whitespace on load.
    content:
      markdown === initialMarkdown
        ? savedMarkdown
        : markdown === "\n"
          ? ""
          : markdown
  };
}

const draft = usePostDraft(
  postId,
  snapshot,
  () => saving.value || coverUploading.value || contentUploading.value
);

function restoreDraft() {
  const restored = draft.take();
  if (restored) form.value = restored;
}

function handleEditorReady(instance: VditorInstance) {
  contentEditor.value = instance;
  savedMarkdown = form.value.content;
  initialMarkdown = instance.getValue();
  draft.begin(snapshot());
}

async function uploadContentImages(files: File[]) {
  if (saving.value || contentUploading.value) return "请等待当前保存或上传完成";
  contentUploading.value = true;
  try {
    for (const file of files) {
      const result = await uploadImage(file);
      const caption = file.name
        .replace(/[\r\n]/g, " ")
        .replace(/[\\[\]]/g, "\\$&");
      const imageUrl = encodeURI(result.url)
        .replace(/\(/g, "%28")
        .replace(/\)/g, "%29");
      contentEditor.value?.insertValue(`![${caption}](${imageUrl})\n`);
    }
    return null;
  } catch {
    return "正文图片上传失败，请检查图片格式、大小及存储配置后重试";
  } finally {
    contentUploading.value = false;
  }
}

const rules = {
  title: [{ required: true, message: "请输入标题", trigger: "blur" }],
  slug: [{ required: true, message: "请输入 URL 别名", trigger: "blur" }]
};

function autoSlug() {
  if (!form.value.slug && form.value.title) {
    form.value.slug = form.value.title
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^\w\-]/g, "");
  }
}

function handleTagClose(tag: string) {
  form.value.tags = form.value.tags.filter(t => t !== tag);
}

function handleTagConfirm() {
  if (tagInputValue.value && !form.value.tags.includes(tagInputValue.value)) {
    form.value.tags.push(tagInputValue.value);
  }
  tagInputVisible.value = false;
  tagInputValue.value = "";
}

function addExistingTag(name: string) {
  if (!form.value.tags.includes(name)) {
    form.value.tags.push(name);
  }
}

async function handleCoverUpload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  coverUploading.value = true;
  try {
    const res = await uploadImage(file);
    form.value.cover = res.url;
    message("封面上传成功", { type: "success" });
  } catch (e: any) {
    message(e?.message ?? "上传失败", { type: "error" });
  } finally {
    coverUploading.value = false;
    input.value = "";
  }
}

function postPayload(current: ReturnType<typeof snapshot>) {
  const payload: Parameters<typeof createPost>[0] = { ...current };
  const original = draft.original();
  // Let the API recompute automatic counts, preserving explicit overrides.
  if (
    original &&
    (current.content !== original.content ||
      (current.content && (!current.word_count || !current.reading_time)))
  ) {
    const oldLength = Array.from(original.content).length;
    if (
      !current.word_count ||
      (current.word_count === original.word_count &&
        original.word_count === oldLength)
    ) {
      delete payload.word_count;
    }
    if (
      !current.reading_time ||
      (current.reading_time === original.reading_time &&
        original.reading_time ===
          Math.max(1, Math.floor(original.word_count / 300)))
    ) {
      delete payload.reading_time;
    }
  }
  return payload;
}

async function handleSave() {
  if (
    !contentEditor.value ||
    draft.pending.value ||
    loading.value ||
    saving.value ||
    coverUploading.value ||
    contentUploading.value ||
    loadError.value
  )
    return;
  if (!form.value.title || !form.value.slug) {
    message("标题和 URL 别名必填", { type: "warning" });
    return;
  }
  saving.value = true;
  try {
    const current = snapshot();
    const payload = postPayload(current);
    const editing = !!postId;
    if (editing) {
      await updatePost(postId, payload);
    } else {
      const created = await createPost(payload);
      postId = created.id;
    }
    if (JSON.stringify(snapshot()) !== JSON.stringify(current)) {
      message("保存期间内容有变化，请再次保存", { type: "warning" });
      return;
    }
    message(editing ? "更新成功" : "创建成功", { type: "success" });
    draft.saved();
    await router.push(listPath);
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 401) return;
    const uncertain = isAxiosError(error) && !error.response;
    const reason = uncertain
      ? "网络未返回保存结果，内容仍在编辑器中。请先核对文章列表再重试。"
      : error instanceof Error
        ? error.message
        : "保存失败";
    if (draft.checkpoint() === false) {
      message(reason + " 本标签页暂存失败，请先复制正文。", { type: "error" });
    } else {
      message(reason, { type: "error" });
    }
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  const [cats, tags] = await Promise.all([
    getCategories().catch(() => {
      loadError.value =
        "分类加载失败，请刷新页面重试；已暂停保存以保护文章分类";
      return [];
    }),
    getTags().catch(() => {
      loadError.value = "标签加载失败，请刷新页面重试；已暂停保存";
      return [];
    })
  ]);
  categoryList.value = cats;
  tagList.value = tags;

  if (postId) {
    try {
      const detail = await getPostById(postId);
      form.value = {
        title: detail.title,
        slug: detail.slug,
        description: detail.description,
        content: detail.content ?? "",
        cover: detail.cover,
        category_id: null,
        tags: detail.tags || [],
        status: detail.status,
        is_pinned: detail.is_pinned,
        reading_time: detail.reading_time ?? 0,
        word_count: detail.word_count ?? 0
      };
      const cat = categoryList.value.find(c => c.name === detail.category);
      if (detail.category && !cat) {
        loadError.value = "文章分类已变化，请刷新后再编辑";
      } else {
        form.value.category_id = cat?.id ?? null;
      }
    } catch (error: any) {
      loadError.value =
        error?.message || "文章加载失败，请刷新页面重试；已暂停保存";
    }
  }
  loading.value = false;
});
</script>

<template>
  <div v-loading="loading" class="p-4">
    <el-alert
      v-if="loadError"
      :title="loadError"
      type="error"
      :closable="false"
      class="mb-4"
    />
    <el-alert
      v-if="draft.pending.value"
      type="warning"
      :closable="false"
      class="mb-4"
      title="此标签页有未保存的草稿。恢复只会填入编辑器，请核对后再保存。"
    >
      <el-button type="primary" @click="restoreDraft">恢复草稿</el-button>
      <el-button @click="draft.discard">放弃草稿</el-button>
    </el-alert>
    <el-card shadow="never">
      <template #header>
        <div class="flex-bc">
          <span class="font-medium">
            {{ postId ? "编辑文章" : "写文章" }}
          </span>
          <div class="flex gap-2">
            <el-button @click="router.push(listPath)">返回</el-button>
            <el-button
              type="primary"
              :loading="saving"
              :disabled="
                !contentEditor ||
                !!draft.pending.value ||
                loading ||
                !!loadError ||
                coverUploading ||
                contentUploading
              "
              @click="handleSave"
            >
              保存
            </el-button>
          </div>
        </div>
      </template>

      <el-form
        :inert="!contentEditor || saving || !!draft.pending.value"
        :model="form"
        :rules="rules"
        label-width="100px"
        class="max-w-5xl"
      >
        <el-form-item label="标题" prop="title">
          <el-input
            v-model="form.title"
            placeholder="文章标题"
            @blur="autoSlug"
          />
        </el-form-item>

        <el-form-item label="URL 别名" prop="slug">
          <el-input v-model="form.slug" placeholder="url-slug" />
        </el-form-item>

        <el-form-item label="摘要">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="2"
            placeholder="文章摘要（可选）"
          />
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="分类">
              <el-select
                v-model="form.category_id"
                placeholder="选择分类"
                clearable
                class="w-full"
              >
                <el-option
                  v-for="cat in categoryList"
                  :key="cat.id"
                  :label="cat.name"
                  :value="cat.id"
                />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="状态">
              <el-select v-model="form.status" class="w-full">
                <el-option label="草稿" value="draft" />
                <el-option label="已发布" value="published" />
                <el-option label="已归档" value="archived" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="置顶">
              <el-switch v-model="form.is_pinned" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="阅读时长(分钟)">
              <el-input-number
                v-model="form.reading_time"
                :min="0"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="字数">
              <el-input-number
                v-model="form.word_count"
                :min="0"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="封面图">
          <div class="flex gap-2 w-full">
            <el-input v-model="form.cover" placeholder="封面图 URL" />
            <input
              ref="coverInputRef"
              type="file"
              accept="image/*"
              class="hidden"
              @change="handleCoverUpload"
            />
            <el-button
              :loading="coverUploading"
              @click="coverInputRef?.click()"
            >
              上传图片
            </el-button>
          </div>
          <el-image
            v-if="form.cover"
            :src="form.cover"
            class="mt-2 rounded"
            fit="cover"
            style="max-width: 200px; max-height: 120px"
          />
        </el-form-item>

        <el-form-item label="标签">
          <div class="flex flex-wrap gap-2 items-center">
            <el-tag
              v-for="tag in form.tags"
              :key="tag"
              closable
              @close="handleTagClose(tag)"
            >
              {{ tag }}
            </el-tag>
            <el-input
              v-if="tagInputVisible"
              v-model="tagInputValue"
              size="small"
              class="w-24"
              @keyup.enter="handleTagConfirm"
              @blur="handleTagConfirm"
            />
            <el-button v-else size="small" @click="tagInputVisible = true">
              + 添加
            </el-button>
          </div>
          <div v-if="tagList.length > 0" class="mt-2 text-sm text-gray-400">
            快速添加：
            <el-button
              v-for="t in tagList.filter(t => !form.tags.includes(t.name))"
              :key="t.id"
              link
              type="primary"
              size="small"
              @click="addExistingTag(t.name)"
            >
              {{ t.name }}
            </el-button>
          </div>
        </el-form-item>

        <el-form-item label="正文">
          <div class="w-full">
            <Vditor
              v-if="!loading && !loadError"
              v-model="form.content"
              :options="{
                height: 500,
                upload: {
                  accept: 'image/png,image/jpeg,image/webp,image/gif',
                  max: 10 * 1024 * 1024,
                  handler: uploadContentImages
                }
              }"
              @after="handleEditorReady"
            />
            <p class="text-xs text-gray-400 mt-2">
              正文图片支持 PNG、JPEG、WebP、GIF，最大 10
              MB；上传完成后请保存文章。
            </p>
          </div>
        </el-form-item>
      </el-form>
    </el-card>
  </div>
</template>
