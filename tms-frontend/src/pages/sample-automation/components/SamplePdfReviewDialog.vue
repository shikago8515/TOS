<template>
  <Teleport to="body">
    <transition name="spr-dialog-anim">
      <div v-if="open" class="spr-overlay" @mousedown.self="requestClose">
        <section
          ref="dialogRef"
          class="spr-dialog"
          role="dialog"
          tabindex="-1"
          aria-modal="true"
          aria-labelledby="sample-pdf-review-title"
        >
          <!-- 1. 沉浸式顶部 Header & 全局进度控制栏 -->
          <header class="spr-header">
            <div class="spr-header__branding">
              <div class="spr-header__icon-box">
                <AppIcon name="file-search" />
              </div>
              <div class="spr-header__titles">
                <div class="spr-header__title-row">
                  <h2 id="sample-pdf-review-title">PDF 识别结果核对与批次补全</h2>
                  <span class="spr-live-chip">
                    <span class="spr-live-dot" /> 自动解析就绪
                  </span>
                </div>
                <p class="spr-header__subtitle">
                  请补齐各设备批次 PODD DATE 与 Invoice Number，并核对明细箱数
                </p>
              </div>
            </div>

            <!-- 顶部中区：填报总进度条 -->
            <div class="spr-header__progress-wrap">
              <div class="spr-progress-info">
                <span class="spr-progress-label">批次完成度</span>
                <span class="spr-progress-value" :class="{ 'is-complete': completedBatchCount === batchCount }">
                  {{ completedBatchCount }} / {{ batchCount }} 批次
                </span>
              </div>
              <div class="spr-progress-bar">
                <div
                  class="spr-progress-fill"
                  :style="{ width: `${batchCount ? (completedBatchCount / batchCount) * 100 : 0}%` }"
                />
              </div>
            </div>

            <!-- 顶部右区：关闭按钮 -->
            <div class="spr-header__actions">
              <button
                class="spr-close-btn"
                type="button"
                :disabled="busy"
                aria-label="关闭"
                @click="requestClose"
              >
                <AppIcon name="x" />
              </button>
            </div>
          </header>

          <!-- 2. 工作视界导航 Tabs Toolbar (含新增视角 C: 5列标准预览) -->
          <div class="spr-view-nav">
            <div class="spr-view-tabs">
              <button
                class="spr-tab-btn"
                :class="{ 'is-active': activeView === 'batches' }"
                type="button"
                @click="activeView = 'batches'"
              >
                <AppIcon name="grid" />
                <span>1. 批次属性填报</span>
                <span
                  class="spr-tab-badge"
                  :class="{ 'is-done': completedBatchCount === batchCount }"
                >
                  {{ completedBatchCount }}/{{ batchCount }}
                </span>
              </button>

              <button
                class="spr-tab-btn"
                :class="{ 'is-active': activeView === 'rows' }"
                type="button"
                @click="activeView = 'rows'"
              >
                <AppIcon name="layers" />
                <span>2. PO 明细核对大表</span>
                <span class="spr-tab-badge spr-tab-badge--neutral">
                  {{ draftRows.length }} 行
                </span>
              </button>

              <button
                class="spr-tab-btn"
                :class="{ 'is-active': activeView === 'preview' }"
                type="button"
                @click="activeView = 'preview'"
              >
                <AppIcon name="database" />
                <span>3. Excel 5列结果预览</span>
                <span class="spr-tab-badge spr-tab-badge--neutral">
                  5 列
                </span>
              </button>
            </div>

            <div class="spr-quick-stats">
              <span class="spr-stat-item">
                <AppIcon name="files" /> PDF 文件 <b>{{ sources.length }}</b>
              </span>
              <span class="spr-stat-item">
                <AppIcon name="package" /> 设备批次 <b>{{ batchCount }}</b>
              </span>
              <span v-if="blockingCount" class="spr-stat-item spr-stat-item--error">
                <AppIcon name="alert-circle" /> 错误 <b>{{ blockingCount }}</b>
              </span>
            </div>
          </div>

          <!-- 3. 全局 Notice 卡片（仅在存在异常时呈现） -->
          <div v-if="blockingCount" class="spr-notice spr-notice--error">
            <AppIcon name="alert-circle" class="spr-notice__icon" />
            <div class="spr-notice__text">
              <strong>尚有 {{ blockingCount }} 行数据缺失或格式校验未通过</strong>
              <span>请修正高亮字段后继续提交确认。</span>
            </div>
          </div>

          <div v-else-if="cartonTotalMismatches.length" class="spr-notice spr-notice--error">
            <AppIcon name="alert-circle" class="spr-notice__icon" />
            <div class="spr-notice__text">
              <strong>箱数合计与原始 PDF Shipping Totals 不一致</strong>
              <div class="spr-mismatch-items">
                <span v-for="mismatch in cartonTotalMismatches" :key="mismatch.sourceId">
                  {{ mismatch.sourceFile }}：解析实际合计 {{ mismatch.actual }}，PDF 声明 {{ mismatch.expected }}。
                </span>
              </div>
            </div>
          </div>

          <div v-else-if="warningCount" class="spr-notice spr-notice--warning">
            <AppIcon name="info" class="spr-notice__icon" />
            <div class="spr-notice__text">
              <strong>智能识别注意提示</strong>
              <span>检测到 {{ warningCount }} 条注意提醒，请在明细大表中核对。</span>
            </div>
          </div>

          <!-- 4. 动态工作区 Body (平滑视角切换动画 Transition) -->
          <div class="spr-body">
            <transition name="spr-view-slide" mode="out-in">
              <div :key="activeView" class="spr-view-wrapper">
                <!-- 视界 A：批次属性填报 (Batch Cards Matrix Console) -->
                <div v-if="activeView === 'batches'" class="spr-view-pane spr-batches-pane">
                  <!-- 批量操作控制栏 Bulk Action Bar -->
                  <div class="spr-bulk-bar">
                    <div class="spr-bulk-bar__left">
                      <label class="spr-checkbox-label">
                        <input
                          type="checkbox"
                          class="spr-checkbox-input"
                          :checked="isAllBatchesSelected"
                          @change="toggleSelectAllBatches"
                        />
                        <span class="spr-checkbox-text">全选批次 (已选 {{ selectedEquipmentIds.length }}/{{ batchDrafts.length }})</span>
                      </label>
                    </div>

                    <div class="spr-bulk-bar__right">
                      <div class="spr-bulk-input-group">
                        <el-date-picker
                          v-model="bulkPoddDate"
                          type="date"
                          value-format="YYYY-MM-DD"
                          placeholder="批量选择 PODD DATE"
                          size="default"
                          class="spr-el-datepicker spr-el-datepicker--sm"
                          popper-class="spr-datepicker-popper"
                        />
                        <button
                          class="spr-bulk-btn"
                          type="button"
                          :disabled="!bulkPoddDate || selectedEquipmentIds.length === 0"
                          @click="applyBulkBatchField('poddDate')"
                        >
                          批量设置日期 ({{ selectedEquipmentIds.length }})
                        </button>
                      </div>

                      <div class="spr-bulk-input-group">
                        <div class="spr-input-box spr-input-box--sm">
                          <AppIcon name="file-search" class="spr-input-icon" />
                          <input
                            v-model="bulkInvoiceNumber"
                            type="text"
                            class="spr-input-control"
                            placeholder="批量输入 inv number"
                          />
                        </div>
                        <button
                          class="spr-bulk-btn"
                          type="button"
                          :disabled="!bulkInvoiceNumber || selectedEquipmentIds.length === 0"
                          @click="applyBulkBatchField('invoiceNumber')"
                        >
                          批量设置发票号 ({{ selectedEquipmentIds.length }})
                        </button>
                      </div>
                    </div>
                  </div>

                  <!-- 批次卡片网格 -->
                  <div class="spr-batch-cards-grid">
                    <div
                      v-for="batch in batchDrafts"
                      :key="batch.changeEquipmentId"
                      class="spr-batch-card-item"
                      :class="{
                        'is-complete': !hasBatchCardError(batch.changeEquipmentId) && batch.poddDate && batch.invoiceNumber,
                        'is-selected': selectedEquipmentIds.includes(batch.changeEquipmentId)
                      }"
                    >
                      <!-- 卡片头部 -->
                      <div class="spr-card-item__head">
                        <div class="spr-card-item__id">
                          <label class="spr-card-select-wrap" @click.stop>
                            <input
                              type="checkbox"
                              class="spr-checkbox-input"
                              :checked="selectedEquipmentIds.includes(batch.changeEquipmentId)"
                              @change="toggleSelectBatch(batch.changeEquipmentId)"
                            />
                          </label>
                          <div class="spr-id-meta">
                            <span class="spr-card-item__label">CHANGE ID</span>
                            <strong>{{ batch.changeEquipmentId }}</strong>
                          </div>
                        </div>

                        <span
                          class="spr-card-item__status"
                          :class="{ 'is-done': !hasBatchCardError(batch.changeEquipmentId) && batch.poddDate && batch.invoiceNumber }"
                        >
                          <AppIcon :name="(!hasBatchCardError(batch.changeEquipmentId) && batch.poddDate && batch.invoiceNumber) ? 'check-circle' : 'clock'" />
                          {{ (!hasBatchCardError(batch.changeEquipmentId) && batch.poddDate && batch.invoiceNumber) ? '已填充' : '待补全' }}
                        </span>
                      </div>

                      <!-- 卡片元信息 -->
                      <div class="spr-card-item__meta">
                        <span><AppIcon name="layers" /> 包含 <b>{{ batch.rowCount }}</b> 行 PO 明细</span>
                        <small :title="batch.sourceFiles.join('、')">
                          来源: {{ batch.sourceFiles.join('、') }}
                        </small>
                      </div>

                      <!-- 卡片表单区域 -->
                      <div class="spr-card-item__form">
                        <div class="spr-field-group">
                          <label class="spr-field-label">
                            <span>PODD DATE</span>
                            <small v-if="batchIssue(batch.changeEquipmentId, 'poddDate')" class="spr-field-error">
                              {{ batchIssue(batch.changeEquipmentId, 'poddDate') }}
                            </small>
                          </label>
                          <!-- 使用开源 Element Plus 日期选择器组件 -->
                          <el-date-picker
                            :model-value="batch.poddDate"
                            type="date"
                            value-format="YYYY-MM-DD"
                            placeholder="选择 PODD DATE"
                            size="default"
                            class="spr-el-datepicker"
                            popper-class="spr-datepicker-popper"
                            :class="{ 'has-error': batchIssue(batch.changeEquipmentId, 'poddDate') }"
                            @update:model-value="(val: string | null) => updateBatchFieldDirect(batch.changeEquipmentId, 'poddDate', val || '')"
                            @change="(val: string | null) => updateBatchFieldDirect(batch.changeEquipmentId, 'poddDate', val || '')"
                          />
                        </div>

                        <div class="spr-field-group">
                          <label class="spr-field-label">
                            <span>Invoice Number</span>
                            <small v-if="batchIssue(batch.changeEquipmentId, 'invoiceNumber')" class="spr-field-error">
                              {{ batchIssue(batch.changeEquipmentId, 'invoiceNumber') }}
                            </small>
                          </label>
                          <div class="spr-input-box" :class="{ 'has-error': batchIssue(batch.changeEquipmentId, 'invoiceNumber') }">
                            <AppIcon name="file-search" class="spr-input-icon" />
                            <input
                              class="spr-input-control"
                              type="text"
                              maxlength="100"
                              autocomplete="off"
                              placeholder="请输入 inv number"
                              :value="batch.invoiceNumber"
                              :aria-label="`批次 ${batch.changeEquipmentId} inv number`"
                              @input="updateBatchField(batch.changeEquipmentId, 'invoiceNumber', $event)"
                            />
                          </div>
                        </div>
                      </div>

                      <!-- 卡片底部联动控制 -->
                      <div class="spr-card-item__foot">
                        <button
                          class="spr-link-action"
                          type="button"
                          @click="focusBatchRows(batch.changeEquipmentId)"
                        >
                          <span>查看该批次 <b>{{ batch.rowCount }}</b> 行 PO 明细</span>
                          <AppIcon name="arrow-right" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- 视界 B：PO 明细核对大表 (PO Detail Review Table) -->
                <div v-else-if="activeView === 'rows'" class="spr-view-pane spr-rows-pane">
                  <!-- 快捷搜索与过滤器 Toolbar -->
                  <div class="spr-toolbar">
                    <div class="spr-search-box">
                      <AppIcon name="globe-search" class="spr-search-icon" />
                      <input
                        v-model="searchQuery"
                        type="text"
                        class="spr-search-input"
                        placeholder="搜索 Purchase Order、设备 ID 或 PDF 文件名..."
                      />
                      <button v-if="searchQuery" class="spr-clear-search" type="button" @click="searchQuery = ''">
                        <AppIcon name="x" />
                      </button>
                    </div>

                    <div class="spr-filter-pills">
                      <button
                        class="spr-pill-btn"
                        :class="{ 'is-selected': filterSeverity === 'all' }"
                        type="button"
                        @click="filterSeverity = 'all'"
                      >
                        全部明细 ({{ draftRows.length }})
                      </button>
                      <button
                        class="spr-pill-btn spr-pill-btn--error"
                        :class="{ 'is-selected': filterSeverity === 'error' }"
                        type="button"
                        @click="filterSeverity = 'error'"
                      >
                        <AppIcon name="alert-circle" />
                        校验错误 ({{ blockingCount }})
                      </button>
                      <button
                        class="spr-pill-btn spr-pill-btn--warning"
                        :class="{ 'is-selected': filterSeverity === 'warning' }"
                        type="button"
                        @click="filterSeverity = 'warning'"
                      >
                        <AppIcon name="info" />
                        注意提示 ({{ warningCount }})
                      </button>
                    </div>

                    <div v-if="selectedBatchId" class="spr-active-batch-tag">
                      <span>当前聚焦批次: <b>{{ selectedBatchId }}</b></span>
                      <button type="button" class="spr-tag-close" @click="clearBatchFilter">
                        <AppIcon name="x" />
                      </button>
                    </div>
                  </div>

                  <!-- 明细数据表格 -->
                  <div class="spr-table-frame">
                    <table class="spr-datatable">
                      <thead>
                        <tr>
                          <th class="col-seq">序号</th>
                          <th class="col-source">来源 PDF 文档</th>
                          <th class="col-po">Purchase Order (PO)</th>
                          <th class="col-equipment">Change Equipment ID</th>
                          <th class="col-carton">No. of Carton (箱数)</th>
                        </tr>
                      </thead>
                      <tbody>
                        <template v-for="(row, rowIndex) in filteredRows" :key="row.rowId">
                          <tr
                            class="spr-table-row"
                            :class="{
                              'is-batch-start': isBatchStart(row),
                              'is-error-row': rowHasError(row),
                              'is-focused-batch': selectedBatchId && row.changeEquipmentId === selectedBatchId
                            }"
                          >
                            <td class="col-seq cell-seq">
                              <span>{{ (rowIndex + 1).toString().padStart(2, '0') }}</span>
                            </td>

                            <td class="col-source">
                              <div class="spr-source-badge-wrap">
                                <span class="spr-source-tag">PDF {{ sourceIndex(row.sourceId) }}</span>
                                <div class="spr-source-meta">
                                  <strong :title="row.sourceFile">{{ row.sourceFile }}</strong>
                                  <small>第 {{ row.sourcePage }} 页</small>
                                </div>
                              </div>
                            </td>

                            <td class="col-po">
                              <div class="spr-cell-input-box" :class="{ 'has-error': fieldHasError(row, 'purchaseOrder') }">
                                <input
                                  class="spr-cell-input"
                                  :value="row.purchaseOrder"
                                  inputmode="numeric"
                                  maxlength="10"
                                  aria-label="Purchase Order"
                                  placeholder="请输入 10 位 PO"
                                  @input="updateRow(getRawRowIndex(row.rowId), 'purchaseOrder', $event)"
                                />
                              </div>
                            </td>

                            <td class="col-equipment">
                              <div class="spr-equipment-pill" :class="{ 'is-empty': !row.changeEquipmentId }">
                                <span class="spr-equipment-rail" />
                                <div class="spr-equipment-copy">
                                  <small>{{ isBatchStart(row) ? '✨ 新批次起点' : '继承上批' }}</small>
                                  <strong>{{ row.changeEquipmentId || '待确定' }}</strong>
                                </div>
                              </div>
                            </td>

                            <td class="col-carton">
                              <div class="spr-carton-group">
                                <div class="spr-cell-input-box" :class="{ 'has-error': fieldHasError(row, 'noOfCarton') }">
                                  <input
                                    class="spr-cell-input spr-cell-input--carton"
                                    :value="row.noOfCarton"
                                    inputmode="numeric"
                                    aria-label="No. of Carton"
                                    placeholder="空白 = 沿用"
                                    @input="updateRow(getRawRowIndex(row.rowId), 'noOfCarton', $event)"
                                  />
                                </div>
                                <span v-if="isBatchStart(row)" class="spr-batch-flag-chip">
                                  <AppIcon name="zap" /> 批次起点
                                </span>
                              </div>
                            </td>
                          </tr>

                          <!-- 异常提示折叠行 -->
                          <tr v-if="row.issues.length" class="spr-issues-subrow">
                            <td />
                            <td colspan="4">
                              <div class="spr-inline-issues">
                                <span
                                  v-for="issueItem in row.issues"
                                  :key="`${row.rowId}-${issueItem.code}`"
                                  :class="`spr-issue-chip spr-issue-chip--${issueItem.severity}`"
                                >
                                  <AppIcon :name="issueItem.severity === 'error' ? 'alert-circle' : 'info'" />
                                  {{ issueItem.message }}
                                </span>
                              </div>
                            </td>
                          </tr>
                        </template>

                        <tr v-if="filteredRows.length === 0" class="spr-empty-row">
                          <td colspan="5">
                            <div class="spr-empty-placeholder">
                              <AppIcon name="file-search" />
                              <p>没有找到符合条件的 PO 明细记录</p>
                            </div>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <!-- 视界 C：Excel 5 列标准结果预览 Console (Strictly 5 Columns & Editable) -->
                <div v-else-if="activeView === 'preview'" class="spr-view-pane spr-preview-pane">
                  <div class="spr-preview-header">
                    <div class="spr-preview-title-box">
                      <div class="spr-excel-badge-icon">
                        <AppIcon name="database" />
                      </div>
                      <div class="spr-preview-title-copy">
                        <h3>Excel 5 列标准数据表 (支持直接编辑)</h3>
                        <p>可直接在此表格内修改任一单元格数值，确认提交后将按此 5 列结构自动导出并传给后端</p>
                      </div>
                    </div>

                    <div class="spr-preview-meta-stats">
                      <span>包含 <b>{{ draftRows.length }}</b> 行 PO 明细</span>
                      <span>共 <b>{{ batchCount }}</b> 个设备批次</span>
                    </div>
                  </div>

                  <!-- 5 列 Excel 标准可编辑预览表格 -->
                  <div class="spr-excel-frame">
                    <table class="spr-excel-table">
                      <thead>
                        <tr>
                          <th class="excel-th excel-th--eq">change equipment ID</th>
                          <th class="excel-th excel-th--po">PO NUMBER</th>
                          <th class="excel-th excel-th--carton">cartons</th>
                          <th class="excel-th excel-th--date">PODD DATE</th>
                          <th class="excel-th excel-th--inv">inv number</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr
                          v-for="(row, idx) in draftRows"
                          :key="`excel-${row.rowId || idx}`"
                          class="spr-excel-row"
                        >
                          <!-- 1. change equipment ID -->
                          <td class="excel-td excel-td--eq">
                            <input
                              class="excel-cell-input excel-cell-input--eq"
                              :value="row.changeEquipmentId"
                              placeholder="设备 ID"
                              @input="updateRowField(getRawRowIndex(row.rowId), 'changeEquipmentId', $event)"
                            />
                          </td>

                          <!-- 2. PO NUMBER -->
                          <td class="excel-td excel-td--po" :class="{ 'has-error': fieldHasError(row, 'purchaseOrder') }">
                            <input
                              class="excel-cell-input"
                              :value="row.purchaseOrder"
                              inputmode="numeric"
                              maxlength="10"
                              placeholder="10 位 PO"
                              @input="updateRowField(getRawRowIndex(row.rowId), 'purchaseOrder', $event)"
                            />
                          </td>

                          <!-- 3. cartons -->
                          <td class="excel-td excel-td--carton" :class="{ 'has-error': fieldHasError(row, 'noOfCarton') }">
                            <input
                              class="excel-cell-input"
                              :value="row.noOfCarton"
                              inputmode="numeric"
                              placeholder="箱数"
                              @input="updateRowField(getRawRowIndex(row.rowId), 'noOfCarton', $event)"
                            />
                          </td>

                          <!-- 4. PODD DATE (标准输入框，不使用日期选择器组件) -->
                          <td class="excel-td excel-td--date" :class="{ 'has-error': batchIssue(row.changeEquipmentId, 'poddDate') }">
                            <input
                              class="excel-cell-input"
                              :value="getRowPoddDate(row)"
                              placeholder="YYYY-MM-DD"
                              @input="updateBatchFieldDirect(row.changeEquipmentId, 'poddDate', ($event.target as HTMLInputElement).value)"
                            />
                          </td>

                          <!-- 5. inv number (标准输入框) -->
                          <td class="excel-td excel-td--inv" :class="{ 'has-error': batchIssue(row.changeEquipmentId, 'invoiceNumber') }">
                            <input
                              class="excel-cell-input"
                              :value="getRowInvoiceNumber(row)"
                              placeholder="请输入 inv number"
                              @input="updateBatchFieldDirect(row.changeEquipmentId, 'invoiceNumber', ($event.target as HTMLInputElement).value)"
                            />
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </transition>
          </div>

          <!-- 5. 底部 Footer 确认与操作 Toolbar -->
          <footer class="spr-footer">
            <div class="spr-footer__status">
              <div class="spr-footer__status-icon">
                <AppIcon name="database" />
              </div>
              <div class="spr-footer__status-copy">
                <strong>数据校验与存档</strong>
                <span>确认后将自动生成标准的 5 列 Excel 并触发后端自动化任务处理。</span>
              </div>
            </div>

            <div class="spr-footer__actions">
              <button
                class="spr-action-btn spr-action-btn--ghost"
                type="button"
                :disabled="busy"
                @click="requestClose"
              >
                取消
              </button>
              <button
                class="spr-action-btn spr-action-btn--primary"
                type="button"
                :disabled="busy || !canConfirm"
                @click="handleConfirmClick"
              >
                <AppIcon
                  :name="busy ? 'loader' : (activeView === 'preview' ? 'play-circle' : 'arrow-right')"
                  :class="{ 'spr-spin': busy }"
                />
                <span>{{ busy ? busyLabel : (activeView === 'preview' ? '确认提交并开始自动化' : '确认并预览 5 列结果') }}</span>
              </button>
            </div>
          </footer>
        </section>
      </div>
    </transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import {
  clearSamplePdfReviewDraft,
  collectSamplePdfBatchDrafts,
  findSamplePdfCartonTotalMismatches,
  findSamplePdfBatchFieldIssues,
  hasBlockingSamplePdfIssues,
  loadSamplePdfReviewDraft,
  recalculateSamplePdfRows,
  saveSamplePdfReviewDraft,
  updateSamplePdfBatchField,
  type SamplePdfBatchField,
  type SamplePdfSourceSummary,
  type SamplePdfSummaryRow,
} from '../sampleAutomationPdfApi'

