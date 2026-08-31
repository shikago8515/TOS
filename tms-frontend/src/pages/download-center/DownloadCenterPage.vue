<template>
  <section class="download-center" :class="{ 'download-center--admin': adminMode }">
    <header class="dc-summary" aria-label="下载中心概览" :aria-busy="summaryLoading">
      <article v-for="metric in metrics" :key="metric.label" class="dc-metric">
        <span class="dc-metric__icon" :class="`dc-metric__icon--${metric.tone}`">
          <AppIcon :name="metric.icon" />
        </span>
        <span>{{ text(metric.label) }}</span>
        <strong>{{ metric.value.toLocaleString() }}</strong>
        <small v-if="metric.note" :class="{ 'dc-metric__note--danger': metric.tone === 'danger' }">
          {{ text(metric.note) }}
        </small>
      </article>
    </header>

    <div class="dc-viewbar">
      <div class="dc-view-tabs" role="tablist" :aria-label="text('下载中心视图')">
        <button
          type="button"
          role="tab"
          :aria-selected="activeView === 'activities'"
          :class="{ active: activeView === 'activities' }"
          @click="setActiveView('activities')"
        >
          <AppIcon name="clock" />
          <span>{{ text('全部执行记录') }}</span>
          <strong>{{ activityViewTotal.toLocaleString() }}</strong>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeView === 'files'"
          :class="{ active: activeView === 'files' }"
          @click="setActiveView('files')"
        >
          <AppIcon name="download-cloud" />
          <span>{{ text('可下载文件') }}</span>
          <strong>{{ fileViewTotal.toLocaleString() }}</strong>
        </button>
      </div>
      <p v-if="activeView === 'activities' && !adminMode">
        {{ text('查看运行中、失败、中断、部分成功及已完成的全部任务') }}
      </p>
      <div v-else-if="activeView === 'activities'" class="dc-batchbar">
        <label>
          <input
            type="checkbox"
            :checked="allPageActivitiesSelected"
            :indeterminate="somePageActivitiesSelected"
            :disabled="activities.length === 0 || loading"
            @change="handleActivitySelectionChange"
          />
          <span>{{ text('全选当前页') }}</span>
        </label>
        <span class="dc-batchbar__count">
          {{ text('已选择') }} <strong>{{ selectedActivityIds.length }}</strong> {{ text('条记录') }}
        </span>
        <button
          class="dc-batchbar__clear"
          type="button"
          :disabled="selectedActivityIds.length === 0"
          @click="clearPageSelection"
        >
          {{ text('清空选择') }}
        </button>
        <button
          class="dc-batchbar__delete"
          type="button"
          :disabled="selectedActivityIds.length === 0 || batchDeleting"
          @click="deleteSelectedActivities"
        >
          <AppIcon name="trash" />
          {{ text(batchDeleting ? '删除中' : '批量删除') }}
        </button>
      </div>
      <div v-else class="dc-batchbar">
        <label>
          <input
            type="checkbox"
            :checked="allPageFilesSelected"
            :indeterminate="somePageFilesSelected"
            :disabled="files.length === 0 || loading"
            @change="handlePageSelectionChange"
          />
          <span>{{ text('全选当前页') }}</span>
        </label>
        <span class="dc-batchbar__count">
          {{ text('已选择') }} <strong>{{ selectedFileIds.length }}</strong> {{ text('个文件') }}
        </span>
        <button
          class="dc-batchbar__clear"
          type="button"
          :disabled="selectedFileIds.length === 0"
          @click="clearPageSelection"
        >
          {{ text('清空选择') }}
        </button>
        <button
          class="dc-batchbar__download"
          type="button"
          :disabled="selectedFileIds.length === 0 || batchDownloading"
          @click="downloadSelectedFiles"
        >
          <AppIcon name="download-cloud" />
          {{ text(batchDownloading ? '打包中' : '批量下载') }}
        </button>
        <button
          v-if="adminMode"
          class="dc-batchbar__delete"
          type="button"
          :disabled="selectedFileIds.length === 0 || batchDeleting"
          @click="deleteSelectedFiles"
        >
          <AppIcon name="trash" />
          {{ text(batchDeleting ? '删除中' : '批量删除') }}
        </button>
      </div>
    </div>

    <form class="dc-filters" @submit.prevent="applySearch">
      <label class="dc-field dc-field--keyword">
        <span>{{ text('关键词搜索') }} <small>{{ text('（文件名 / 执行编号 / 任务名）') }}</small></span>
        <div class="dc-control dc-control--with-icon">
          <input v-model.trim="filters.keyword" type="search" :placeholder="text('请输入关键词')" />
          <AppIcon name="file-search" />
        </div>
      </label>

      <label class="dc-field">
        <span>{{ text('工作区') }}</span>
        <ElSelect
          v-model="filters.personId"
          class="dc-element-select"
          popper-class="dc-select-popper"
          :placeholder="text('全部工作区')"
          @change="handleWorkspaceChange"
        >
          <ElOption :label="text('全部工作区')" value="" />
          <ElOption
            v-for="workspaceId in filterOptions.people"
            :key="workspaceId"
            :label="workspaceLabel(workspaceId)"
            :value="workspaceId"
          />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text('功能模块') }}</span>
        <ElSelect
          v-model="filters.moduleId"
          class="dc-element-select"
          popper-class="dc-select-popper"
          :placeholder="text('全部模块')"
          @change="applySearch"
        >
          <ElOption :label="text('全部模块')" value="" />
          <ElOption
            v-for="option in workspaceModuleOptions"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text('任务类型') }}</span>
        <ElSelect
          v-model="filters.activityType"
          class="dc-element-select"
          popper-class="dc-select-popper"
          :placeholder="text('全部类型')"
          @change="applySearch"
        >
          <ElOption :label="text('全部类型')" value="" />
          <ElOption
            v-for="option in filterOptions.activityTypes"
            :key="option.value"
            :label="text(option.label)"
            :value="option.value"
          />
        </ElSelect>
      </label>

      <label v-if="activeView === 'files'" class="dc-field">
        <span>{{ text('文件类型') }}</span>
        <ElSelect
          v-model="filters.fileType"
          class="dc-element-select"
          popper-class="dc-select-popper"
          :placeholder="text('全部文件')"
          @change="applySearch"
        >
          <ElOption :label="text('全部文件')" value="" />
          <ElOption v-for="option in filterOptions.fileTypes" :key="option" :label="text(option)" :value="option" />
        </ElSelect>
      </label>

      <label class="dc-field">
        <span>{{ text(activeView === 'files' ? '所属任务状态' : '执行状态') }}</span>
        <ElSelect
          v-model="filters.status"
          class="dc-element-select"
          popper-class="dc-select-popper"
          :placeholder="text('全部状态')"
          @change="applySearch"
        >
          <ElOption :label="text('全部状态')" value="" />
          <ElOption :label="text('运行中')" value="running" />
          <ElOption :label="text('成功')" value="success" />
          <ElOption :label="text('部分成功')" value="partial" />
          <ElOption :label="text('失败')" value="failed" />
          <ElOption :label="text('已中断')" value="interrupted" />
        </ElSelect>
      </label>

      <fieldset class="dc-field dc-field--date">
        <legend>{{ text('时间范围') }}</legend>
        <ElDatePicker
          v-model="dateRange"
          class="dc-date-picker"
          type="daterange"
          value-format="YYYY-MM-DD"
          format="YYYY/MM/DD"
          range-separator="—"
          :start-placeholder="text('开始日期')"
          :end-placeholder="text('结束日期')"
        />
      </fieldset>

      <div class="dc-filter-actions">
        <button
          class="dc-button dc-button--secondary"
          type="button"
          :disabled="refreshing || loading"
          @click="refreshData"
        >
          <AppIcon name="refresh-cw" :class="{ 'dc-refresh-icon--spinning': refreshing }" />
          {{ text(refreshing ? '刷新中' : '刷新') }}
        </button>
        <button class="dc-button dc-button--secondary" type="button" @click="resetFilters">
          {{ text('重置') }}
        </button>
        <button class="dc-button dc-button--primary" type="submit" :disabled="loading">
          <AppIcon name="file-search" />
          {{ text('搜索') }}
        </button>
      </div>
    </form>

    <div class="dc-table-shell" :aria-busy="loading">
      <div v-if="errorMessage" class="dc-feedback dc-feedback--error" role="alert">
        <span class="dc-feedback__icon"><AppIcon name="alert-circle" /></span>
        <span class="dc-feedback__message">{{ errorMessage }}</span>
        <button type="button" @click="loadCurrentPage()">
          <AppIcon name="refresh-cw" />
          {{ text('重试') }}
        </button>
      </div>
      <div v-if="loading" class="dc-loading">
        <span class="dc-loading__spinner" />
        <strong>{{ text('正在读取下载中心数据…') }}</strong>
      </div>

      <table v-if="activeView === 'activities'" class="dc-table">
        <thead>
          <tr>
            <th>{{ text('功能模块') }}</th>
            <th>{{ text('任务名称') }}</th>
            <th>{{ text('任务类型') }}</th>
            <th>{{ text('执行状态') }}</th>
            <th>{{ text('结果摘要') }}</th>
            <th>{{ text('可下载文件') }}</th>
            <th>{{ text('耗时') }}</th>
            <th>{{ text('开始时间') }}</th>
            <th class="dc-owner-heading">{{ text('执行账号') }}</th>
            <th class="dc-action-heading">{{ text('操作') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="record in activities" :key="record.id">
            <td>
              <div :class="adminMode ? 'dc-file-select-cell' : ''">
                <input
                  v-if="adminMode"
                  v-model="selectedActivityIds"
                  class="dc-select-checkbox"
                  type="checkbox"
                  :value="record.id"
                  :aria-label="`${text('选择记录')} ${record.activityName || record.id}`"
                />
                <div class="dc-module">
                  <span class="dc-module__icon dc-module__icon--purple"><AppIcon name="package" /></span>
                  <span>{{ record.moduleName || record.moduleId || '—' }}</span>
                </div>
              </div>
            </td>
            <td>
              <div class="dc-task">
                <strong>{{ record.activityName || '—' }}</strong>
                <small :title="record.id">{{ compactId(record.id) }}</small>
              </div>
            </td>
            <td>{{ text(record.activityTypeLabel || record.activityType || '其他') }}</td>
            <td>
              <span class="dc-status" :class="`dc-status--${record.status}`">
                <AppIcon :name="statusIcon(record.status)" />
                {{ text(record.statusLabel || statusLabel(record.status)) }}
              </span>
            </td>
            <td class="dc-message" :title="record.technicalMessage || record.message">
              {{ record.message || '—' }}
            </td>
            <td>
              <span class="dc-file-count" :class="{ empty: record.downloadableFileCount === 0 }">
                {{ record.downloadableFileCount }}
              </span>
            </td>
            <td>{{ formatDuration(record.durationMs) }}</td>
            <td class="dc-time">{{ record.startedAtBeijing || record.createdAtBeijing || '—' }}</td>
            <td class="dc-owner" :title="ownerAccountLabel(record)">
              <span>{{ ownerAccountLabel(record) }}</span>
            </td>
            <td>
              <div class="dc-row-actions">
                <button class="dc-detail-button" type="button" @click="openActivity(record)">
                  <AppIcon name="eye" />
                  {{ text('详情') }}
                </button>
                <button
                  v-if="adminMode"
                  class="dc-delete-button"
                  type="button"
                  :disabled="deletingActivityId === record.id"
                  @click="deleteActivity(record)"
                >
                  <AppIcon name="trash" />
                  {{ text(deletingActivityId === record.id ? '删除中' : '删除') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="!loading && activities.length === 0">
            <td class="dc-empty" colspan="10">
              <AppIcon name="file-search" />
              <strong>{{ text('没有匹配的执行记录') }}</strong>
              <span>{{ text('请调整筛选条件后重新搜索') }}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <table v-else class="dc-table dc-file-table">
        <thead>
          <tr>
            <th>{{ text('功能模块') }}</th>
            <th>{{ text('任务名称') }}</th>
            <th>{{ text('结果文件名') }}</th>
            <th>{{ text('文件类型') }}</th>
            <th>{{ text('文件状态') }}</th>
            <th>{{ text('所属任务状态') }}</th>
            <th>{{ text('文件大小') }}</th>
            <th>{{ text('生成时间') }}</th>
            <th class="dc-owner-heading">{{ text('执行账号') }}</th>
            <th class="dc-action-heading">{{ text('操作') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="file in files" :key="file.id">
            <td>
              <div class="dc-file-select-cell">
                <input
                  v-model="selectedFileIds"
                  class="dc-select-checkbox"
                  type="checkbox"
                  :value="file.id"
                  :aria-label="`${text('选择文件')} ${file.fileName}`"
                />
                <div class="dc-module">
                  <span class="dc-module__icon dc-module__icon--blue"><AppIcon name="package" /></span>
                  <span>{{ file.moduleName || file.moduleId || '—' }}</span>
                </div>
              </div>
            </td>
            <td>{{ file.activityName || '—' }}</td>
            <td>
              <div class="dc-file-name">
                <span class="dc-file-name__icon" :class="`dc-file-name__icon--${fileTypeKey(file.fileType)}`">
                  <AppIcon name="files" />
                </span>
                <span :title="file.fileName">{{ file.fileName }}</span>
              </div>
            </td>
            <td>
              <span class="dc-file-type" :class="`dc-file-type--${fileTypeKey(file.fileType)}`">
                {{ text(file.fileType) }}
              </span>
            </td>
            <td>
              <span class="dc-status" :class="`dc-status--${fileDisplayStatus(file)}`">
                <AppIcon :name="statusIcon(fileDisplayStatus(file))" />
                {{ text(fileDisplayStatusLabel(file)) }}
              </span>
            </td>
            <td>
              <span class="dc-status" :class="`dc-status--${fileActivityStatus(file)}`">
                <AppIcon :name="statusIcon(fileActivityStatus(file))" />
                {{ text(fileActivityStatusLabel(file)) }}
              </span>
            </td>
            <td>{{ formatFileSize(file.fileSize) }}</td>
            <td class="dc-time">{{ file.createdAtBeijing || file.createdAt || '—' }}</td>
            <td class="dc-owner" :title="ownerAccountLabel(file)">
              <span>{{ ownerAccountLabel(file) }}</span>
            </td>
            <td>
              <div class="dc-row-actions">
                <button
                  class="dc-download-button"
                  type="button"
                  :disabled="downloadingFileId === file.id"
                  @click="downloadFile(file)"
                >
                  <AppIcon name="download" />
                  {{ text(downloadingFileId === file.id ? '下载中' : '下载') }}
                </button>
                <button
                  v-if="adminMode"
                  class="dc-delete-button"
                  type="button"
                  :disabled="deletingFileId === file.id"
                  @click="deleteFile(file)"
                >
                  <AppIcon name="trash" />
                  {{ text(deletingFileId === file.id ? '删除中' : '删除') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="!loading && files.length === 0">
            <td class="dc-empty" colspan="10">
              <AppIcon name="download-cloud" />
              <strong>{{ text('没有匹配的可下载文件') }}</strong>
              <span>{{ text('只有已经写入文件存储的 Excel、PDF、截图等文件会显示在这里') }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="dc-footer">
      <span>{{ text('共') }} <strong>{{ pagination.total.toLocaleString() }}</strong> {{ text('条') }}</span>
      <div class="dc-pagination">
        <ElSelect
          v-model="pageSize"
          class="dc-page-size-select"
          popper-class="dc-select-popper"
          :aria-label="text('每页条数')"
        >
          <ElOption :label="`20 ${text('条/页')}`" :value="20" />
          <ElOption :label="`50 ${text('条/页')}`" :value="50" />
          <ElOption :label="`100 ${text('条/页')}`" :value="100" />
        </ElSelect>
        <button type="button" :disabled="currentPage <= 1" @click="currentPage -= 1">
          <AppIcon name="chevron-left" />
        </button>
        <span>{{ currentPage }} / {{ pageCount }}</span>
        <button type="button" :disabled="currentPage >= pageCount" @click="currentPage += 1">
          <AppIcon name="chevron-right" />
        </button>
      </div>
    </footer>

    <ElDialog
      v-model="detailVisible"
      :title="text('执行详情')"
      width="min(1120px, calc(100vw - 40px))"
      modal-class="dc-detail-overlay"
      append-to-body
      :z-index="2100"
      align-center
      destroy-on-close
      class="dc-detail-dialog"
      @closed="clearDetailSelection"
    >
      <div v-if="detailLoading" class="dc-dialog-loading">{{ text('正在读取执行详情…') }}</div>
      <div v-else-if="selectedActivity" class="dc-detail">
        <section class="dc-detail__overview">
          <header class="dc-detail__hero">
            <span class="dc-detail__hero-icon">
              <AppIcon name="package" />
            </span>
            <div>
              <small>{{ text('任务名称') }}</small>
              <strong :title="selectedActivity.activityName || ''">
                {{ selectedActivity.activityName || '—' }}
              </strong>
              <span>{{ selectedActivity.moduleName || selectedActivity.moduleId || '—' }}</span>
            </div>
            <span class="dc-status" :class="`dc-status--${selectedActivity.status}`">
              <AppIcon :name="statusIcon(selectedActivity.status)" />
              {{ text(selectedActivity.statusLabel || statusLabel(selectedActivity.status)) }}
            </span>
          </header>

          <dl class="dc-detail__facts">
            <div class="dc-detail__fact--wide">
              <dt>{{ text('执行编号') }}</dt>
              <dd :title="selectedActivity.id">{{ selectedActivity.id }}</dd>
            </div>
            <div>
              <dt>{{ text('开始时间') }}</dt>
              <dd>{{ selectedActivity.startedAtBeijing || '—' }}</dd>
            </div>
            <div>
              <dt>{{ text('结束时间') }}</dt>
              <dd>{{ selectedActivity.finishedAtBeijing || '—' }}</dd>
            </div>
            <div>
              <dt>{{ text('耗时') }}</dt>
              <dd>{{ formatDuration(selectedActivity.durationMs) }}</dd>
            </div>
            <div>
              <dt>{{ text('关联文件') }}</dt>
              <dd>{{ detailFiles.length }} {{ text('个文件') }}</dd>
            </div>
          </dl>

          <section class="dc-detail__message">
            <header>
              <span><AppIcon name="info" /></span>
              <strong>{{ text('执行信息') }}</strong>
            </header>
            <p>{{ selectedActivity.message || text('暂无说明') }}</p>
            <details v-if="hasDistinctTechnicalMessage" class="dc-detail__technical">
              <summary>{{ text('技术详情') }}</summary>
              <code>{{ selectedActivity.technicalMessage }}</code>
            </details>
          </section>
        </section>

        <section class="dc-detail__files">
          <header>
            <div class="dc-detail__files-title">
              <strong>{{ text('关联文件') }}</strong>
              <small>{{ text('本次执行生成的可下载文件') }}</small>
            </div>
            <div v-if="detailFiles.length > 0" class="dc-detail__file-actions">
              <label>
                <input
                  type="checkbox"
                  :checked="allDetailFilesSelected"
                  :indeterminate="someDetailFilesSelected"
                  @change="handleDetailSelectionChange"
                />
                <span>{{ text('全选') }}</span>
              </label>
              <span>{{ selectedDetailFileIds.length }}/{{ detailFiles.length }}</span>
              <button
                type="button"
                :disabled="selectedDetailFileIds.length === 0 || detailBatchDownloading"
                @click="downloadSelectedDetailFiles"
              >
                <AppIcon name="download-cloud" />
                {{ text(detailBatchDownloading ? '打包中' : '批量下载') }}
              </button>
            </div>
          </header>
          <div v-if="detailFiles.length === 0" class="dc-detail__empty">{{ text('本次执行没有生成可下载文件') }}</div>
          <div v-else class="dc-detail__file-list">
            <article v-for="file in detailFiles" :key="file.id">
              <input
                v-model="selectedDetailFileIds"
                class="dc-select-checkbox"
                type="checkbox"
                :value="file.id"
                :aria-label="`${text('选择文件')} ${file.fileName}`"
              />
              <span
                class="dc-detail__file-icon"
                :class="`dc-detail__file-icon--${fileTypeKey(file.fileType)}`"
              >
                <AppIcon name="files" />
              </span>
              <div>
                <strong :title="file.fileName">{{ file.fileName }}</strong>
                <small>{{ text(file.fileType) }} · {{ formatFileSize(file.fileSize) }}</small>
              </div>
              <button
                type="button"
                :disabled="downloadingFileId === file.id"
                :aria-label="`${text('下载')} ${file.fileName}`"
                @click="downloadFile(file)"
              >
                <AppIcon name="download" />
                {{ text('下载') }}
              </button>
            </article>
          </div>
        </section>
      </div>
    </ElDialog>

    <transition name="dc-delete-progress">
      <div
        v-if="deletionInProgress"
        class="dc-delete-progress"
        role="status"
        aria-live="assertive"
        aria-busy="true"
      >
        <div class="dc-delete-progress__card">
          <span class="dc-delete-progress__spinner" aria-hidden="true" />
          <div>
            <strong>{{ text('正在删除') }}</strong>
            <span>{{ text('正在清理记录和文件，请稍候…') }}</span>
          </div>
        </div>
      </div>
    </transition>

    <transition name="dc-toast">
      <div
        v-if="actionNotice"
        class="dc-toast"
        :class="`dc-toast--${noticeTone}`"
        role="status"
        aria-live="polite"
      >
        <span class="dc-toast__icon">
          <AppIcon
            :name="noticeTone === 'error'
              ? 'alert-circle'
              : noticeTone === 'success' ? 'check-circle' : 'info'"
          />
        </span>
        <span class="dc-toast__copy">
          <strong v-if="noticeTone === 'success'">{{ text('删除成功') }}</strong>
          <span>{{ actionNotice }}</span>
        </span>
      </div>
    </transition>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElDatePicker, ElDialog, ElMessageBox, ElOption, ElSelect } from 'element-plus'
import { useRoute } from 'vue-router'

import { fetchIdentityUsers } from '../../admin/api/identityAdminApi'
import { useAuthStore } from '../../app/stores/authStore'
import AppIcon from '../../shared/ui/AppIcon.vue'
import type { BackendTarget } from '../../shared/api/backendClient'
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import { findProcessHistoryPersonById } from '../../shared/process/processHistoryPeople'
import {
  deleteDownloadCenterActivities,
  deleteDownloadCenterActivity,
  deleteDownloadCenterFile,
  deleteDownloadCenterFiles,
  downloadDownloadCenterFile,
  downloadDownloadCenterFiles,
  fetchDownloadCenterActivities,
  fetchDownloadCenterActivityDetail,
  fetchDownloadCenterFiles,
  fetchDownloadCenterFilters,
  fetchDownloadCenterSummary,
  type DownloadCenterActivity,
  type DownloadCenterFile,
  type DownloadCenterFilterOptions,
  type DownloadCenterPagination,
  type DownloadCenterStatus,
  type DownloadCenterSummary,
  type DownloadCenterSummaryQuery,
  type DownloadCenterView,
} from './downloadCenterApi'

type MetricTone = 'orange' | 'blue' | 'green' | 'purple' | 'danger'

defineOptions({ name: 'DownloadCenterPage' })

const props = withDefaults(defineProps<{
  adminMode?: boolean
  backendTarget?: BackendTarget
}>(), {
  adminMode: false,
  backendTarget: 'remote',
})

const { text } = useAppLanguage()
const route = useRoute()
const authStore = useAuthStore()
const adminMode = computed(() => props.adminMode)
const backendTarget = computed(() => props.backendTarget)
const activeView = ref<DownloadCenterView>(route.query.view === 'activities' ? 'activities' : 'files')
const loading = ref(false)
const summaryLoading = ref(false)
const refreshing = ref(false)
const errorMessage = ref('')
const activities = ref<DownloadCenterActivity[]>([])
const files = ref<DownloadCenterFile[]>([])
const currentPage = ref(1)
const pageSize = ref(20)
const downloadingFileId = ref<number | null>(null)
const deletingActivityId = ref<string | null>(null)
const deletingFileId = ref<number | null>(null)
const selectedActivityIds = ref<string[]>([])
const selectedFileIds = ref<number[]>([])
const batchDownloading = ref(false)
const batchDeleting = ref(false)
const detailVisible = ref(false)
const detailLoading = ref(false)
const selectedActivity = ref<DownloadCenterActivity | null>(null)
const detailFiles = ref<DownloadCenterFile[]>([])
const selectedDetailFileIds = ref<number[]>([])
const detailBatchDownloading = ref(false)
const actionNotice = ref('')
const noticeTone = ref<'info' | 'success' | 'error'>('info')
const activityViewTotal = ref(0)
const fileViewTotal = ref(0)
const ownerDirectory = ref(new Map<string, { ownerName: string; ownerEmail: string }>())
let noticeTimer: ReturnType<typeof setTimeout> | null = null
let currentPageRequestSequence = 0
let summaryRequestSequence = 0
let pendingSummaryRefresh = false

const summary = reactive<DownloadCenterSummary>({
  totalActivities: 0,
  moduleCount: 0,
  todayNew: 0,
  downloadableFiles: 0,
  failedActivities: 0,
})
const filterOptions = reactive<DownloadCenterFilterOptions>({
  modules: [],
  people: [],
  sourceSystems: [],
  storageProviders: [],
  fileTypes: [],
  activityTypes: [],
})
const pagination = reactive<DownloadCenterPagination>({ page: 1, pageSize: 20, total: 0 })
const filters = reactive({
  keyword: '',
  personId: '',
  moduleId: typeof route.query.moduleId === 'string' ? route.query.moduleId : '',
  activityType: '',
  fileType: '',
  status: '',
  dateFrom: '',
  dateTo: '',
})
const workspaceModuleOptions = computed(() => {
  const workspaceId = normalizeWorkspaceId(filters.personId)
  if (!workspaceId) return filterOptions.modules

  const hasWorkspaceLinks = filterOptions.modules.some((option) => Array.isArray(option.workspaceIds))
  if (!hasWorkspaceLinks) return filterOptions.modules

  return filterOptions.modules.filter((option) => (
    option.workspaceIds?.some((candidate) => normalizeWorkspaceId(candidate) === workspaceId)
  ))
})

const metrics = computed<Array<{ icon: string; label: string; value: number; tone: MetricTone; note?: string }>>(() => {
  const isFileView = activeView.value === 'files'
  return [
    {
      icon: 'folder',
      label: isFileView ? '关联执行记录' : '全部执行记录',
      value: summary.totalActivities,
      tone: 'orange',
    },
    {
      icon: 'package',
      label: isFileView ? '涉及模块' : '功能模块数',
      value: summary.moduleCount,
      tone: 'blue',
    },
    {
      icon: 'trending-up',
      label: isFileView ? '今日新增文件' : '今日新增',
      value: summary.todayNew,
      tone: 'green',
    },
    { icon: 'download-cloud', label: '可下载文件', value: summary.downloadableFiles, tone: 'purple' },
    {
      icon: 'alert-circle',
      label: isFileView ? '失败任务关联文件' : '失败任务',
      value: summary.failedActivities,
      tone: 'danger',
      note: summary.failedActivities > 0 ? '需处理' : undefined,
    },
  ]
})
const dateRange = computed<[string, string] | null>({
  get: (): [string, string] | null => (
    filters.dateFrom && filters.dateTo
      ? [filters.dateFrom, filters.dateTo]
      : null
  ),
  set: (value: [string, string] | null) => {
    filters.dateFrom = value?.[0] || ''
    filters.dateTo = value?.[1] || ''
  },
})
const pageCount = computed(() => Math.max(1, Math.ceil(pagination.total / pageSize.value)))
const hasDistinctTechnicalMessage = computed(() => {
  const technicalMessage = selectedActivity.value?.technicalMessage?.trim() || ''
  const displayMessage = selectedActivity.value?.message?.trim() || ''
  return Boolean(technicalMessage && technicalMessage !== displayMessage)
})
const selectedFileIdSet = computed(() => new Set(selectedFileIds.value))
const selectedActivityIdSet = computed(() => new Set(selectedActivityIds.value))
const allPageActivitiesSelected = computed(() => (
  activities.value.length > 0
  && activities.value.every((record) => selectedActivityIdSet.value.has(record.id))
))
const somePageActivitiesSelected = computed(() => (
  activities.value.some((record) => selectedActivityIdSet.value.has(record.id))
  && !allPageActivitiesSelected.value
))
const allPageFilesSelected = computed(() => (
  files.value.length > 0 && files.value.every((file) => selectedFileIdSet.value.has(file.id))
))
const somePageFilesSelected = computed(() => (
  files.value.some((file) => selectedFileIdSet.value.has(file.id)) && !allPageFilesSelected.value
))
const selectedDetailFileIdSet = computed(() => new Set(selectedDetailFileIds.value))
const allDetailFilesSelected = computed(() => (
  detailFiles.value.length > 0
  && detailFiles.value.every((file) => selectedDetailFileIdSet.value.has(file.id))
))
const someDetailFilesSelected = computed(() => (
  detailFiles.value.some((file) => selectedDetailFileIdSet.value.has(file.id))
  && !allDetailFilesSelected.value
))
const deletionInProgress = computed(() => (
  batchDeleting.value
  || deletingActivityId.value !== null
  || deletingFileId.value !== null
))

onMounted(async () => {
  await Promise.all([
    loadOwnerDirectory(),
    loadFilterOptions(),
    loadCurrentPage({ refreshSummaries: true }),
  ])
})

watch(
  [activeView, currentPage, pageSize],
  async ([nextView, nextPage, nextPageSize], [previousView, previousPage, previousPageSize]) => {
    if (nextView !== previousView) {
      clearPageSelection()
      pendingSummaryRefresh = true
      if (currentPage.value !== 1) {
        currentPage.value = 1
        return
      }
    }
    if (nextPage !== previousPage || nextPageSize !== previousPageSize) clearPageSelection()
    const refreshSummaries = pendingSummaryRefresh
    pendingSummaryRefresh = false
    await loadCurrentPage({ refreshSummaries })
  },
)

async function loadFilterOptions(): Promise<void> {
  try {
    Object.assign(filterOptions, await fetchDownloadCenterFilters(backendTarget.value, adminMode.value))
  } catch (error) {
    showNotice(readError(error, '筛选项读取失败。'), 'error')
  }
}

async function loadOwnerDirectory(): Promise<void> {
  const nextDirectory = new Map<string, { ownerName: string; ownerEmail: string }>()
  const currentUser = authStore.user
  if (currentUser?.id) {
    nextDirectory.set(currentUser.id, {
      ownerName: currentUser.username || currentUser.displayName,
      ownerEmail: currentUser.email,
    })
  }

  if (adminMode.value) {
    try {
      const pageSize = 100
      const firstPage = await fetchIdentityUsers({
        tenantId: currentUser?.tenantId || undefined,
        page: 1,
        pageSize,
      })
      addOwnerDirectoryUsers(nextDirectory, firstPage.items)
      const pageCount = Math.max(1, Math.ceil(firstPage.total / pageSize))
      for (let page = 2; page <= pageCount; page += 1) {
        const response = await fetchIdentityUsers({
          tenantId: currentUser?.tenantId || undefined,
          page,
          pageSize,
        })
        addOwnerDirectoryUsers(nextDirectory, response.items)
        if (response.items.length === 0) break
      }
    } catch (error) {
      showNotice(
        readError(error, text('账号目录读取失败，暂时仅显示任务保存的用户名。')),
        'error',
      )
    }
  }

  ownerDirectory.value = nextDirectory
  enrichVisibleOwnerAccounts()
}

function addOwnerDirectoryUsers(
  directory: Map<string, { ownerName: string; ownerEmail: string }>,
  users: Array<{ id: string; username: string; displayName: string; email: string }>,
): void {
  users.forEach((user) => {
    const ownerUserId = String(user.id || '').trim()
    if (!ownerUserId) return
    directory.set(ownerUserId, {
      ownerName: String(user.username || user.displayName || '').trim(),
      ownerEmail: String(user.email || '').trim(),
    })
  })
}

async function loadCurrentPage(options: {
  refreshSummaries?: boolean
  waitForSummaries?: boolean
} = {}): Promise<void> {
  const requestSequence = ++currentPageRequestSequence
  const requestedView = activeView.value
  let summaryPromise: Promise<void> | null = null
  loading.value = true
  errorMessage.value = ''
  try {
    const commonQuery = {
      moduleId: filters.moduleId,
      personId: filters.personId,
      activityType: filters.activityType,
      status: filters.status,
      keyword: filters.keyword,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      page: currentPage.value,
      pageSize: pageSize.value,
      adminMode: adminMode.value,
      backendTarget: backendTarget.value,
    }
    const summaryQuery = {
      ...commonQuery,
      view: requestedView,
      fileType: filters.fileType,
    }
    if (options.refreshSummaries) {
      summaryPromise = loadSummaryData(summaryQuery, requestedView)
    }
    if (requestedView === 'activities') {
      const payload = await fetchDownloadCenterActivities(commonQuery)
      if (requestSequence === currentPageRequestSequence) {
        activities.value = payload.records.map(enrichOwnerAccount)
        Object.assign(pagination, payload.pagination)
        activityViewTotal.value = payload.pagination.total
      }
    } else {
      const payload = await fetchDownloadCenterFiles(summaryQuery)
      if (requestSequence === currentPageRequestSequence) {
        files.value = payload.files.map(enrichOwnerAccount)
        Object.assign(pagination, payload.pagination)
        fileViewTotal.value = payload.pagination.total
      }
    }
  } catch (error) {
    if (requestSequence !== currentPageRequestSequence) return
    errorMessage.value = readError(error, '下载中心数据读取失败，请稍后重试。')
  } finally {
    if (requestSequence === currentPageRequestSequence) loading.value = false
  }
  if (options.waitForSummaries && summaryPromise) await summaryPromise
}

async function loadSummaryData(
  summaryQuery: DownloadCenterSummaryQuery,
  requestedView: DownloadCenterView,
): Promise<void> {
  const requestSequence = ++summaryRequestSequence
  summaryLoading.value = true
  const otherSummaryQuery: DownloadCenterSummaryQuery = {
    ...summaryQuery,
    view: requestedView === 'activities' ? 'files' : 'activities',
  }
  try {
    const [nextSummary, otherSummary] = await Promise.all([
      fetchDownloadCenterSummary(summaryQuery),
      fetchDownloadCenterSummary(otherSummaryQuery),
    ])
    if (requestSequence !== summaryRequestSequence || requestedView !== activeView.value) return
    Object.assign(summary, nextSummary)
    if (requestedView === 'activities') {
      activityViewTotal.value = nextSummary.totalActivities
      fileViewTotal.value = otherSummary.downloadableFiles
    } else {
      activityViewTotal.value = otherSummary.totalActivities
      fileViewTotal.value = nextSummary.downloadableFiles
    }
  } catch (error) {
    if (requestSequence === summaryRequestSequence) {
      showNotice(readError(error, '下载中心汇总读取失败，列表数据不受影响。'), 'error')
    }
  } finally {
    if (requestSequence === summaryRequestSequence) summaryLoading.value = false
  }
}

function setActiveView(view: DownloadCenterView): void {
  if (activeView.value === view) return
  activeView.value = view
}

function applySearch(): void {
  clearPageSelection()
  pendingSummaryRefresh = true
  if (currentPage.value !== 1) {
    currentPage.value = 1
    return
  }
  pendingSummaryRefresh = false
  void loadCurrentPage({ refreshSummaries: true })
}

function handleWorkspaceChange(): void {
  if (
    filters.moduleId
    && !workspaceModuleOptions.value.some((option) => option.value === filters.moduleId)
  ) {
    filters.moduleId = ''
  }
  applySearch()
}

async function refreshData(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  clearPageSelection()
  try {
    await Promise.all([loadFilterOptions(), loadCurrentPage({ refreshSummaries: true })])
  } finally {
    refreshing.value = false
  }
}

function resetFilters(): void {
  Object.assign(filters, {
    keyword: '',
    personId: '',
    moduleId: '',
    activityType: '',
    fileType: '',
    status: '',
    dateFrom: '',
    dateTo: '',
  })
  applySearch()
}

function normalizeWorkspaceId(workspaceId: string): string {
  return workspaceId.trim().toLowerCase()
}

function workspaceLabel(workspaceId: string): string {
  const normalizedId = normalizeWorkspaceId(workspaceId)
  const knownWorkspace = findProcessHistoryPersonById(normalizedId)
  if (knownWorkspace) return knownWorkspace.label
  return normalizedId
    .replace(/[-_]+/g, ' ')
    .replace(/(^|\s)\S/g, (character) => character.toUpperCase())
}

async function openActivity(record: DownloadCenterActivity): Promise<void> {
  detailVisible.value = true
  detailLoading.value = true
  selectedActivity.value = record
  detailFiles.value = []
  clearDetailSelection()
  try {
    const payload = await fetchDownloadCenterActivityDetail(record.id, {
      adminMode: adminMode.value,
      backendTarget: backendTarget.value,
    })
    selectedActivity.value = enrichOwnerAccount(payload.record)
    detailFiles.value = payload.files
      .filter((file) => Boolean(file.downloadPath))
      .map(enrichOwnerAccount)
  } catch (error) {
    showNotice(readError(error, '执行详情读取失败。'), 'error')
  } finally {
    detailLoading.value = false
  }
}

async function downloadFile(file: DownloadCenterFile): Promise<void> {
  downloadingFileId.value = file.id
  try {
    await downloadDownloadCenterFile(file, backendTarget.value, adminMode.value)
    showNotice(`${file.fileName} ${text('已开始下载')}`)
  } catch (error) {
    showNotice(readError(error, '文件下载失败。'), 'error')
  } finally {
    downloadingFileId.value = null
  }
}

function handlePageSelectionChange(event: Event): void {
  const checked = (event.currentTarget as HTMLInputElement).checked
  selectedFileIds.value = checked ? files.value.map((file) => file.id) : []
}

function handleActivitySelectionChange(event: Event): void {
  const checked = (event.currentTarget as HTMLInputElement).checked
  selectedActivityIds.value = checked ? activities.value.map((record) => record.id) : []
}

function clearPageSelection(): void {
  selectedActivityIds.value = []
  selectedFileIds.value = []
}

async function downloadSelectedFiles(): Promise<void> {
  if (selectedFileIds.value.length === 0) return
  batchDownloading.value = true
  try {
    const selectedCount = selectedFileIds.value.length
    await downloadDownloadCenterFiles(selectedFileIds.value, backendTarget.value, adminMode.value)
    showNotice(`${selectedCount} ${text('个文件已开始打包下载')}`)
    clearPageSelection()
  } catch (error) {
    showNotice(readError(error, '批量下载失败。'), 'error')
  } finally {
    batchDownloading.value = false
  }
}

async function deleteActivity(record: DownloadCenterActivity): Promise<void> {
  if (!adminMode.value || deletingActivityId.value) return
  const confirmed = await confirmDeletion(
    `${text('确定删除这条执行记录吗？')} ${text('关联文件也会同时删除，且无法恢复。')}`,
  )
  if (!confirmed) return

  deletingActivityId.value = record.id
  try {
    await deleteDownloadCenterActivity(record.id, { backendTarget: backendTarget.value })
    if (selectedActivity.value?.id === record.id) detailVisible.value = false
    await reloadAfterDeletion()
    showNotice(text('执行记录已删除'), 'success')
  } catch (error) {
    showNotice(readError(error, '执行记录删除失败。'), 'error')
  } finally {
    deletingActivityId.value = null
  }
}

async function deleteSelectedActivities(): Promise<void> {
  if (!adminMode.value || selectedActivityIds.value.length === 0 || batchDeleting.value) return
  const selectedIds = [...selectedActivityIds.value]
  const confirmed = await confirmDeletion(
    `${text('确定批量删除')} ${selectedIds.length} ${text('条执行记录吗？')} ${text('关联文件也会同时删除，且无法恢复。')}`,
  )
  if (!confirmed) return

  batchDeleting.value = true
  try {
    await deleteDownloadCenterActivities(selectedIds, { backendTarget: backendTarget.value })
    await reloadAfterDeletion()
    showNotice(`${selectedIds.length} ${text('条执行记录已删除')}`, 'success')
  } catch (error) {
    showNotice(readError(error, '批量删除执行记录失败。'), 'error')
  } finally {
    batchDeleting.value = false
  }
}

async function deleteFile(file: DownloadCenterFile): Promise<void> {
  if (!adminMode.value || deletingFileId.value) return
  const confirmed = await confirmDeletion(
    `${text('确定删除文件')}“${file.fileName}”${text('吗？删除后无法恢复。')}`,
  )
  if (!confirmed) return

  deletingFileId.value = file.id
  try {
    await deleteDownloadCenterFile(file.id, { backendTarget: backendTarget.value })
    await reloadAfterDeletion()
    showNotice(`${file.fileName} ${text('已删除')}`, 'success')
  } catch (error) {
    showNotice(readError(error, '文件删除失败。'), 'error')
  } finally {
    deletingFileId.value = null
  }
}

async function deleteSelectedFiles(): Promise<void> {
  if (!adminMode.value || selectedFileIds.value.length === 0 || batchDeleting.value) return
  const selectedIds = [...selectedFileIds.value]
  const confirmed = await confirmDeletion(
    `${text('确定批量删除')} ${selectedIds.length} ${text('个文件吗？删除后无法恢复。')}`,
  )
  if (!confirmed) return

  batchDeleting.value = true
  try {
    await deleteDownloadCenterFiles(selectedIds, { backendTarget: backendTarget.value })
    await reloadAfterDeletion()
    showNotice(`${selectedIds.length} ${text('个文件已删除')}`, 'success')
  } catch (error) {
    showNotice(readError(error, '批量删除文件失败。'), 'error')
  } finally {
    batchDeleting.value = false
  }
}

async function confirmDeletion(message: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, text('确认删除'), {
      type: 'warning',
      confirmButtonText: text('删除'),
      cancelButtonText: text('取消'),
      closeOnClickModal: false,
    })
    return true
  } catch {
    return false
  }
}

async function reloadAfterDeletion(): Promise<void> {
  clearPageSelection()
  await loadCurrentPage({ refreshSummaries: true, waitForSummaries: true })
  const pageIsEmpty = activeView.value === 'activities'
    ? activities.value.length === 0
    : files.value.length === 0
  if (pageIsEmpty && currentPage.value > 1) currentPage.value -= 1
}

function handleDetailSelectionChange(event: Event): void {
  const checked = (event.currentTarget as HTMLInputElement).checked
  selectedDetailFileIds.value = checked ? detailFiles.value.map((file) => file.id) : []
}

function clearDetailSelection(): void {
  selectedDetailFileIds.value = []
}

async function downloadSelectedDetailFiles(): Promise<void> {
  if (selectedDetailFileIds.value.length === 0) return
  detailBatchDownloading.value = true
  try {
    const selectedCount = selectedDetailFileIds.value.length
    await downloadDownloadCenterFiles(
      selectedDetailFileIds.value,
      backendTarget.value,
      adminMode.value,
    )
    showNotice(`${selectedCount} ${text('个文件已开始打包下载')}`)
    clearDetailSelection()
  } catch (error) {
    showNotice(readError(error, '批量下载失败。'), 'error')
  } finally {
    detailBatchDownloading.value = false
  }
}

function statusIcon(status: DownloadCenterStatus): string {
  if (status === 'success') return 'check-circle'
  if (status === 'running') return 'clock'
  if (status === 'interrupted') return 'stop-circle'
  return 'alert-circle'
}

function statusLabel(status: DownloadCenterStatus): string {
  const labels: Record<DownloadCenterStatus, string> = {
    running: '运行中',
    success: '成功',
    partial: '部分成功',
    failed: '失败',
    interrupted: '已中断',
  }
  return labels[status]
}

function fileDisplayStatus(file: DownloadCenterFile): DownloadCenterStatus {
  if (file.fileStatus) return file.fileStatus
  return file.downloadPath ? 'success' : 'failed'
}

function fileDisplayStatusLabel(file: DownloadCenterFile): string {
  return file.fileStatusLabel || statusLabel(fileDisplayStatus(file))
}

function fileActivityStatus(file: DownloadCenterFile): DownloadCenterStatus {
  return file.activityStatus || file.status
}

function fileActivityStatusLabel(file: DownloadCenterFile): string {
  return file.activityStatusLabel || file.statusLabel || statusLabel(fileActivityStatus(file))
}

function enrichOwnerAccount<TOwner extends {
  ownerUserId?: string
  ownerName?: string
  ownerEmail?: string
}>(owner: TOwner): TOwner {
  const ownerUserId = String(owner.ownerUserId || '').trim()
  if (!ownerUserId) return owner
  const directoryOwner = ownerDirectory.value.get(ownerUserId)
  if (!directoryOwner) return owner
  return {
    ...owner,
    ownerName: String(owner.ownerName || '').trim() || directoryOwner.ownerName,
    ownerEmail: String(owner.ownerEmail || '').trim() || directoryOwner.ownerEmail,
  }
}

function enrichVisibleOwnerAccounts(): void {
  activities.value = activities.value.map(enrichOwnerAccount)
  files.value = files.value.map(enrichOwnerAccount)
  if (selectedActivity.value) selectedActivity.value = enrichOwnerAccount(selectedActivity.value)
  detailFiles.value = detailFiles.value.map(enrichOwnerAccount)
}

function ownerAccountLabel(owner: {
  ownerUserId?: string
  ownerName?: string
  ownerEmail?: string
}): string {
  const ownerUserId = String(owner.ownerUserId || '').trim()
  if (!ownerUserId) return text('未记录账号')
  const ownerName = String(owner.ownerName || '').trim()
  const ownerEmail = String(owner.ownerEmail || '').trim()
  if (ownerName && ownerEmail && ownerName.toLowerCase() !== ownerEmail.toLowerCase()) {
    return `${ownerName} · ${ownerEmail}`
  }
  return ownerName || ownerEmail || ownerUserId
}

function fileTypeKey(fileType: string): string {
  if (fileType === 'Excel') return 'excel'
  if (fileType === '图片') return 'image'
  return fileType.toLowerCase()
}

function formatFileSize(size: number): string {
  const bytes = Number(size || 0)
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(Number(durationMs || 0) / 1000))
  if (!seconds) return '—'
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes} 分 ${remainingSeconds} 秒`
}

function compactId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 9)}…${value.slice(-6)}` : value
}

function showNotice(message: string, tone: 'info' | 'success' | 'error' = 'info'): void {
  actionNotice.value = message
  noticeTone.value = tone
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    actionNotice.value = ''
    noticeTimer = null
  }, 3200)
}

function readError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}
</script>

<style scoped>
.download-center {
  --dc-accent: #ff5a12;
  --dc-accent-strong: #ed4b08;
  --dc-line: #e8edf4;
  --dc-text: #25324b;
  --dc-muted: #7f8ba1;
  position: relative;
  display: grid;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  grid-template-rows: auto auto auto minmax(0, 1fr) auto;
  overflow: hidden;
  border: 1px solid var(--dc-line);
  border-radius: 14px;
  background: #fff;
  color: var(--dc-text);
  box-shadow: 0 8px 24px rgba(23, 40, 72, 0.05);
}

.dc-summary {
  display: grid;
  min-height: 72px;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  align-items: center;
  border-bottom: 1px solid var(--dc-line);
  padding: 0 22px;
}

.dc-metric {
  display: flex;
  min-width: 0;
  gap: 9px;
  align-items: center;
  padding: 0 18px;
  border-right: 1px solid var(--dc-line);
  color: #526079;
  font-size: 13px;
}

.dc-metric:first-child { padding-left: 0; }
.dc-metric:last-child { border-right: 0; }
.dc-metric strong {
  color: #111827;
  font-size: 21px;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.03em;
}
.dc-metric small { color: #16a34a; font-size: 11px; font-weight: 700; }
.dc-metric .dc-metric__note--danger { color: #ef4444; }

.dc-metric__icon,
.dc-module__icon,
.dc-file-name__icon {
  display: inline-grid;
  flex: 0 0 auto;
  place-items: center;
}

.dc-metric__icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
}
.dc-metric__icon--orange { background: #fff0e8; color: #f97316; }
.dc-metric__icon--blue { background: #edf5ff; color: #3b82f6; }
.dc-metric__icon--green { background: #eaf9f0; color: #22a65a; }
.dc-metric__icon--purple { background: #f4efff; color: #8b5cf6; }
.dc-metric__icon--danger { background: #fff0f0; color: #ef4444; }

.dc-viewbar {
  --dc-toolbar-accent: #0d9488;
  --dc-toolbar-accent-strong: #0f766e;
  --dc-toolbar-accent-soft: #f0fdfa;
  --dc-toolbar-accent-border: #b7d4d2;
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 12px 22px 0;
}

.dc-viewbar p {
  margin: 0;
  overflow: hidden;
  color: var(--dc-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dc-view-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border: 1px solid #e4eaf2;
  border-radius: 10px;
  background: #f6f8fb;
}

.dc-view-tabs button {
  display: inline-flex;
  height: 34px;
  align-items: center;
  gap: 7px;
  border: 0;
  border-radius: 7px;
  padding: 0 13px;
  background: transparent;
  color: #637087;
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
  transition:
    background-color 160ms ease,
    box-shadow 160ms ease,
    color 160ms ease;
}

.dc-view-tabs button:hover:not(.active) {
  background: var(--dc-toolbar-accent-soft);
  color: var(--dc-toolbar-accent-strong);
}

.dc-view-tabs button.active {
  background: #fff;
  color: var(--dc-toolbar-accent-strong);
  box-shadow:
    inset 0 0 0 1px var(--dc-toolbar-accent-border),
    0 1px 4px rgba(15, 118, 110, 0.12);
}

.dc-view-tabs strong {
  min-width: 20px;
  border-radius: 10px;
  padding: 1px 6px;
  background: #eef1f6;
  color: #6b7280;
  font-size: 10px;
  text-align: center;
}

.dc-view-tabs button.active strong {
  background: var(--dc-toolbar-accent-soft);
  color: var(--dc-toolbar-accent-strong);
}

.dc-filters {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
  border-bottom: 1px solid var(--dc-line);
  padding: 12px 22px 14px;
}

.dc-field {
  display: grid;
  min-width: 0;
  gap: 6px;
  border: 0;
  margin: 0;
  padding: 0;
  color: #475569;
  font-size: 12px;
  font-weight: 700;
}

.dc-field span,
.dc-field legend { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-field--keyword,
.dc-field--date { grid-column: span 2; }
.dc-field small { color: #9aa4b5; font-size: 10px; font-weight: 500; }
.dc-control { position: relative; display: flex; min-width: 0; }
.dc-control input {
  width: 100%;
  height: 34px;
  border: 1px solid #dce3ec;
  border-radius: 7px;
  padding: 0 34px 0 10px;
  outline: none;
  color: #344054;
  font: inherit;
  font-weight: 500;
}
.dc-control input:focus { border-color: #ff9b6b; box-shadow: 0 0 0 3px rgba(255, 90, 18, 0.1); }
.dc-control--with-icon > :last-child { position: absolute; top: 9px; right: 10px; color: #9aa4b5; }

.dc-element-select,
.dc-date-picker { width: 100% !important; }

:deep(.dc-element-select .el-select__wrapper),
:deep(.dc-page-size-select .el-select__wrapper) {
  min-height: 34px;
  font-size: 12px;
  font-weight: 500;
}

:deep(.dc-element-select .el-select__placeholder),
:deep(.dc-element-select .el-select__selected-item),
:deep(.dc-element-select .el-select__input),
:deep(.dc-page-size-select .el-select__placeholder),
:deep(.dc-page-size-select .el-select__selected-item),
:deep(.dc-page-size-select .el-select__input),
:deep(.dc-date-picker .el-range-input),
:deep(.dc-date-picker .el-range-separator) {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

:global(.dc-select-popper .el-select-dropdown__item) {
  font-size: 12px;
  font-weight: 500;
}

:deep(.dc-date-picker.el-date-editor) {
  width: 100% !important;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.dc-filter-actions {
  position: relative;
  z-index: 1;
  display: grid;
  min-width: 0;
  grid-column: -4 / -1;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.dc-button {
  display: inline-flex;
  width: 100%;
  height: 34px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 7px;
  padding: 0 15px;
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.dc-button--secondary { border: 1px solid #dce3ec; background: #fff; color: #536078; }
.dc-button--secondary:hover:not(:disabled) {
  border-color: #b7d4d2;
  background: #f7fffd;
  color: #0f766e;
}
.dc-button:disabled { cursor: not-allowed; opacity: 0.58; }
.dc-refresh-icon--spinning { animation: dc-refresh-spin 0.8s linear infinite; }
@keyframes dc-refresh-spin { to { transform: rotate(360deg); } }
.dc-filter-actions .dc-button--primary {
  border: 1px solid #0d9488;
  background: #0d9488;
  color: #fff;
  box-shadow: 0 3px 8px rgba(13, 148, 136, 0.18);
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    box-shadow 160ms ease;
}
.dc-filter-actions .dc-button--primary:hover {
  border-color: #0f766e;
  background: #0f766e;
  box-shadow: 0 4px 10px rgba(15, 118, 110, 0.22);
}
.dc-filter-actions .dc-button--primary:focus-visible {
  outline: 3px solid rgba(13, 148, 136, 0.2);
  outline-offset: 2px;
}

.dc-feedback {
  position: sticky;
  z-index: 6;
  top: 10px;
  display: flex;
  min-width: 0;
  min-height: 46px;
  align-items: center;
  gap: 10px;
  margin: 10px 12px;
  border: 1px solid #fecaca;
  border-radius: 9px;
  padding: 9px 10px 9px 12px;
  background: #fff8f7;
  color: #b42318;
  box-shadow: 0 4px 12px rgba(180, 35, 24, 0.06);
  font-size: 12px;
}

.dc-feedback__icon {
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  place-items: center;
  border-radius: 7px;
  background: #fee4e2;
}

.dc-feedback__message {
  min-width: 0;
  flex: 1;
  line-height: 1.55;
}

.dc-feedback button {
  display: inline-flex;
  height: 30px;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  border: 1px solid #fda29b;
  border-radius: 7px;
  padding: 0 10px;
  background: #fff;
  color: inherit;
  cursor: pointer;
  font-weight: 700;
  transition: border-color 0.18s ease, background 0.18s ease;
}

.dc-feedback button:hover,
.dc-feedback button:focus-visible {
  border-color: #f04438;
  background: #fff1f0;
  outline: none;
}

.dc-table-shell { position: relative; min-width: 0; min-height: 0; overflow: auto; }
.dc-batchbar {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 9px;
  margin-left: auto;
  color: #667085;
  font-size: 11px;
}
.dc-batchbar label,
.dc-detail__file-actions label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: #475569;
  cursor: pointer;
  font-weight: 800;
  white-space: nowrap;
}
.dc-select-checkbox,
.dc-batchbar input,
.dc-detail__file-actions input {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  margin: 0;
  accent-color: var(--dc-accent);
  cursor: pointer;
}
.dc-batchbar__count { white-space: nowrap; }
.dc-batchbar__count strong { color: var(--dc-accent-strong); font-size: 13px; }
.dc-batchbar button {
  display: inline-flex;
  height: 32px;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border-radius: 7px;
  padding: 0 12px;
  cursor: pointer;
  font-size: 11px;
  font-weight: 800;
}
.dc-batchbar button:disabled { cursor: not-allowed; opacity: 0.45; }
.dc-batchbar__clear {
  border: 1px solid var(--dc-toolbar-accent-border);
  background: #fff;
  color: var(--dc-toolbar-accent-strong);
}
.dc-batchbar__clear:hover:not(:disabled) {
  background: var(--dc-toolbar-accent-soft);
}
.dc-batchbar__download {
  border: 1px solid var(--dc-toolbar-accent);
  background: var(--dc-toolbar-accent);
  color: #fff;
  box-shadow: 0 3px 8px rgba(13, 148, 136, 0.18);
}
.dc-batchbar__download:hover:not(:disabled) {
  border-color: var(--dc-toolbar-accent-strong);
  background: var(--dc-toolbar-accent-strong);
}
.dc-batchbar__delete {
  border: 1px solid #e5484d;
  background: #e5484d;
  color: #fff;
  box-shadow: 0 3px 8px rgba(229, 72, 77, 0.16);
}
.dc-batchbar__delete:hover:not(:disabled) {
  border-color: #c9343a;
  background: #c9343a;
}
.dc-batchbar button:focus-visible {
  outline: 3px solid rgba(13, 148, 136, 0.2);
  outline-offset: 2px;
}
.dc-table { width: 100%; min-width: 1310px; border-collapse: collapse; table-layout: fixed; }
.dc-table th {
  position: sticky;
  z-index: 2;
  top: 0;
  height: 42px;
  border-bottom: 1px solid var(--dc-line);
  padding: 0 12px;
  background: #f8fafc;
  color: #67748a;
  font-size: 11px;
  font-weight: 800;
  text-align: left;
}
.dc-table td {
  height: 55px;
  border-bottom: 1px solid #eef2f6;
  padding: 7px 12px;
  color: #4d5b72;
  font-size: 12px;
  vertical-align: middle;
}
.dc-table tbody tr:hover { background: #fffaf7; }
.dc-table th:nth-child(1) { width: 150px; }
.dc-table th:nth-child(2) { width: 150px; }
.dc-table th:nth-child(3) { width: 118px; }
.dc-table th:nth-child(4) { width: 116px; }
.dc-table th:nth-child(5) { width: 180px; }
.dc-table th:nth-child(6) { width: 104px; }
.dc-table th:nth-child(7) { width: 90px; }
.dc-table th:nth-child(8) { width: 145px; }
.dc-table th:nth-child(9) { width: 110px; }
.dc-table th.dc-owner-heading { width: 190px; }
.dc-table th.dc-action-heading { width: 92px; }
.download-center--admin .dc-table { min-width: 1400px; }
.download-center--admin .dc-table th.dc-action-heading { width: 158px; }

.dc-module,
.dc-file-name { display: flex; min-width: 0; align-items: center; gap: 8px; }
.dc-file-select-cell {
  display: grid;
  min-width: 0;
  grid-template-columns: 16px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
}
.dc-module span:last-child,
.dc-file-name span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-module__icon,
.dc-file-name__icon { width: 28px; height: 28px; border-radius: 7px; }
.dc-module__icon--purple { background: #f3efff; color: #7c5ce5; }
.dc-module__icon--blue { background: #eef6ff; color: #3b82f6; }
.dc-file-name__icon { background: #eef2f7; color: #64748b; }
.dc-file-name__icon--excel,
.dc-file-name__icon--csv { background: #e9f8ef; color: #1f9d55; }
.dc-file-name__icon--pdf { background: #fff0ef; color: #e84940; }
.dc-file-name__icon--image { background: #f4efff; color: #8b5cf6; }
.dc-file-name__icon--zip { background: #fff6e8; color: #d97706; }

.dc-task { display: grid; gap: 2px; min-width: 0; }
.dc-task strong,
.dc-task small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-task strong { color: #344054; font-size: 12px; }
.dc-task small { color: #98a2b3; font-size: 10px; font-weight: 500; }

.dc-status,
.dc-file-type {
  display: inline-flex;
  width: fit-content;
  align-items: center;
  gap: 5px;
  border-radius: 12px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}
.dc-status--success { background: #eaf9f0; color: #17884a; }
.dc-status--running { background: #eaf3ff; color: #2563eb; }
.dc-status--partial { background: #fff5df; color: #b56c00; }
.dc-status--failed { background: #fff0f0; color: #d9363e; }
.dc-status--interrupted { background: #eef1f5; color: #667085; }
.dc-file-type { background: #f1f4f8; color: #667085; }
.dc-file-type--excel,
.dc-file-type--csv { background: #e9f8ef; color: #17884a; }
.dc-file-type--pdf { background: #fff0ef; color: #d9363e; }
.dc-file-type--image { background: #f4efff; color: #7c5ce5; }
.dc-file-type--zip { background: #fff5df; color: #b56c00; }

.dc-message { overflow: hidden; max-width: 220px; text-overflow: ellipsis; white-space: nowrap; }
.dc-time { color: #667085; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dc-owner { min-width: 0; }
.dc-owner span {
  display: block;
  overflow: hidden;
  color: #475467;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dc-file-count {
  display: inline-grid;
  min-width: 24px;
  height: 24px;
  place-items: center;
  border-radius: 12px;
  background: #f4efff;
  color: #7c5ce5;
  font-weight: 800;
}
.dc-file-count.empty { background: #f2f4f7; color: #98a2b3; }

.dc-detail-button,
.dc-download-button,
.dc-delete-button,
.dc-detail__files button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #dce3ec;
  border-radius: 7px;
  padding: 6px 9px;
  background: #fff;
  color: #536078;
  cursor: pointer;
  font-size: 11px;
  font-weight: 800;
}
.dc-download-button { border-color: #ffd2bd; color: var(--dc-accent-strong); }
.dc-delete-button { border-color: #fecaca; color: #d9363e; }
.dc-delete-button:hover:not(:disabled) { background: #fff1f2; }
.dc-download-button:disabled,
.dc-delete-button:disabled { cursor: wait; opacity: 0.55; }
.dc-row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.dc-empty {
  height: 210px !important;
  color: #98a2b3 !important;
  text-align: center !important;
}
.dc-empty > * { display: block; margin: 5px auto; }
.dc-empty strong { color: #667085; font-size: 14px; }

.dc-loading {
  position: absolute;
  z-index: 5;
  inset: 42px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: rgba(255, 255, 255, 0.92);
  color: #667085;
}
.dc-loading__spinner {
  width: 18px;
  height: 18px;
  border: 2px solid #ffd5c2;
  border-top-color: var(--dc-accent);
  border-radius: 50%;
  animation: dc-spin 0.8s linear infinite;
}
@keyframes dc-spin { to { transform: rotate(360deg); } }

.dc-footer {
  display: flex;
  min-height: 50px;
  align-items: center;
  justify-content: space-between;
  border-top: 1px solid var(--dc-line);
  padding: 0 22px;
  color: #7a8699;
  font-size: 12px;
}
.dc-footer strong { color: #344054; }
.dc-pagination { display: flex; align-items: center; gap: 8px; }
.dc-page-size-select { width: 104px; }
.dc-pagination > button {
  display: inline-grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 1px solid #dce3ec;
  border-radius: 7px;
  background: #fff;
  color: #667085;
  cursor: pointer;
}
.dc-pagination > button:disabled { cursor: not-allowed; opacity: 0.4; }

:global(.dc-detail-overlay) {
  position: fixed !important;
  z-index: 2100 !important;
  inset: 0 !important;
  overflow: hidden;
}

:global(.dc-detail-overlay .el-overlay-dialog) {
  overflow: hidden;
  box-sizing: border-box;
  padding: 16px;
}

:global(.dc-detail-overlay .dc-detail-dialog) {
  display: grid;
  width: min(1120px, calc(100vw - 40px)) !important;
  height: min(760px, calc(100dvh - 32px));
  max-width: 1120px;
  max-height: calc(100dvh - 32px);
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  margin: 0;
  border-radius: 16px;
  box-shadow: 0 24px 72px rgba(24, 39, 70, 0.22);
}

:global(.dc-detail-dialog .el-dialog__header) {
  display: flex;
  min-height: 58px;
  align-items: center;
  border-bottom: 1px solid #e8edf4;
  box-sizing: border-box;
  margin: 0;
  padding: 0 22px;
}

:global(.dc-detail-dialog .el-dialog__title) {
  color: #25324b;
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.01em;
}

:global(.dc-detail-dialog .el-dialog__headerbtn) {
  top: 9px;
  right: 10px;
}

:global(.dc-detail-dialog .el-dialog__body) {
  min-height: 0;
  overflow: hidden;
  box-sizing: border-box;
  padding: 18px 20px 20px;
}

.dc-dialog-loading {
  display: grid;
  height: 100%;
  min-height: 240px;
  place-items: center;
  color: #98a2b3;
  text-align: center;
}

.dc-detail {
  display: grid;
  height: 100%;
  min-height: 0;
  grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr);
  gap: 16px;
  overflow: hidden;
}

.dc-detail__overview {
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-rows: auto auto minmax(0, 1fr);
  gap: 12px;
  overflow: hidden;
}

.dc-detail__hero {
  display: grid;
  min-width: 0;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  border: 1px solid #ffe0d1;
  border-radius: 12px;
  padding: 13px 14px;
  background: linear-gradient(135deg, #fff8f4 0%, #fffdfb 100%);
}

.dc-detail__hero-icon {
  display: inline-grid;
  width: 42px;
  height: 42px;
  place-items: center;
  border-radius: 11px;
  background: #ffeadf;
  color: var(--dc-accent-strong);
}

.dc-detail__hero > div {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.dc-detail__hero small,
.dc-detail__hero span:not(.dc-status) {
  overflow: hidden;
  color: #8b96a8;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dc-detail__hero strong {
  overflow: hidden;
  color: #25324b;
  font-size: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dc-detail__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  overflow: hidden;
  border: 1px solid #e8edf4;
  border-radius: 12px;
  margin: 0;
  background: #e8edf4;
}

.dc-detail__facts > div {
  display: grid;
  min-width: 0;
  gap: 3px;
  padding: 10px 12px;
  background: #fff;
}

.dc-detail__facts .dc-detail__fact--wide {
  grid-column: 1 / -1;
}

.dc-detail__facts dt {
  color: #98a2b3;
  font-size: 10px;
  font-weight: 700;
}

.dc-detail__facts dd {
  overflow: hidden;
  margin: 0;
  color: #344054;
  font-size: 12px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dc-detail__message,
.dc-detail__files {
  min-width: 0;
  min-height: 0;
  border: 1px solid #e8edf4;
  border-radius: 12px;
  background: #fff;
}

.dc-detail__message {
  overflow: auto;
  padding: 13px 14px;
  scrollbar-gutter: stable;
}

.dc-detail__message > header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dc-detail__message > header span {
  display: inline-grid;
  width: 26px;
  height: 26px;
  place-items: center;
  border-radius: 7px;
  background: #eef6ff;
  color: #3b82f6;
}

.dc-detail__message > header strong {
  color: #344054;
  font-size: 13px;
}

.dc-detail__message p {
  margin: 10px 0 0;
  color: #536078;
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
}

.dc-detail__technical {
  margin-top: 10px;
  border-top: 1px dashed #dce3ec;
  padding-top: 9px;
}

.dc-detail__technical summary {
  width: fit-content;
  color: #b45309;
  cursor: pointer;
  font-size: 11px;
  font-weight: 800;
}

.dc-detail__technical code {
  display: block;
  max-height: 110px;
  overflow: auto;
  margin-top: 8px;
  border-radius: 8px;
  padding: 9px;
  background: #fff7ed;
  color: #9a3412;
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.dc-detail__files {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  padding: 14px;
}

.dc-detail__files > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 2px 12px;
}

.dc-detail__files-title {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.dc-detail__files > header strong {
  color: #344054;
  font-size: 14px;
}

.dc-detail__files > header small {
  color: #98a2b3;
  font-size: 10px;
}

.dc-detail__files > header > span {
  display: inline-grid;
  min-width: 28px;
  height: 24px;
  place-items: center;
  border-radius: 12px;
  padding: 0 7px;
  background: #f4efff;
  color: #7c5ce5;
  font-size: 11px;
  font-weight: 800;
}

.dc-detail__file-actions {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.dc-detail__file-actions > span {
  color: #7c5ce5;
  font-size: 10px;
  font-weight: 800;
  white-space: nowrap;
}

.dc-detail__file-actions > button {
  height: 30px;
  border-color: #ffd2bd;
  padding: 0 9px;
  color: var(--dc-accent-strong);
  white-space: nowrap;
}

.dc-detail__file-actions > button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.dc-detail__empty {
  display: grid;
  min-height: 180px;
  place-items: center;
  padding: 24px;
  color: #98a2b3;
  text-align: center;
}

.dc-detail__file-list {
  display: grid;
  min-height: 0;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-rows: minmax(54px, auto);
  align-content: start;
  gap: 8px;
  overflow-y: auto;
  padding: 2px 4px 2px 2px;
  scrollbar-gutter: stable;
}

.dc-detail__file-list article {
  display: grid;
  min-width: 0;
  grid-template-columns: 16px 32px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  border: 1px solid #edf1f6;
  border-radius: 10px;
  padding: 8px;
  background: #fbfcfe;
}

.dc-detail__file-list article:hover {
  border-color: #ffd8c5;
  background: #fffaf7;
}

.dc-detail__file-icon {
  display: inline-grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 8px;
  background: #eef2f7;
  color: #64748b;
}

.dc-detail__file-icon--excel,
.dc-detail__file-icon--csv { background: #e9f8ef; color: #17884a; }
.dc-detail__file-icon--pdf { background: #fff0ef; color: #d9363e; }
.dc-detail__file-icon--image { background: #f4efff; color: #7c5ce5; }
.dc-detail__file-icon--zip { background: #fff5df; color: #b56c00; }

.dc-detail__file-list article > div {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.dc-detail__file-list article strong {
  overflow: hidden;
  color: #475569;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dc-detail__file-list article small {
  color: #98a2b3;
  font-size: 10px;
}

.dc-detail__file-list button {
  display: inline-flex;
  height: 30px;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: 1px solid #ffd2bd;
  border-radius: 7px;
  padding: 0 8px;
  background: #fff;
  color: var(--dc-accent-strong);
  cursor: pointer;
  font-size: 10px;
  font-weight: 800;
}

.dc-detail__file-list button:disabled {
  cursor: wait;
  opacity: 0.55;
}

.dc-delete-progress {
  position: absolute;
  z-index: 24;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(248, 250, 252, 0.72);
  backdrop-filter: blur(1.5px);
}

.dc-delete-progress__card {
  display: flex;
  min-width: 280px;
  align-items: center;
  gap: 13px;
  border: 1px solid #fecaca;
  border-radius: 13px;
  padding: 16px 20px;
  background: #fff;
  color: #991b1b;
  box-shadow: 0 18px 44px rgba(127, 29, 29, 0.2);
}

.dc-delete-progress__spinner {
  width: 24px;
  height: 24px;
  flex: 0 0 auto;
  border: 3px solid #fee2e2;
  border-top-color: #e5484d;
  border-radius: 50%;
  animation: dc-spin 0.8s linear infinite;
}

.dc-delete-progress__card > div,
.dc-toast__copy {
  display: grid;
  gap: 3px;
}

.dc-delete-progress__card strong { font-size: 14px; }
.dc-delete-progress__card span:last-child { color: #7f1d1d; font-size: 11px; }

.dc-delete-progress-enter-active,
.dc-delete-progress-leave-active { transition: opacity 0.16s ease; }
.dc-delete-progress-enter-from,
.dc-delete-progress-leave-to { opacity: 0; }

.dc-toast {
  position: absolute;
  z-index: 30;
  right: 24px;
  bottom: 70px;
  display: flex;
  min-width: 280px;
  max-width: 480px;
  align-items: center;
  gap: 11px;
  border: 1px solid #e0e6ef;
  border-radius: 12px;
  padding: 13px 16px;
  background: #fff;
  color: #475569;
  box-shadow: 0 16px 36px rgba(23, 40, 72, 0.2);
  font-size: 12px;
}
.dc-toast__icon {
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: #eef2f7;
}
.dc-toast__copy strong { font-size: 13px; }
.dc-toast--success {
  border-color: #86efac;
  background: #f0fdf4;
  color: #166534;
  box-shadow: 0 16px 36px rgba(22, 101, 52, 0.22);
}
.dc-toast--success .dc-toast__icon { background: #dcfce7; color: #15803d; }
.dc-toast--error {
  border-color: #fca5a5;
  background: #fff1f2;
  color: #b42318;
}
.dc-toast--error .dc-toast__icon { background: #fee2e2; }
.dc-toast-enter-active,
.dc-toast-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.dc-toast-enter-from,
.dc-toast-leave-to { opacity: 0; transform: translateY(6px); }

@media (prefers-reduced-motion: reduce) {
  .dc-delete-progress__spinner,
  .dc-refresh-icon--spinning { animation-duration: 1.8s; }
  .dc-delete-progress-enter-active,
  .dc-delete-progress-leave-active,
  .dc-toast-enter-active,
  .dc-toast-leave-active { transition: none; }
}

@media (max-width: 1500px) {
  .dc-filters { grid-template-columns: repeat(6, minmax(0, 1fr)); }
  .dc-filter-actions { grid-column: span 3; }
}

@media (max-width: 1000px) {
  .download-center { overflow: auto; grid-template-rows: auto; }
  .dc-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; padding: 14px; }
  .dc-metric { border-right: 0; padding: 0; }
  .dc-viewbar { align-items: flex-start; flex-direction: column; padding: 12px 14px 0; }
  .dc-viewbar p { white-space: normal; }
  .dc-batchbar { width: 100%; justify-content: flex-start; flex-wrap: wrap; margin-left: 0; }
  .dc-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 12px 14px 14px; }
  .dc-field--keyword,
  .dc-field--date { grid-column: 1 / -1; }
  .dc-filter-actions { grid-column: 1 / -1; }
  .dc-table-shell { min-height: 420px; }
  .dc-footer { padding: 0 14px; }
}

@media (max-width: 820px) {
  :global(.dc-detail-overlay .el-overlay-dialog) { padding: 8px; }
  :global(.dc-detail-overlay .dc-detail-dialog) {
    width: calc(100vw - 16px) !important;
    height: calc(100dvh - 16px);
    max-height: calc(100dvh - 16px);
  }
  :global(.dc-detail-dialog .el-dialog__body) { padding: 12px; }
  .dc-detail {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(240px, 1fr);
    overflow-y: auto;
    padding-right: 2px;
    scrollbar-gutter: stable;
  }
  .dc-detail__overview { overflow: visible; }
  .dc-detail__message { max-height: 150px; }
  .dc-detail__files {
    min-height: 0;
    grid-template-rows: auto auto;
    overflow: visible;
  }
  .dc-detail__file-list { overflow: visible; }
}

@media (max-width: 560px) {
  :global(.dc-detail-dialog .el-dialog__header) {
    min-height: 52px;
    padding: 0 16px;
  }
  .dc-detail__hero {
    grid-template-columns: 38px minmax(0, 1fr);
    padding: 11px;
  }
  .dc-detail__hero-icon { width: 38px; height: 38px; }
  .dc-detail__hero .dc-status { grid-column: 2; justify-self: start; }
  .dc-detail__facts { grid-template-columns: 1fr; }
  .dc-detail__facts .dc-detail__fact--wide { grid-column: auto; }
  .dc-detail__files > header { align-items: flex-start; flex-direction: column; }
  .dc-detail__file-actions { width: 100%; justify-content: flex-start; }
  .dc-detail__file-list { grid-template-columns: 1fr; }
}

@media (max-height: 720px) and (min-width: 821px) {
  :global(.dc-detail-overlay .el-overlay-dialog) { padding: 8px; }
  :global(.dc-detail-overlay .dc-detail-dialog) {
    height: calc(100dvh - 16px);
    max-height: calc(100dvh - 16px);
  }
  :global(.dc-detail-dialog .el-dialog__body) { padding: 12px 14px 14px; }
  .dc-detail { gap: 10px; }
  .dc-detail__overview { gap: 8px; }
  .dc-detail__hero { padding: 9px 11px; }
  .dc-detail__facts > div { padding: 7px 10px; }
  .dc-detail__message { padding: 10px 12px; }
  .dc-detail__files { padding: 10px; }
  .dc-detail__files > header { padding-bottom: 8px; }
  .dc-detail__file-list { grid-auto-rows: minmax(48px, auto); gap: 6px; }
  .dc-detail__file-list article { padding: 6px 7px; }
}
</style>
