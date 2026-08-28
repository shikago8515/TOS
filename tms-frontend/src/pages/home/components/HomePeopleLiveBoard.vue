<template>
  <section class="hd-panel hd-people-live-panel" aria-labelledby="home-people-live-title">
    <header class="hd-panel__header">
      <div class="hd-people-live-header">
        <div class="hd-people-live-header__icon flex-center">
          <el-icon><UserFilled /></el-icon>
        </div>
        <div class="hd-people-live-header__text">
          <h2 id="home-people-live-title">{{ t('peopleActivityTitle', { range: rangeLabel }) }}</h2>
          <p>{{ t('peopleActivitySubtitle', { range: rangeLabel }) }}</p>
        </div>
      </div>
      <div class="hd-people-live-badge">
        <span class="hd-live-dot" />
        <strong>{{ activeCount }}</strong>/{{ people.length }} {{ t('peopleUnit') }}
      </div>
    </header>

    <div class="hd-people-live-list">
      <RouterLink
        v-for="person in people"
        :key="person.id"
        :to="person.latest?.path || person.path"
        class="hd-person-card"
        :class="{ 'is-idle': person.total === 0 }"
        :data-owner="person.id"
      >
        <!-- 1. Left Column: Avatar & Person Profile -->
        <div class="hd-person-card__identity">
          <div class="hd-person-card__avatar-wrap">
            <div
              class="hd-person-card__avatar"
              :data-owner="person.id"
              :style="getPersonAvatarStyle(person)"
            >
              {{ getPersonIdentity(person).initials }}
            </div>
            <span
              class="hd-person-card__dot"
              :class="person.total > 0 ? 'hd-person-card__dot--active' : 'hd-person-card__dot--idle'"
            />
          </div>

          <div class="hd-person-card__info">
            <div class="hd-person-card__name-row">
              <strong class="hd-person-card__name">{{ person.name }}</strong>
            </div>
            <div v-if="person.latest" class="hd-person-card__latest" :title="person.latest.moduleLabel">
              <el-icon class="hd-person-card__clock"><Clock /></el-icon>
              <span class="hd-person-card__latest-text">
                {{ person.latest.moduleLabel }} · {{ formatTime(person.latest.createdAt) }}
              </span>
            </div>
            <div v-else class="hd-person-card__idle-text">
              <span>{{ t('peopleIdle', { range: rangeLabel }) }} · {{ t('availableModulesCount', { count: person.availableModules }) }}</span>
            </div>
          </div>
        </div>

        <!-- 2. Middle Column: Touched Module Micro-Chips -->
        <div class="hd-person-card__tags">
          <template v-if="person.modulesTouched && person.modulesTouched.length > 0">
            <span
              v-for="modName in person.modulesTouched"
              :key="modName"
              class="hd-module-chip"
              :title="modName"
            >
              {{ modName }}
            </span>
          </template>
          <span v-else class="hd-module-chip hd-module-chip--empty">
            {{ t('notStarted') }}
          </span>
        </div>

        <!-- 3. Right Column: Volume Stats, Health Badge & Action Arrow -->
        <div class="hd-person-card__meta">
          <div class="hd-person-card__stats">
            <div class="hd-person-card__count-row">
              <strong class="hd-person-card__count">{{ person.total }}</strong>
              <small class="hd-person-card__unit">{{ t('runsLabel') }}</small>
            </div>
            <div v-if="person.failed > 0" class="hd-person-card__status hd-person-card__status--fail">
              <el-icon><WarningFilled /></el-icon>
              <span>{{ person.failed }} {{ t('failed') }}</span>
            </div>
            <div v-else-if="person.total > 0" class="hd-person-card__status hd-person-card__status--ok">
              <el-icon><CircleCheckFilled /></el-icon>
              <span>{{ t('statusOk') }}</span>
            </div>
          </div>

          <div class="hd-person-card__arrow">
            <el-icon><ArrowRight /></el-icon>
          </div>
        </div>
      </RouterLink>
    </div>
  </section>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import {
  ArrowRight,
  CircleCheckFilled,
  Clock,
  UserFilled,
  WarningFilled,
} from '@element-plus/icons-vue'

import type { TosModuleGroup } from '../../../domain/moduleCatalog'
import {
  getSidebarGroupIdentity,
  type SidebarGroupIdentity,
} from '../../../layout/sidebarIdentity'
import type { PersonDashboardRow } from '../composables/useHomeDashboard'
import { useHomeCopy } from '../homeCopy'

defineProps<{
  people: PersonDashboardRow[]
  activeCount: number
  rangeLabel: string
  formatTime: (value?: string) => string
}>()

const { t } = useHomeCopy()

const fallbackIdentity: SidebarGroupIdentity = {
  initials: '?',
  accent: '#0f8f88',
}

const personGroupAliases: Partial<Record<string, TosModuleGroup>> = {
  lucia: 'finance-excel',
}

function getPersonIdentity(person: PersonDashboardRow): SidebarGroupIdentity {
  const groupId = personGroupAliases[person.id] ?? person.id as TosModuleGroup
  return getSidebarGroupIdentity(groupId) ?? {
    ...fallbackIdentity,
    initials: person.initial || fallbackIdentity.initials,
  }
}

function getPersonAvatarStyle(person: PersonDashboardRow): Record<string, string> {
  return { '--workspace-accent': getPersonIdentity(person).accent }
}
</script>