const props = withDefaults(defineProps<{
  open: boolean
  rows: SamplePdfSummaryRow[]
  sources: SamplePdfSourceSummary[]
  resetToken?: number
  busy?: boolean
  busyLabel?: string
}>(), {
  resetToken: 0,
  busy: false,
  busyLabel: '正在存档并执行...',
})

const emit = defineEmits<{
  close: []
  confirm: [rows: SamplePdfSummaryRow[]]
}>()

const dialogRef = ref<HTMLElement | null>(null)

/* 草稿状态管理 */
const initialDraft = loadSamplePdfReviewDraft()
const draftRows = ref<SamplePdfSummaryRow[]>([])

/* 视界与筛选控制状态 */
const activeView = ref<'batches' | 'rows' | 'preview'>('batches')
const searchQuery = ref('')
const filterSeverity = ref<'all' | 'error' | 'warning'>('all')
const selectedBatchId = ref<string>('')

/* 批量勾选与修改状态 */
const selectedEquipmentIds = ref<string[]>([])
const bulkPoddDate = ref('')
const bulkInvoiceNumber = ref('')

const batchCount = computed(() => new Set(
  draftRows.value.map((row) => row.changeEquipmentId).filter(Boolean),
).size)
const batchDrafts = computed(() => collectSamplePdfBatchDrafts(draftRows.value))
const batchFieldIssues = computed(() => findSamplePdfBatchFieldIssues(draftRows.value))
const batchErrorCount = computed(() => new Set(
  batchFieldIssues.value.map((item) => item.changeEquipmentId),
).size)
const completedBatchCount = computed(() => Math.max(0, batchCount.value - batchErrorCount.value))
const blockingCount = computed(() => draftRows.value.filter(rowHasError).length)
const warningCount = computed(() => draftRows.value.reduce(
  (count, row) => count + row.issues.filter((item) => item.severity === 'warning').length,
  0,
))
const cartonTotalMismatches = computed(() => findSamplePdfCartonTotalMismatches(
  draftRows.value,
  props.sources || [],
))
const canConfirm = computed(() => (
  !hasBlockingSamplePdfIssues(draftRows.value)
  && cartonTotalMismatches.value.length === 0
  && batchFieldIssues.value.length === 0
))

