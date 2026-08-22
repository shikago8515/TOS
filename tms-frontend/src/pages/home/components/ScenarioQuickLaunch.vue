<template>
  <section class="hd-panel hd-quick-launch-panel" aria-labelledby="home-quick-launch-title">
    <header class="hd-panel__header">
      <div class="hd-quick-launch-header">
        <div class="hd-quick-launch-header__title-group">
          <div class="hd-quick-launch-header__icon flex-center">
            <el-icon><Lightning /></el-icon>
          </div>
          <div>
            <h2 id="home-quick-launch-title">{{ t('quickLaunchTitle') }}</h2>
            <p>{{ t('quickLaunchSubtitle') }}</p>
          </div>
        </div>
        <div class="hd-quick-launch-tabs">
          <!-- Favorites Tab -->
          <button
            type="button"
            class="hd-quick-tab hd-quick-tab--fav"
            :class="{ 'is-active': activeGroup === 'favorites' }"
            @click="activeGroup = 'favorites'"
          >
            <el-icon class="hd-quick-tab-star"><StarFilled /></el-icon>
            <span>{{ t('myFavorites') }}</span>
            <span v-if="favoriteIds.size > 0" class="hd-quick-tab-count">{{ favoriteIds.size }}</span>
          </button>

          <!-- All Scenarios Tab -->
          <button
            type="button"
            class="hd-quick-tab"
            :class="{ 'is-active': activeGroup === 'all' }"
            @click="activeGroup = 'all'"
          >
            {{ isEnglish ? 'All Scenarios' : '全业务场景' }}
          </button>

          <!-- Group Tabs -->
          <button
            v-for="group in groups"
            :key="group.id"
            type="button"
            class="hd-quick-tab"
            :class="{ 'is-active': activeGroup === group.id }"
            @click="activeGroup = group.id"
          >
            {{ isEnglish ? group.nameEn : group.name }}
          </button>
        </div>
      </div>
    </header>

    <!-- Card Grid -->
    <div v-if="filteredScenarios.length > 0" class="hd-quick-launch-grid">
      <div
        v-for="item in filteredScenarios"
        :key="item.id"
        class="hd-quick-card-wrapper"
      >
        <RouterLink
          :to="item.path"
          class="hd-quick-card"
          :data-tone="item.tone"
          :class="{ 'is-favorite': isFavorite(item.id) }"
        >
          <div class="hd-quick-card__head">
            <div class="hd-quick-card__icon-badge">
              <el-icon><component :is="item.icon" /></el-icon>
            </div>
            <div class="hd-quick-card__head-right">
              <span class="hd-quick-card__owner-pill">{{ item.owner }}</span>
            </div>
          </div>
          <div class="hd-quick-card__body">
            <h3 class="hd-quick-card__title">{{ isEnglish ? item.titleEn : item.title }}</h3>
            <p class="hd-quick-card__desc">{{ isEnglish ? item.descEn : item.desc }}</p>
          </div>
          <div class="hd-quick-card__footer">
            <span class="hd-quick-card__tag">{{ isEnglish ? item.tagEn : item.tag }}</span>
            <span class="hd-quick-card__action">
              <em>{{ t('quickLaunchEnter') }}</em>
              <el-icon><ArrowRight /></el-icon>
            </span>
          </div>
        </RouterLink>

        <!-- Star Pin Button (Hover or active) -->
        <button
          type="button"
          class="hd-quick-card__star-btn"
          :class="{ 'is-active': isFavorite(item.id) }"
          :title="isFavorite(item.id) ? t('removeFromFavorites') : t('addToFavorites')"
          @click.stop.prevent="toggleFavorite(item.id)"
        >
          <el-icon><StarFilled v-if="isFavorite(item.id)" /><Star v-else /></el-icon>
        </button>
      </div>
    </div>

    <!-- Empty Favorites State -->
    <div v-else-if="activeGroup === 'favorites'" class="hd-empty-state hd-empty-state--compact">
      <div class="hd-empty-state__icon flex-center">
        <el-icon><Star /></el-icon>
      </div>
      <strong>{{ t('noFavorites') }}</strong>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, type Component } from 'vue'
import { RouterLink } from 'vue-router'
import {
  ArrowRight,
  CircleCheck,
  Cpu,
  Document,
  DocumentChecked,
  Files,
  Lightning,
  Money,
  Position,
  ScaleToOriginal,
  Star,
  StarFilled,
  TrendCharts,
} from '@element-plus/icons-vue'

import { useHomeCopy } from '../homeCopy'

interface ScenarioItem {
  id: string
  groupId: string
  owner: string
  title: string
  titleEn: string
  desc: string
  descEn: string
  tag: string
  tagEn: string
  tone: 'teal' | 'emerald' | 'cyan' | 'blue' | 'amber'
  icon: Component
  path: string
}

const STORAGE_KEY = 'tos_home_favorite_scenarios'
const { isEnglish, t } = useHomeCopy()
const activeGroup = ref<string>('all')
const favoriteIds = ref<Set<string>>(new Set())

onMounted(() => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) {
      const parsed = JSON.parse(saved)
      if (Array.isArray(parsed)) {
        favoriteIds.value = new Set(parsed)
      }
    }
  } catch {
    // Ignore storage parse error
  }
})

function isFavorite(id: string): boolean {
  return favoriteIds.value.has(id)
}

function toggleFavorite(id: string) {
  const next = new Set(favoriteIds.value)
  if (next.has(id)) {
    next.delete(id)
  } else {
    next.add(id)
  }
  favoriteIds.value = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(next)))
  } catch {
    // Ignore storage write error
  }
}

