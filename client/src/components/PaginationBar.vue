<template>
  <div class="table-footer pager-bar ep-pager-bar">
    <span class="page-info">共 {{ total }} 条 · 第 {{ page }} / {{ totalPages }} 页</span>
    <el-pagination
      background
      layout="prev, pager, next, sizes"
      :total="total"
      :current-page="page"
      :page-size="pageSize"
      :page-sizes="sizeOptions"
      :hide-on-single-page="false"
      @current-change="onCurrentChange"
      @size-change="onSizeChange"
    />
  </div>
</template>

<script setup>
const props = defineProps({
  page: { type: Number, default: 1 },
  totalPages: { type: Number, default: 1 },
  total: { type: Number, default: 0 },
  pageSize: { type: Number, default: 10 },
  sizeOptions: { type: Array, default: () => [10, 20, 50, 100] },
  showPageSize: { type: Boolean, default: true },
});
const emit = defineEmits(['change', 'size-change']);

function onCurrentChange(p) {
  const t = Math.max(1, Number(props.totalPages) || 1);
  const target = Math.min(Math.max(1, p), t);
  if (target === props.page) return;
  emit('change', target);
}
function onSizeChange(n) {
  emit('size-change', Number(n));
}
</script>