const isAllBatchesSelected = computed(() => (
  batchDrafts.value.length > 0 && selectedEquipmentIds.value.length === batchDrafts.value.length
))

/* 根据筛选过滤后的行列表 */
const filteredRows = computed(() => {
  return draftRows.value.filter((row) => {
    if (selectedBatchId.value && row.changeEquipmentId !== selectedBatchId.value) {
      return false
    }
    if (filterSeverity.value === 'error' && !rowHasError(row)) {
      return false
    }
    if (filterSeverity.value === 'warning') {
      const hasWarn = row.issues.some((i) => i.severity === 'warning')
      if (!hasWarn) return false
    }
    if (searchQuery.value.trim()) {
      const q = searchQuery.value.trim().toLowerCase()
      const matchPo = (row.purchaseOrder || '').toLowerCase().includes(q)
      const matchEq = (row.changeEquipmentId || '').toLowerCase().includes(q)
      const matchFile = (row.sourceFile || '').toLowerCase().includes(q)
      return matchPo || matchEq || matchFile
    }
    return true
  })
})

// 优先加载草稿（如果未触发新的识别 Token）
if (initialDraft && initialDraft.rows.length > 0 && (initialDraft.resetToken === props.resetToken || !props.resetToken)) {
  draftRows.value = recalculateSamplePdfRows(initialDraft.rows)
  activeView.value = initialDraft.activeView || 'batches'
  selectedEquipmentIds.value = initialDraft.selectedEquipmentIds || []
  bulkPoddDate.value = initialDraft.bulkPoddDate || ''
  bulkInvoiceNumber.value = initialDraft.bulkInvoiceNumber || ''
} else {
  draftRows.value = recalculateSamplePdfRows(props.rows.map((row) => ({
    ...row,
    issues: row.issues.map((item) => ({ ...item })),
  })))
}