const groups = [
  { id: 'jessica', name: 'Jessica 报关发票', nameEn: 'Jessica Shipping' },
  { id: 'jane', name: 'Jane 生产对账', nameEn: 'Jane Production' },
  { id: 'eric', name: 'Eric 数据核对', nameEn: 'Eric Data Ops' },
  { id: 'jason', name: 'Jason PDF 重排', nameEn: 'Jason PDF Tools' },
  { id: 'lucia', name: 'Lucia 财务对账', nameEn: 'Lucia Finance' },
  { id: 'sophia', name: 'Sophia 透视表', nameEn: 'Sophia Pivot' },
]

const scenarios: ScenarioItem[] = [
  {
    id: 'jessica-invoice',
    groupId: 'jessica',
    owner: 'Jessica',
    title: 'Jessca 发票核对',
    titleEn: 'Jessca Invoice Check',
    desc: '自动比对发票明细、箱单与报关信息',
    descEn: 'Cross-check invoices, packing lists and declarations',
    tag: '智能核对',
    tagEn: 'Smart Check',
    tone: 'teal',
    icon: DocumentChecked,
    path: '/jessca',
  },
  {
    id: 'jessica-tc-inv',
    groupId: 'jessica',
    owner: 'Jessica',
    title: 'TC INV 模板生成',
    titleEn: 'TC INV Template Generator',
    desc: '一键生成标准 TMS 发票并智能写入表头',
    descEn: 'Generate standard TMS invoice template instantly',
    tag: '模板生成',
    tagEn: 'Template Gen',
    tone: 'teal',
    icon: Files,
    path: '/jessca/tc-inv-template',
  },
  {
    id: 'jessica-shipping-auto',
    groupId: 'jessica',
    owner: 'Jessica',
    title: 'InforNexus 自动发运',
    titleEn: 'InforNexus Dispatch Automation',
    desc: '全自动处理 InforNexus 发运与单据流转',
    descEn: 'Full-flow InforNexus dispatch & document handoff',
    tag: '浏览器自动化',
    tagEn: 'Automation',
    tone: 'cyan',
    icon: Position,
    path: '/web-automation/scenarios/shipping-automation',
  },
  {
    id: 'jane-merge',
    groupId: 'jane',
    owner: 'Jane',
    title: 'Jane 成品表合并',
    titleEn: 'Finished Goods Merge',
    desc: '多工厂成品明细智能整合与公式校验',
    descEn: 'Merge multi-plant finished goods with validation',
    tag: '数据整合',
    tagEn: 'Data Merge',
    tone: 'emerald',
    icon: ScaleToOriginal,
    path: '/jane/finished-goods-merge',
  },
  {
    id: 'jane-infornexus',
    groupId: 'jane',
    owner: 'Jane',
    title: 'Jane InforNexus 自动化',
    titleEn: 'Jane InforNexus Automation',
    desc: 'Bulk 订单自动录入与状态智能回传',
    descEn: 'Bulk order entry with automated status sync',
    tag: '流程提效',
    tagEn: 'RPA Flow',
    tone: 'emerald',
    icon: Cpu,
    path: '/jane-infornexus',
  },
  {
    id: 'eric-infornexus',
    groupId: 'eric',
    owner: 'Eric',
    title: 'InforNexus 自动新增',
    titleEn: 'InforNexus Auto Add',
    desc: '发运与预录单据批量智能录入平台',
    descEn: 'Batch shipping & pre-alert ingestion',
    tag: '批量新增',
    tagEn: 'Batch Input',
    tone: 'blue',
    icon: CircleCheck,
    path: '/eric-infornexus',
  },
  {
    id: 'jason-pdf',
    groupId: 'jason',
    owner: 'Jason',
    title: '发票 PDF 智能重排',
    titleEn: 'Invoice PDF Reorder',
    desc: '按 PO 单号自动比对提取并重构 PDF 序次',
    descEn: 'Auto-match PO orders and reorder PDF pages',
    tag: '文档工具',
    tagEn: 'PDF Tool',
    tone: 'cyan',
    icon: Document,
    path: '/jason/pdf-reorder',
  },
  {
    id: 'lucia-reconciliation',
    groupId: 'lucia',
    owner: 'Lucia',
    title: '内销与 Work Sales 对账',
    titleEn: 'Internal & Work Sales Recon',
    desc: '双 Sheet 销售采购明细与附加费核算',
    descEn: 'Dual-sheet sales & purchase reconciliation',
    tag: '财务对账',
    tagEn: 'Finance Recon',
    tone: 'amber',
    icon: Money,
    path: '/tms-finance-internal-reconciliation',
  },
  {
    id: 'sophia-pivot',
    groupId: 'sophia',
    owner: 'Sophia',
    title: 'Sophia 原生透视表生成',
    titleEn: 'Sophia Native PivotTable',
    desc: '基于标准模板与 PivotCache 动态计算报表',
    descEn: 'Dynamic reports driven by native PivotCache',
    tag: '报表引擎',
    tagEn: 'Pivot Engine',
    tone: 'teal',
    icon: TrendCharts,
    path: '/sophia-tina',
  },
]

const filteredScenarios = computed(() => {
  let list: ScenarioItem[] = []
  if (activeGroup.value === 'favorites') {
    list = scenarios.filter((item) => favoriteIds.value.has(item.id))
  } else if (activeGroup.value === 'all') {
    // Sort pinned favorites to the top
    list = [...scenarios].sort((a, b) => {
      const aFav = favoriteIds.value.has(a.id) ? 1 : 0
      const bFav = favoriteIds.value.has(b.id) ? 1 : 0
      return bFav - aFav
    })
  } else {
    list = scenarios.filter((item) => item.groupId === activeGroup.value)
  }
  return list
})
</script>
