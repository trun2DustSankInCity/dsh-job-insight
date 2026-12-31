<template>
  <div ref="el" class="chart-box" :style="{ height }"></div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import * as echarts from 'echarts';

const props = defineProps({
  option: { type: Object, default: () => ({}) },
  height: { type: String, default: '320px' },
});
const emit = defineEmits(['chart-click']);
const el = ref(null);
let chart = null;
let ro = null;

function render() {
  if (!el.value) return;
  if (!chart) {
    chart = echarts.init(el.value);
    chart.on('click', (p) => emit('chart-click', p));
  }
  chart.setOption(props.option || {}, true);
}

onMounted(() => {
  render();
  ro = new ResizeObserver(() => chart && chart.resize());
  ro.observe(el.value);
});

watch(() => props.option, () => nextTick(render), { deep: true });

onBeforeUnmount(() => {
  if (ro) ro.disconnect();
  if (chart) { chart.dispose(); chart = null; }
});
</script>