function persistCurrentDraft(): void {
  if (!draftRows.value.length) return
  saveSamplePdfReviewDraft({
    resetToken: props.resetToken || 0,
    rows: draftRows.value,
    sources: props.sources,
    activeView: activeView.value,
    selectedEquipmentIds: selectedEquipmentIds.value,
    bulkPoddDate: bulkPoddDate.value,
    bulkInvoiceNumber: bulkInvoiceNumber.value,
  })
}

// 当上传新的 PDF 识别（resetToken 变化）时，重置草稿
watch(() => props.resetToken, (newToken) => {
  if (newToken > 0) {
    clearSamplePdfReviewDraft()
    draftRows.value = recalculateSamplePdfRows(props.rows.map((row) => ({
      ...row,
      issues: row.issues.map((item) => ({ ...item })),
    })))
    activeView.value = 'batches'
    selectedEquipmentIds.value = []
    bulkPoddDate.value = ''
    bulkInvoiceNumber.value = ''
    persistCurrentDraft()
  }
})

watch(() => props.open, (open) => {
  if (!open) return
  void nextTick(() => dialogRef.value?.focus())
  const draft = loadSamplePdfReviewDraft()
  if (draft && draft.rows.length > 0 && (draft.resetToken === props.resetToken || !props.resetToken)) {
    draftRows.value = recalculateSamplePdfRows(draft.rows)
    activeView.value = draft.activeView || 'batches'
    selectedEquipmentIds.value = draft.selectedEquipmentIds || []
    bulkPoddDate.value = draft.bulkPoddDate || ''
    bulkInvoiceNumber.value = draft.bulkInvoiceNumber || ''
  } else if (!draftRows.value.length && props.rows.length > 0) {
    draftRows.value = recalculateSamplePdfRows(props.rows.map((row) => ({
      ...row,
      issues: row.issues.map((item) => ({ ...item })),
    })))
  }
})

