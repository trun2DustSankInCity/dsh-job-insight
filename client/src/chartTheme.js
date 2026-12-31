// ECharts 图表主题调色：与 theme.js 的主题 id 对应，切换主题时图表实时重绘
export const CHART_THEMES = {
  blue: {
    palette: ['#60a5fa', '#38bdf8', '#818cf8', '#34d399', '#fbbf24', '#f472b6', '#22d3ee', '#a78bfa', '#fb923c', '#4ade80', '#e879f9', '#facc15'],
    axis: {
      axisLine: { lineStyle: { color: 'rgba(142,163,196,0.3)' } },
      axisLabel: { color: '#8ea3c4', fontSize: 12 },
      splitLine: { lineStyle: { color: 'rgba(142,163,196,0.12)' } },
    },
    tooltip: { backgroundColor: 'rgba(12,22,41,0.95)', borderColor: 'rgba(96,165,250,0.35)', textStyle: { color: '#e6eefc' } },
    axisName: '#8ea3c4', barLabel: '#bcd3f6',
    cityBar: ['#2563eb', '#38bdf8'], companyBar: ['#4f46e5', '#818cf8'], keywordBar: ['#34d399', '#0ea5e9'],
    line: '#38bdf8', lineItem: '#60a5fa', lineBorder: '#0c1629', area: ['rgba(56,189,248,0.35)', 'rgba(56,189,248,0.02)'],
    pieBorder: '#0c1629', pieLabel: '#cfe0fa',
    appliedCity: '#38bdf8', appliedCompany: '#818cf8', appliedLine: '#34d399', appliedArea: ['rgba(52,211,153,0.3)', 'rgba(52,211,153,0.02)'],
  },
};
export function getChartTheme(id) {
  return CHART_THEMES[id] || CHART_THEMES.blue;
}
