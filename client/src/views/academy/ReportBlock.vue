<template>
  <div v-if="report" class="academy-report-block">
    <div v-if="metaChips.length" class="chips academy-report-meta">
      <span v-for="m in metaChips" :key="m.key" class="chip" :class="m.tone || ''">{{ m.text }}</span>
    </div>

    <div v-if="statItems.length" class="chips academy-stat-chips">
      <span v-for="s in statItems" :key="s.label" class="chip">{{ s.label }} {{ s.value }}</span>
    </div>

    <div v-if="summaryText" class="academy-report-summary">
      <h4 class="academy-report-label">本周总结</h4>
      <p class="academy-pre">{{ summaryText }}</p>
    </div>

    <div v-if="strengths.length || improvements.length" class="academy-report-cols">
      <div v-if="strengths.length" class="academy-report-col academy-report-strengths">
        <h4 class="academy-report-label">做得好的地方</h4>
        <ul class="academy-report-list">
          <li v-for="(x, i) in strengths" :key="i">{{ x }}</li>
        </ul>
      </div>
      <div v-if="improvements.length" class="academy-report-col academy-report-improvements">
        <h4 class="academy-report-label">可以改进的地方</h4>
        <ul class="academy-report-list">
          <li v-for="(x, i) in improvements" :key="i">{{ x }}</li>
        </ul>
      </div>
    </div>

    <div v-if="plan.length" class="academy-report-plan">
      <h4 class="academy-report-label">下周计划</h4>
      <ol class="academy-report-list academy-report-plan-list">
        <li v-for="(x, i) in plan" :key="i">{{ x }}</li>
      </ol>
    </div>

    <div v-if="encouragement" class="academy-encourage">
      <span class="academy-encourage-icon" aria-hidden="true">✦</span>
      <p class="academy-pre">{{ encouragement }}</p>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { fmtDate, fmtDateTime, fmtNumber, toPercent, stringifyValue, numOr } from './shared.js';

const props = defineProps({
  report: { type: Object, default: null },
});

function linesOf(v) {
  if (v === null || v === undefined || v === '') return [];
  if (Array.isArray(v)) {
    return v
      .map((x) => {
        if (x === null || x === undefined) return '';
        if (typeof x === 'object') return String(x.text ?? x.content ?? x.title ?? x.name ?? x.description ?? '');
        return String(x);
      })
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof v === 'string') {
    return v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  return [String(v)];
}

const rangeText = computed(() => {
  const r = props.report || {};
  const a = r.weekStart ? fmtDate(r.weekStart) : '';
  const b = r.weekEnd ? fmtDate(r.weekEnd) : '';
  if (a && b) return a + ' ~ ' + b;
  return a || b || '';
});

const metaChips = computed(() => {
  const r = props.report || {};
  const out = [];
  if (r.weekKey) out.push({ key: 'week', text: String(r.weekKey) });
  if (rangeText.value) out.push({ key: 'range', text: rangeText.value, tone: 'gray' });
  const pm = [r.provider, r.model].filter(Boolean).join(' · ');
  if (pm) out.push({ key: 'pm', text: pm, tone: 'gray' });
  if (r.createdAt) out.push({ key: 'time', text: '生成于 ' + fmtDateTime(r.createdAt), tone: 'gray' });
  return out;
});

const statItems = computed(() => {
  const s = props.report && props.report.stats;
  if (!s || typeof s !== 'object') return [];
  const out = [];
  const push = (label, value) => {
    if (value !== undefined && value !== null && value !== '') out.push({ label, value });
  };
  if (s.attempts !== undefined) push('练习', fmtNumber(numOr(s.attempts)) + ' 次');
  if (s.correct !== undefined) push('答对', fmtNumber(numOr(s.correct)) + ' 题');
  if (s.accuracy !== undefined) push('正确率', fmtNumber(toPercent(s.accuracy)) + '%');
  if (s.studyDays !== undefined) push('学习', fmtNumber(numOr(s.studyDays)) + ' 天');
  if (s.weekAttempts !== undefined && s.attempts === undefined) push('本周练习', fmtNumber(numOr(s.weekAttempts)) + ' 次');
  if (s.questions !== undefined && s.attempts === undefined) push('题库', fmtNumber(numOr(s.questions)) + ' 题');
  return out;
});

const summaryText = computed(() => {
  const r = props.report || {};
  if (r.summary === null || r.summary === undefined || r.summary === '') return '';
  return typeof r.summary === 'string' ? r.summary : stringifyValue(r.summary);
});
const strengths = computed(() => linesOf(props.report && props.report.strengths));
const improvements = computed(() => linesOf(props.report && props.report.improvements));
const plan = computed(() => linesOf(props.report && props.report.nextWeekPlan));
const encouragement = computed(() => {
  const e = props.report && props.report.encouragement;
  if (e === null || e === undefined || e === '') return '';
  return typeof e === 'string' ? e : stringifyValue(e);
});
</script>