watch(
  [draftRows, activeView, selectedEquipmentIds, bulkPoddDate, bulkInvoiceNumber],
  () => {
    persistCurrentDraft()
  },
  { deep: true },
)

onMounted(() => document.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => document.removeEventListener('keydown', handleKeydown))

function toggleSelectAllBatches(): void {
  if (isAllBatchesSelected.value) {
    selectedEquipmentIds.value = []
  } else {
    selectedEquipmentIds.value = batchDrafts.value.map((b) => b.changeEquipmentId)
  }
}

function toggleSelectBatch(changeEquipmentId: string): void {
  const idx = selectedEquipmentIds.value.indexOf(changeEquipmentId)
  if (idx >= 0) {
    selectedEquipmentIds.value.splice(idx, 1)
  } else {
    selectedEquipmentIds.value.push(changeEquipmentId)
  }
}

function applyBulkBatchField(field: SamplePdfBatchField): void {
  const val = field === 'poddDate' ? bulkPoddDate.value : bulkInvoiceNumber.value
  if (!val || selectedEquipmentIds.value.length === 0) return
  let rows = draftRows.value
  selectedEquipmentIds.value.forEach((changeEquipmentId) => {
    rows = updateSamplePdfBatchField(rows, changeEquipmentId, field, val)
  })
  draftRows.value = rows
}

function updateBatchFieldDirect(
  changeEquipmentId: string,
  field: SamplePdfBatchField,
  value: string,
): void {
  draftRows.value = updateSamplePdfBatchField(
    draftRows.value,
    changeEquipmentId,
    field,
    value || '',
  )
}

function getRowPoddDate(row: SamplePdfSummaryRow): string {
  if (row.poddDate) return row.poddDate
  const batch = batchDrafts.value.find((b) => b.changeEquipmentId === row.changeEquipmentId)
  return batch?.poddDate || ''
}

function getRowInvoiceNumber(row: SamplePdfSummaryRow): string {
  if (row.invoiceNumber) return row.invoiceNumber
  const batch = batchDrafts.value.find((b) => b.changeEquipmentId === row.changeEquipmentId)
  return batch?.invoiceNumber || ''
}

function getRawRowIndex(rowId: string): number {
  return draftRows.value.findIndex((r) => r.rowId === rowId)
}

function updateRowField(index: number, field: keyof SamplePdfSummaryRow, event: Event): void {
  if (index < 0) return
  const target = event.target as HTMLInputElement
  const value = target.value
  const rows = draftRows.value.map((row, rowIndex) => rowIndex === index
    ? { ...row, [field]: value, issues: row.issues.map((item) => ({ ...item })) }
    : { ...row, issues: row.issues.map((item) => ({ ...item })) })
  draftRows.value = recalculateSamplePdfRows(rows)
}

function updateRow(index: number, field: 'purchaseOrder' | 'noOfCarton', event: Event): void {
  if (index < 0) return
  const target = event.target as HTMLInputElement
  const rows = draftRows.value.map((row, rowIndex) => rowIndex === index
    ? { ...row, [field]: target.value, issues: row.issues.map((item) => ({ ...item })) }
    : { ...row, issues: row.issues.map((item) => ({ ...item })) })
  draftRows.value = recalculateSamplePdfRows(rows)
}

function updateBatchField(
  changeEquipmentId: string,
  field: SamplePdfBatchField,
  event: Event,
): void {
  const target = event.target as HTMLInputElement
  draftRows.value = updateSamplePdfBatchField(
    draftRows.value,
    changeEquipmentId,
    field,
    target.value,
  )
}

function batchIssue(changeEquipmentId: string, field: SamplePdfBatchField): string {
  return batchFieldIssues.value.find((item) => (
    item.changeEquipmentId === changeEquipmentId && item.field === field
  ))?.message || ''
}

function hasBatchCardError(changeEquipmentId: string): boolean {
  return batchFieldIssues.value.some((item) => item.changeEquipmentId === changeEquipmentId)
}

function focusBatchRows(changeEquipmentId: string): void {
  selectedBatchId.value = changeEquipmentId
  activeView.value = 'rows'
}

function clearBatchFilter(): void {
  selectedBatchId.value = ''
}

function requestClose(): void {
  if (!props.busy) emit('close')
}

function handleConfirmClick(): void {
  if (props.busy || !canConfirm.value) return
  if (activeView.value !== 'preview') {
    activeView.value = 'preview'
  } else {
    confirmRows()
  }
}

function confirmRows(): void {
  if (props.busy || !canConfirm.value) return
  clearSamplePdfReviewDraft()
  emit('confirm', draftRows.value.map((row) => ({
    ...row,
    issues: row.issues.map((item) => ({ ...item })),
  })))
}

function isBatchStart(row: SamplePdfSummaryRow): boolean {
  return Boolean(String(row.noOfCarton || '').trim())
}

