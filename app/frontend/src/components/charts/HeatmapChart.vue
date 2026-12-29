<template>
  <div class="chart-wrapper" role="img" :aria-label="title">
    <v-chart :option="chartOption" :style="chartSize" autoresize />
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import VChart from 'vue-echarts';
import { use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { HeatmapChart as EHeatmap } from 'echarts/charts';
import { DataZoomComponent, GridComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { readToken } from '../../utils/chartTheme';
import { heatmapPoints } from '../../utils/reportAssets.js';

use([CanvasRenderer, EHeatmap, DataZoomComponent, GridComponent, TooltipComponent, VisualMapComponent]);

const props = defineProps({
  data: { type: Array, default: () => [] },
  xLabels: { type: Array, default: () => [] },
  yLabels: { type: Array, default: () => [] },
  title: { type: String, default: '' },
  min: { type: Number, default: -1 },
  max: { type: Number, default: 1 },
});

const { t } = useI18n();
const chartSize = computed(() => ({
  width: '100%',
  height: 'clamp(350px, 75dvh, ' + Math.min(850, Math.max(350, props.yLabels.length * 20 + 170)) + 'px)',
}));
const chartOption = computed(() => {
  const xData = props.xLabels.length ? props.xLabels : [...new Set((props.data || []).map((d) => d.x))];
  const yData = props.yLabels.length ? props.yLabels : [...new Set((props.data || []).map((d) => d.y))];
  const values = heatmapPoints(props.data || [], xData, yData);
  const textColor = readToken('--text2', '#666');
  const label = t('report.chartValue');
  const zoom = Math.max(xData.length, yData.length) > 8;

  return {
    animation: false,
    tooltip: {
      confine: true,
      renderMode: 'richText',
      formatter: (params) => {
        const x = xData[params.value[0]];
        const y = yData[params.value[1]];
        const v = params.value[2];
        return `${x} × ${y}\n${label}  ${v.toFixed(4)}`;
      },
    },
    grid: { left: 100, right: zoom ? 32 : 10, bottom: zoom ? 128 : 104, top: 50 },
    // Keep axes and the colour legend in view while navigating a large matrix.
    dataZoom: zoom ? [
      { type: 'slider', xAxisIndex: 0, bottom: 3, height: 18, showDataShadow: false, filterMode: 'weakFilter' },
      { type: 'slider', yAxisIndex: 0, right: 3, width: 18, showDataShadow: false, filterMode: 'weakFilter' },
    ] : [],
    media: [{
      query: { maxWidth: 420 },
      option: {
        grid: { left: 80 },
        yAxis: { axisLabel: { width: 70, fontSize: 10 } },
        visualMap: { itemHeight: 105 },
        series: [{ label: { show: false } }],
      },
    }],
    xAxis: {
      type: 'category',
      data: xData,
      splitArea: { show: true },
      axisLine: { lineStyle: { color: '#ccc' } },
      axisLabel: {
        color: textColor,
        rotate: 55,
        width: 104, overflow: 'truncate',
      },
    },
    yAxis: {
      type: 'category',
      data: yData,
      splitArea: { show: true },
      axisLine: { show: false },
      axisLabel: { color: textColor, width: 90, overflow: 'truncate' },
    },
    visualMap: {
      min: props.min,
      max: props.max,
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      top: 0,
      inRange: {
        color: ['#16665f', '#b0d9ce', '#faf8f0', '#e9bd88', '#b84f2e'],
      },
      textStyle: { color: textColor },
    },
    series: [
      {
        type: 'heatmap',
        data: values,
        label: {
          show: xData.length <= 5 && yData.length <= 10,
          formatter: ({ value }) => value[2].toFixed(2),
          color: '#333',
          fontSize: 11,
        },
        emphasis: {
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.5)' },
        },
      },
    ],
  };
});
</script>

<style scoped>
.chart-wrapper {
  position: relative;
  width: 100%;
  min-width: 0;
}
</style>