function rowHasError(row: SamplePdfSummaryRow): boolean {
  return row.issues.some((item) => item.severity === 'error')
}

function fieldHasError(row: SamplePdfSummaryRow, field: string): boolean {
  return row.issues.some((item) => item.severity === 'error' && item.field === field)
}

function sourceIndex(sourceId: string): number {
  const index = props.sources.findIndex((source) => source.sourceId === sourceId)
  return index >= 0 ? index + 1 : 0
}

function handleKeydown(event: KeyboardEvent): void {
  if (props.open && event.key === 'Escape') requestClose()
}
</script>

<style scoped lang="scss">
/* ==========================================================================
   SamplePdfReviewDialog Modern Styles
   Theme: Tech Sky Blue (#0284c7 / #075dcc) & Emerald Green (#10b981)
   No purple colors used. Top-tier industry design with micro-animations.
   ========================================================================== */

.spr-overlay {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(15, 23, 42, 0.58);
  backdrop-filter: blur(8px);
}

.spr-dialog {
  width: min(1140px, calc(100vw - 48px));
  height: min(840px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #e2e8f0;
  border-radius: 16px;
  background: #f8fafc;
  color: #0f172a;
  box-shadow: 0 25px 50px -12px rgba(15, 23, 42, 0.25), 0 0 0 1px rgba(255, 255, 255, 0.8) inset;
  outline: none;
}

/* 进出场动画 Transitions */
.spr-dialog-anim-enter-active,
.spr-dialog-anim-leave-active {
  transition: opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1);

  .spr-dialog {
    transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1);
  }
}

.spr-dialog-anim-enter-from,
.spr-dialog-anim-leave-to {
  opacity: 0;

  .spr-dialog {
    transform: scale(0.96) translateY(10px);
  }
}

/* 视界平滑滑动切换动画 (Slide Transitions for Views) */
.spr-view-wrapper {
  height: 100%;
}

.spr-view-slide-enter-active,
.spr-view-slide-leave-active {
  transition: opacity 0.25s cubic-bezier(0.16, 1, 0.3, 1), transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}

.spr-view-slide-enter-from {
  opacity: 0;
  transform: translateX(20px);
}

.spr-view-slide-leave-to {
  opacity: 0;
  transform: translateX(-20px);
}

/* 1. 沉浸式顶部 Header */
.spr-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 16px 24px;
  border-bottom: 1px solid #e2e8f0;
  background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
  flex-shrink: 0;
}

.spr-header__branding {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.spr-header__icon-box {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: linear-gradient(135deg, #0284c7 0%, #075dcc 100%);
  color: #ffffff;
  font-size: 22px;
  box-shadow: 0 4px 14px rgba(7, 93, 204, 0.25);
  flex-shrink: 0;
}

.spr-header__titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.spr-header__title-row {
  display: flex;
  align-items: center;
  gap: 10px;

  h2 {
    margin: 0;
    color: #0f172a;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
}

.spr-live-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 20px;
  background: #e0f2fe;
  color: #0369a1;
  font-size: 11px;
  font-weight: 600;

  .spr-live-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #0284c7;
    animation: spr-pulse 2s infinite;
  }
}

.spr-header__subtitle {
  margin: 0;
  color: #64748b;
  font-size: 12px;
}

.spr-header__progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 200px;

  .spr-progress-info {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
  }

  .spr-progress-label {
    color: #64748b;
    font-weight: 500;
  }

  .spr-progress-value {
    color: #0284c7;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-weight: 700;

    &.is-complete {
      color: #059669;
    }
  }

  .spr-progress-bar {
    height: 6px;
    width: 100%;
    border-radius: 99px;
    background: #e2e8f0;
    overflow: hidden;
  }

  .spr-progress-fill {
    height: 100%;
    border-radius: 99px;
    background: linear-gradient(90deg, #0284c7 0%, #10b981 100%);
    transition: width 0.3s ease;
  }
}

.spr-close-btn {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
  color: #64748b;
  font-size: 16px;
  cursor: pointer;
  transition: all 0.16s ease;

  &:hover:not(:disabled) {
    border-color: #cbd5e1;
    background: #f1f5f9;
    color: #0f172a;
    transform: scale(1.05);
  }
}

/* 2. 工作视界导航 Tabs */
.spr-view-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 8px 24px;
  border-bottom: 1px solid #e2e8f0;
  background: #ffffff;
  flex-shrink: 0;
}

.spr-view-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spr-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: #64748b;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.16s ease;

  &:hover {
    background: #f1f5f9;
    color: #0f172a;
  }

  &.is-active {
    border-color: #e0f2fe;
    background: #f0f9ff;
    color: #0284c7;
    box-shadow: 0 1px 3px rgba(2, 132, 199, 0.08);
  }
}

.spr-tab-badge {
  padding: 2px 7px;
  border-radius: 6px;
  background: #fef3c7;
  color: #b45309;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 11px;
  font-weight: 700;

  &.is-done {
    background: #d1fae5;
    color: #047857;
  }

  &--neutral {
    background: #e2e8f0;
    color: #475569;
  }
}

.spr-quick-stats {
  display: flex;
  align-items: center;
  gap: 12px;
}

.spr-stat-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #64748b;
  font-size: 12px;

  b {
    color: #0f172a;
    font-family: 'Cascadia Code', Consolas, monospace;
  }

  &--error {
    color: #dc2626;
    b { color: #dc2626; }
  }
}

/* 3. 全局 Notice */
.spr-notice {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin: 12px 24px 0;
  padding: 10px 16px;
  border: 1px solid;
  border-radius: 10px;
  font-size: 13px;
  flex-shrink: 0;

  .spr-notice__icon {
    font-size: 18px;
    margin-top: 1px;
  }

  .spr-notice__text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  &--error {
    border-color: #fca5a5;
    background: #fef2f2;
    color: #991b1b;
    .spr-notice__icon { color: #dc2626; }
  }

  &--warning {
    border-color: #fde68a;
    background: #fffbe6;
    color: #92400e;
    .spr-notice__icon { color: #d97706; }
  }
}

.spr-mismatch-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 2px;
  font-size: 12px;
}

/* 4. 动态工作区 Body */
.spr-body {
  flex: 1;
  min-height: 0;
  padding: 16px 24px;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.spr-view-pane {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 批量操作工具栏 Bulk Action Bar */
.spr-bulk-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 18px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: linear-gradient(180deg, #ffffff 0%, #f0f9ff 100%);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  flex-wrap: wrap;
}

.spr-checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
  font-size: 13px;
  font-weight: 600;
  color: #334155;
}

.spr-checkbox-input {
  width: 16px;
  height: 16px;
  accent-color: #0284c7;
  cursor: pointer;
}

.spr-bulk-bar__right {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.spr-bulk-input-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.spr-input-box--sm {
  width: 170px;
}

.spr-bulk-btn {
  height: 34px;
  padding: 0 12px;
  border: 1px solid #0284c7;
  border-radius: 8px;
  background: #f0f9ff;
  color: #0284c7;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.16s ease;

  &:hover:not(:disabled) {
    background: #0284c7;
    color: #ffffff;
    box-shadow: 0 2px 8px rgba(2, 132, 199, 0.25);
  }

  &:disabled {
    opacity: 0.45;
    border-color: #cbd5e1;
    background: #f1f5f9;
    color: #94a3b8;
    cursor: not-allowed;
  }
}

/* 开源组件 Element Plus 日期选择器样式定制 */
:deep(.spr-el-datepicker) {
  width: 100% !important;

  .el-input__wrapper {
    height: 34px;
    border-radius: 8px;
    box-shadow: 0 0 0 1px #cbd5e1 inset;
    transition: all 0.16s ease;
    background-color: #ffffff;

    &:hover {
      box-shadow: 0 0 0 1px #94a3b8 inset;
    }

    &.is-focus {
      box-shadow: 0 0 0 2px #0284c7 inset, 0 0 0 4px rgba(2, 132, 199, 0.15) !important;
    }
  }

  &.has-error .el-input__wrapper {
    box-shadow: 0 0 0 1px #ef4444 inset !important;
    background-color: #fff5f5;
  }

  .el-input__inner {
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    font-weight: 600;
    color: #0f172a;
  }

  .el-input__prefix {
    color: #0284c7;
  }
}

:deep(.spr-el-datepicker--sm) {
  width: 170px !important;
}

:global(.el-popper.spr-datepicker-popper),
:global(.el-picker__popper.spr-datepicker-popper),
:global(.el-picker-panel.spr-datepicker-popper) {
  z-index: 9999 !important;
}

/* 视角 A：批次卡片控制台 (Grid Cards) */
.spr-batch-cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 16px;
}

.spr-batch-card-item {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  transition: all 0.2s ease;

  &:hover {
    border-color: #0284c7;
    box-shadow: 0 4px 14px rgba(2, 132, 199, 0.1);
  }

  &.is-selected {
    border-color: #0284c7;
    box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.2);
  }

  &.is-complete {
    border-color: #a7f3d0;
    background: linear-gradient(180deg, #ffffff 0%, #f0fdf4 100%);
  }
}

.spr-card-item__head {
  display: flex;
  align-items: center;
  justify-content: space-between;

  .spr-card-item__id {
    display: flex;
    align-items: center;
    gap: 8px;

    .spr-card-select-wrap {
      display: flex;
      align-items: center;
      cursor: pointer;
    }

    .spr-id-meta {
      display: flex;
      flex-direction: column;
    }

    .spr-card-item__label {
      color: #94a3b8;
      font-size: 9px;
      font-weight: 600;
    }

    strong {
      color: #0284c7;
      font-family: 'Cascadia Code', Consolas, monospace;
      font-size: 15px;
      font-weight: 700;
    }
  }

  .spr-card-item__status {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 6px;
    background: #fff3c4;
    color: #b45309;
    font-size: 11px;
    font-weight: 600;

    &.is-done {
      background: #d1fae5;
      color: #047857;
    }
  }
}

.spr-card-item__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: #475569;
  font-size: 12px;

  span {
    display: flex;
    align-items: center;
    gap: 4px;
    font-weight: 500;
  }

  small {
    color: #94a3b8;
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.spr-card-item__form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.spr-field-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.spr-field-label {
  display: flex;
  justify-content: space-between;
  color: #334155;
  font-size: 11px;
  font-weight: 600;
}

.spr-field-error {
  color: #dc2626;
  font-size: 10px;
  font-weight: 600;
}

.spr-input-box {
  position: relative;
  display: flex;
  align-items: center;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;
  transition: all 0.16s ease;

  .spr-input-icon {
    position: absolute;
    left: 10px;
    color: #94a3b8;
    font-size: 14px;
  }

  &:focus-within {
    border-color: #0284c7;
    box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.15);

    .spr-input-icon { color: #0284c7; }
  }

  &.has-error {
    border-color: #ef4444;
    background: #fff5f5;

    .spr-input-icon { color: #ef4444; }
  }
}

.spr-input-control {
  width: 100%;
  height: 34px;
  padding: 0 10px 0 32px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #0f172a;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  outline: none;
}

.spr-card-item__foot {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed #e2e8f0;
}

.spr-link-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #0284c7;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;

  &:hover {
    color: #075dcc;
    text-decoration: underline;
  }
}

/* 视角 B：PO 明细核对大表 (Table Pane) */
.spr-rows-pane {
  display: flex;
  flex-direction: column;
}

.spr-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.spr-search-box {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 280px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;

  .spr-search-icon {
    position: absolute;
    left: 10px;
    color: #94a3b8;
  }

  .spr-search-input {
    width: 100%;
    height: 34px;
    padding: 0 30px 0 32px;
    border: 0;
    background: transparent;
    color: #0f172a;
    font-size: 12px;
    outline: none;
  }

  .spr-clear-search {
    position: absolute;
    right: 8px;
    border: 0;
    background: transparent;
    color: #94a3b8;
    cursor: pointer;
  }
}

.spr-filter-pills {
  display: flex;
  gap: 6px;
}

.spr-pill-btn {
  padding: 6px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
  color: #64748b;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;

  &:hover { background: #f8fafc; }

  &.is-selected {
    border-color: #0284c7;
    background: #f0f9ff;
    color: #0284c7;
    font-weight: 700;
  }

  &--error.is-selected {
    border-color: #ef4444;
    background: #fef2f2;
    color: #dc2626;
  }

  &--warning.is-selected {
    border-color: #f59e0b;
    background: #fffbe6;
    color: #d97706;
  }
}

.spr-active-batch-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 6px;
  background: #e0f2fe;
  color: #0369a1;
  font-size: 12px;

  .spr-tag-close {
    border: 0;
    background: transparent;
    color: #0369a1;
    cursor: pointer;
  }
}

/* 明细表格框架 */
.spr-table-frame {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #ffffff;
}

.spr-datatable {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: 12px;

  th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 10px 14px;
    border-bottom: 1px solid #e2e8f0;
    background: #f8fafc;
    color: #475569;
    text-align: left;
    font-size: 11px;
    font-weight: 700;
  }

  td {
    padding: 10px 14px;
    border-bottom: 1px solid #f1f5f9;
    background: #ffffff;
    vertical-align: middle;
  }

  th.col-seq { width: 64px; text-align: center; }
  th.col-source { width: 24%; }
  th.col-po { width: 22%; }
  th.col-equipment { width: 26%; }
  th.col-carton { width: 22%; }
}

.spr-table-row {
  transition: background-color 0.15s ease;

  &:hover { background: #f0f9ff; }

  &.is-batch-start td {
    background: linear-gradient(90deg, #ecfdf5 0%, #ffffff 35%);
  }

  &.is-batch-start td:first-child::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 4px;
    background: #10b981;
  }

  &.is-error-row td { background-color: #fffafa; }

  &.is-focused-batch td {
    background-color: #f0f9ff !important;
  }
}

.cell-seq {
  text-align: center;
  color: #94a3b8;
  font-family: 'Cascadia Code', Consolas, monospace;
}

.spr-source-badge-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.spr-source-tag {
  padding: 3px 6px;
  border-radius: 6px;
  background: #e0f2fe;
  color: #0369a1;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}

.spr-source-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;

  strong {
    overflow: hidden;
    color: #1e293b;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  small { color: #94a3b8; font-size: 10px; }
}

.spr-cell-input-box {
  width: 100%;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;

  &:focus-within {
    border-color: #0284c7;
    box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.15);
  }

  &.has-error {
    border-color: #ef4444;
    background: #fff5f5;
  }
}

.spr-cell-input {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: #0f172a;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
  outline: none;

  &--carton { max-width: 110px; }
}

.spr-equipment-pill {
  display: flex;
  align-items: center;
  gap: 8px;

  .spr-equipment-rail {
    width: 3px;
    height: 24px;
    border-radius: 4px;
    background: #10b981;
  }

  .spr-equipment-copy {
    display: flex;
    flex-direction: column;

    small { color: #64748b; font-size: 9px; }
    strong { color: #047857; font-family: 'Cascadia Code', Consolas, monospace; font-size: 13px; }
  }

  &.is-empty {
    .spr-equipment-rail { background: #ef4444; }
    .spr-equipment-copy strong { color: #dc2626; }
  }
}

.spr-carton-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spr-batch-flag-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 6px;
  border-radius: 6px;
  background: #d1fae5;
  color: #047857;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.spr-issues-subrow td {
  padding-top: 2px;
  padding-bottom: 8px;
  background: #ffffff;
}

.spr-inline-issues {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.spr-issue-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 600;

  &--error { background: #fee2e2; color: #991b1b; }
  &--warning { background: #fef3c7; color: #92400e; }
}

.spr-empty-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 48px;
  color: #94a3b8;
  font-size: 14px;
}

/* 视角 C：Excel 5 列标准结果预览 (Preview Pane) */
.spr-preview-pane {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;
}

.spr-preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 18px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: linear-gradient(180deg, #ffffff 0%, #f0f9ff 100%);
  flex-shrink: 0;
}

.spr-preview-title-box {
  display: flex;
  align-items: center;
  gap: 12px;
}

.spr-excel-badge-icon {
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: #0284c7;
  color: #ffffff;
  font-size: 18px;
  box-shadow: 0 4px 10px rgba(2, 132, 199, 0.2);
}

.spr-preview-title-copy {
  display: flex;
  flex-direction: column;

  h3 {
    margin: 0;
    color: #0f172a;
    font-size: 15px;
    font-weight: 700;
  }

  p {
    margin: 2px 0 0;
    color: #64748b;
    font-size: 11px;
  }
}

.spr-preview-meta-stats {
  display: flex;
  align-items: center;
  gap: 16px;
  color: #64748b;
  font-size: 12px;

  b {
    color: #0284c7;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 14px;
  }
}

/* 仿 Excel 表格框架 (Reflecting User's Excel Screenshot) */
.spr-excel-frame {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid #cbd5e1;
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.05);
}

.spr-excel-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 12px;

  .excel-th {
    position: sticky;
    top: 0;
    z-index: 3;
    padding: 11px 16px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a !important;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 13px;
    font-weight: 700;
    text-align: center;
    letter-spacing: 0.03em;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  }

  .excel-td {
    padding: 4px 6px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    font-weight: 600;
    text-align: center;
    vertical-align: middle;

    &.has-error {
      background-color: #fff5f5 !important;
      border-color: #ef4444 !important;
    }
  }

  .excel-th--eq, .excel-td--eq { width: 22%; text-align: center; }
  .excel-th--po, .excel-td--po { width: 22%; text-align: center; }
  .excel-th--carton, .excel-td--carton { width: 16%; text-align: center; }
  .excel-th--date, .excel-td--date { width: 20%; text-align: center; }
  .excel-th--inv, .excel-td--inv { width: 20%; text-align: center; }

  .excel-cell-input {
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: #0f172a;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    font-weight: 600;
    text-align: center;
    outline: none;
    transition: all 0.15s ease;

    &:hover {
      background: rgba(2, 132, 199, 0.06);
      border-color: #cbd5e1;
    }

    &:focus {
      background: #ffffff;
      border-color: #0284c7;
      box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.2);
    }

    &--eq {
      color: #0284c7;
      font-weight: 700;
    }
  }

  .excel-cell-text {
    display: inline-block;
    padding: 6px 8px;
    color: #475569;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    font-weight: 600;
  }

  .spr-excel-row {
    &:nth-child(even) .excel-td {
      background-color: #f8fafc;
    }

    &:hover .excel-td {
      background-color: #e0f2fe;
    }
  }
}

/* 5. 底部 Footer */
.spr-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 24px;
  border-top: 1px solid #e2e8f0;
  background: #ffffff;
  flex-shrink: 0;
}

.spr-footer__status {
  display: flex;
  align-items: center;
  gap: 12px;

  .spr-footer__status-icon {
    width: 36px;
    height: 36px;
    display: grid;
    place-items: center;
    border-radius: 10px;
    background: #f1f5f9;
    color: #64748b;
    font-size: 18px;
  }

  .spr-footer__status-copy {
    display: flex;
    flex-direction: column;

    strong { color: #0f172a; font-size: 12px; }
    span { color: #64748b; font-size: 11px; }
  }
}

.spr-footer__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.spr-action-btn {
  height: 38px;
  padding: 0 20px;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  background: #ffffff;
  color: #334155;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.16s ease;

  &:hover:not(:disabled) {
    border-color: #94a3b8;
    background: #f8fafc;
    color: #0f172a;
    transform: translateY(-1px);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  &--primary {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    border-color: transparent;
    background: linear-gradient(135deg, #0284c7 0%, #075dcc 100%);
    color: #ffffff;
    box-shadow: 0 4px 14px rgba(7, 93, 204, 0.25);

    &:hover:not(:disabled) {
      background: linear-gradient(135deg, #0369a1 0%, #064aa3 100%);
      box-shadow: 0 6px 18px rgba(7, 93, 204, 0.35);
    }
  }
}

.spr-spin { animation: spr-rotate 0.8s linear infinite; }

@keyframes spr-rotate { to { transform: rotate(360deg); } }
@keyframes spr-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }

@media (max-width: 860px) {
  .spr-dialog { width: 100vw; height: 100vh; max-height: 100vh; border-radius: 0; }
  .spr-header { flex-direction: column; align-items: stretch; }
  .spr-view-nav { flex-direction: column; align-items: stretch; }
  .spr-bulk-bar { flex-direction: column; align-items: stretch; }
  .spr-footer { flex-direction: column; align-items: stretch; }
}
</style>
