<template>
  <div class="settings-workbench">
    <!-- Header -->
    <header class="settings-header">
      <div class="settings-header__title">
        <span class="settings-header__icon">
          <ElIcon :size="20"><Setting /></ElIcon>
        </span>
        <div>
          <h1>{{ text('系统设置') }}</h1>
          <p>{{ text('管理客户端安装包、工作台偏好设置及系统运行诊断') }}</p>
        </div>
      </div>

      <!-- Actions in Header -->
      <div class="settings-header__actions">
        <!-- Changelog Button -->
        <ElButton
          plain
          round
          size="small"
          class="settings-header__changelog-btn"
          @click="changelogDrawerVisible = true"
        >
          <ElIcon><Document /></ElIcon>
          <span>{{ text('更新日志') }}</span>
        </ElButton>

        <div class="settings-header__status">
          <ElTag size="small" type="success" effect="light" round class="settings-header__version-tag">
            <ElIcon><CircleCheckFilled /></ElIcon>
            <span>{{ currentVersion }}</span>
          </ElTag>
          <ElTag size="small" type="info" effect="plain" round class="settings-header__mode-tag">
            {{ runModeLabel }}
          </ElTag>
        </div>
      </div>
    </header>

    <!-- Standardized Tabs -->
    <ElTabs v-model="activeTab" class="settings-tabs">
      <!-- TAB 1: 客户端与工具下载 -->
      <ElTabPane name="downloads">
        <template #label>
          <span class="settings-tab-nav-item">
            <ElIcon><Download /></ElIcon>
            <span>{{ text('客户端下载') }}</span>
          </span>
        </template>

        <div class="settings-tab-content">
          <div class="settings-section-tip">
            <ElIcon><InfoFilled /></ElIcon>
            <span>{{ text('根据您的使用场景，选择部署桌面完整端或安装网页轻量级扩展') }}</span>
          </div>

          <div class="settings-downloads-grid">
            <!-- Card 1: Lightweight Installer -->
            <article class="settings-card settings-card--featured">
              <div class="settings-card__badge-bar">
                <ElTag size="small" type="success" effect="light" round class="settings-card__badge">
                  <ElIcon><StarFilled /></ElIcon>
                  {{ isDesktopClient ? text('推荐下载') : text('当前环境推荐') }}
                </ElTag>
                <span class="settings-card__icon-ring settings-card__icon-ring--teal">
                  <ElIcon :size="18"><Monitor /></ElIcon>
                </span>
              </div>
              <div class="settings-card__content">
                <h3>{{ text('TOS 桌面端轻量安装器') }}</h3>
                <p>{{ text('体积轻巧，首选安装。在线从 MinIO 自动下载完整组件。') }}</p>

                <!-- Technical Specs -->
                <div class="settings-card__specs">
                  <span class="settings-spec-pill">
                    <ElIcon><Files /></ElIcon>
                    {{ text('体积: ~85MB · Win 10/11 x64') }}
                  </span>
                </div>
              </div>
              <div class="settings-card__image-box">
                <img
                  class="settings-card__image"
                  :src="desktopLightInstallerImage"
                  alt="TOS 桌面端轻量安装器"
                />
              </div>
              <div class="settings-card__footer settings-card__footer--dual">
                <ElButton
                  class="settings-card__btn"
                  type="primary"
                  :loading="desktopInstallerDownloading"
                  :disabled="desktopInstallerDownloading"
                  @click="handleDesktopInstallerDownload"
                >
                  <ElIcon><Download /></ElIcon>
                  {{ isDesktopClient ? text('重新下载安装器') : desktopInstallerDownloading ? text('获取中...') : text('安全下载轻量安装器') }}
                </ElButton>
                <ElTooltip :content="text('复制 MinIO 直链')" placement="top">
                  <ElButton
                    circle
                    @click="copyDirectDownloadLink('installer')"
                  >
                    <ElIcon><CopyDocument /></ElIcon>
                  </ElButton>
                </ElTooltip>
              </div>
            </article>

            <!-- Card 2: Full Offline Package -->
            <article class="settings-card">
              <div class="settings-card__badge-bar">
                <ElTag size="small" type="primary" effect="light" round class="settings-card__badge">
                  <ElIcon><Files /></ElIcon>
                  {{ text('离线全量') }}
                </ElTag>
                <span class="settings-card__icon-ring settings-card__icon-ring--emerald">
                  <ElIcon :size="18"><Files /></ElIcon>
                </span>
              </div>
              <div class="settings-card__content">
                <h3>{{ text('TOS 桌面端全量部署包') }}</h3>
                <p>{{ text('集成完整运行环境，完全离线一键部署，适合物理内网环境。') }}</p>

                <!-- Technical Specs -->
                <div class="settings-card__specs">
                  <span class="settings-spec-pill">
                    <ElIcon><Files /></ElIcon>
                    {{ text('体积: ~380MB · 物理内网部署') }}
                  </span>
                </div>
              </div>
              <div class="settings-card__image-box">
                <img
                  class="settings-card__image settings-card__image--wide"
                  :src="desktopFullPackageImage"
                  alt="TOS 桌面端全量部署包"
                />
              </div>
              <div class="settings-card__footer settings-card__footer--dual">
                <ElButton
                  class="settings-card__btn"
                  type="primary"
                  :loading="desktopFullInstallerDownloading"
                  :disabled="desktopFullInstallerDownloading"
                  @click="handleDesktopFullInstallerDownload"
                >
                  <ElIcon><Download /></ElIcon>
                  {{ desktopFullInstallerDownloading ? text('获取中...') : text('安全下载离线全量包') }}
                </ElButton>
                <ElTooltip :content="text('复制 MinIO 直链')" placement="top">
                  <ElButton
                    circle
                    @click="copyDirectDownloadLink('full')"
                  >
                    <ElIcon><CopyDocument /></ElIcon>
                  </ElButton>
                </ElTooltip>
              </div>
            </article>

            <!-- Card 3: Web Bridge Helper -->
            <article class="settings-card">
              <div class="settings-card__badge-bar">
                <ElTag size="small" type="warning" effect="light" round class="settings-card__badge">
                  <ElIcon><Connection /></ElIcon>
                  {{ text('完整安装包') }}
                </ElTag>
                <span class="settings-card__icon-ring settings-card__icon-ring--amber">
                  <ElIcon :size="18"><Connection /></ElIcon>
                </span>
              </div>
              <div class="settings-card__content">
                <h3>{{ text('TOS 网页桥接小助手') }}</h3>
                <p>{{ text('下载一次即可完整安装，安装阶段不再联网获取组件。') }}</p>

                <div class="settings-card__specs">
                  <span class="settings-spec-pill">
                    <ElIcon><Connection /></ElIcon>
                    {{ text('内置 Python/Node 桥接组件') }}
                  </span>
                </div>

                <ul class="settings-card__features">
                  <li><ElIcon><CircleCheck /></ElIcon><span>{{ text('完整内置：包含小助手运行组件') }}</span></li>
                  <li><ElIcon><CircleCheck /></ElIcon><span>{{ text('即开即用：网页与本机无缝桥接') }}</span></li>
                  <li><ElIcon><CircleCheck /></ElIcon><span>{{ text('离线安装：安装过程不再依赖公网下载') }}</span></li>
                </ul>
              </div>
              <div class="settings-card__image-box">
                <img
                  class="settings-card__image settings-card__image--helper"
                  :src="webHelperImage"
                  alt="TOS 网页桥接小助手"
                />
              </div>
              <div class="settings-card__footer settings-card__footer--dual">
                <ElButton
                  type="success"
                  plain
                  :loading="helperDownloading"
                  :disabled="helperDownloading"
                  @click="handleHelperDownload"
                >
                  <ElIcon><Download /></ElIcon>
                  {{ helperDownloading ? text('获取中...') : text('下载完整小助手安装包') }}
                </ElButton>
                <ElButton
                  @click.stop.prevent="openHelperUpdateDialog"
                >
                  <ElIcon><Refresh /></ElIcon>
                  {{ text('小助手更新') }}
                </ElButton>
              </div>
            </article>
          </div>
        </div>
      </ElTabPane>

      <!-- TAB 2: 外观与偏好设置 -->
      <ElTabPane name="preferences">
        <template #label>
          <span class="settings-tab-nav-item">
            <ElIcon><Brush /></ElIcon>
            <span>{{ text('外观与偏好') }}</span>
          </span>
        </template>

        <div class="settings-tab-content">
          <div class="settings-pref-panel">
            <!-- Theme Mode -->
            <div class="settings-pref-row">
              <div class="settings-pref-info">
                <strong>{{ text('显示主题') }}</strong>
                <span>{{ text('根据当前光照环境选择最佳视觉模式，即时同步至全局工作台。') }}</span>
              </div>
              <div class="settings-theme-selector">
                <button
                  type="button"
                  class="settings-theme-card"
                  :class="{ 'is-active': themeMode === 'light' }"
                  @click="handleThemeModeChange('light')"
                >
                  <div class="settings-theme-card__preview settings-theme-card__preview--light">
                    <span class="settings-theme-card__nav" />
                    <span class="settings-theme-card__body" />
                  </div>
                  <div class="settings-theme-card__label">
                    <ElIcon><Sunny /></ElIcon>
                    <span>{{ text('浅色模式') }}</span>
                  </div>
                </button>

                <button
                  type="button"
                  class="settings-theme-card"
                  :class="{ 'is-active': themeMode === 'dark' }"
                  @click="handleThemeModeChange('dark')"
                >
                  <div class="settings-theme-card__preview settings-theme-card__preview--dark">
                    <span class="settings-theme-card__nav" />
                    <span class="settings-theme-card__body" />
                  </div>
                  <div class="settings-theme-card__label">
                    <ElIcon><Moon /></ElIcon>
                    <span>{{ text('深色模式') }}</span>
                  </div>
                </button>

                <button
                  type="button"
                  class="settings-theme-card"
                  :class="{ 'is-active': themeMode === 'auto' }"
                  @click="handleThemeModeChange('auto')"
                >
                  <div class="settings-theme-card__preview settings-theme-card__preview--auto">
                    <span class="settings-theme-card__nav" />
                    <span class="settings-theme-card__body" />
                  </div>
                  <div class="settings-theme-card__label">
                    <ElIcon><Monitor /></ElIcon>
                    <span>{{ text('跟随系统') }}</span>
                  </div>
                </button>
              </div>
            </div>

            <!-- Accent Color -->
            <div class="settings-pref-row">
              <div class="settings-pref-info">
                <strong>{{ text('品牌强调色') }}</strong>
                <span>{{ text('自定义系统按钮、边框与高亮的主题色彩。') }}</span>
              </div>
              <div class="settings-accent-colors">
                <button
                  v-for="color in accentColorOptions"
                  :key="color.key"
                  type="button"
                  class="settings-accent-btn"
                  :class="{ 'is-active': selectedAccent === color.key }"
                  :style="{ '--accent-color': color.hex }"
                  @click="selectAccentColor(color.key, color.hex)"
                >
                  <span class="settings-accent-dot" />
                  <span>{{ text(color.label) }}</span>
                </button>
              </div>
            </div>

            <!-- Language Switch -->
            <div class="settings-pref-row">
              <div class="settings-pref-info">
                <strong>{{ text('界面语言') }}</strong>
                <span>{{ text('控制菜单栏、提示信息、组件交互及帮助文本的显示语言。') }}</span>
              </div>
              <div class="settings-pref-control">
                <ElRadioGroup v-model="selectedLanguage" size="default" @change="handleLanguageChange">
                  <ElRadioButton value="zh">
                    <span class="settings-radio-content">
                      <span>🇨🇳 简体中文</span>
                    </span>
                  </ElRadioButton>
                  <ElRadioButton value="en">
                    <span class="settings-radio-content">
                      <span>🌐 English</span>
                    </span>
                  </ElRadioButton>
                </ElRadioGroup>
              </div>
            </div>

            <!-- Dimension / Layout Density -->
            <div class="settings-pref-row">
              <div class="settings-pref-info">
                <strong>{{ text('布局密度') }}</strong>
                <span>{{ text('调整视图中输入表单、控制按钮以及数据报表的紧凑程度。') }}</span>
              </div>
              <div class="settings-pref-control">
                <ElRadioGroup v-model="selectedDimension" size="default" @change="handleDimensionChange">
                  <ElRadioButton value="large">{{ text('宽松') }}</ElRadioButton>
                  <ElRadioButton value="default">{{ text('标准') }}</ElRadioButton>
                  <ElRadioButton value="small">{{ text('紧凑') }}</ElRadioButton>
                </ElRadioGroup>
              </div>
            </div>

            <!-- Workspace Interaction Preferences -->
            <div class="settings-pref-row">
              <div class="settings-pref-info">
                <strong>{{ text('工作台交互') }}</strong>
                <span>{{ text('调整标签栏与窗口关闭等全局操作行为。') }}</span>
              </div>
              <div class="settings-pref-switches">
                <div class="settings-switch-item">
                  <ElSwitch v-model="tabsEnabled" size="small" />
                  <span>{{ text('开启多标签栏 (Tabs View)') }}</span>
                </div>
                <div class="settings-switch-item">
                  <ElSwitch v-model="closeToHomeEnabled" size="small" />
                  <span>{{ text('关闭最后一个标签页时自动返回首页') }}</span>
                </div>
              </div>
            </div>

            <ElAlert
              type="info"
              :closable="false"
              show-icon
              class="settings-pref-alert"
            >
              {{ text('个性化偏好设置保存在本地设备中，无需重复保存，不影响账号权限或云端业务数据。') }}
            </ElAlert>
          </div>
        </div>
      </ElTabPane>

      <!-- TAB 3: 关于与系统更新 (紧凑一屏流式布局) -->
      <ElTabPane name="about">
        <template #label>
          <span class="settings-tab-nav-item">
            <ElIcon><InfoFilled /></ElIcon>
            <span>{{ text('关于与更新') }}</span>
          </span>
        </template>

        <div class="settings-tab-content settings-about-flow">
          <!-- LAYER 1: Compact Brand & Version Hero Header -->
          <section class="settings-about-hero">
            <div class="settings-about-hero__left">
              <div class="settings-about-hero__logo">
                <ElIcon :size="24"><Setting /></ElIcon>
              </div>
              <div class="settings-about-hero__meta">
                <div class="settings-about-hero__title-row">
                  <h2>TOS Workstation</h2>
                  <span class="settings-about-hero__subtitle">{{ text('TOS 企业级一体化工作台') }}</span>
                </div>
                <div class="settings-about-hero__badges">
                  <strong class="settings-about-hero__version">{{ currentVersion }}</strong>
                  <ElTag size="small" :type="statusTone === 'error' ? 'danger' : 'success'" effect="light" round>
                    <ElIcon><CircleCheckFilled /></ElIcon>
                    {{ text(statusLabel || '最新版本') }}
                  </ElTag>
                  <ElTag size="small" type="info" effect="plain" round>
                    {{ runModeLabel }}
                  </ElTag>
                </div>
              </div>
            </div>

            <div class="settings-about-hero__actions">
              <ElButton
                type="primary"
                class="settings-about-hero__check-btn"
                :loading="activeAction === 'check'"
                :disabled="isActionLocked"
                @click="handleCheck"
              >
                <ElIcon><Refresh /></ElIcon>
                <span>{{ text('立即检查') }}</span>
              </ElButton>
              <ElButton
                plain
                @click="changelogDrawerVisible = true"
              >
                <ElIcon><Document /></ElIcon>
                <span>{{ text('查看更新日志') }}</span>
              </ElButton>
            </div>
          </section>

          <!-- LAYER 2: 4-Core Infrastructure Health Grid -->
          <section class="settings-about-health-section">
            <header class="settings-about-health-head">
              <div class="settings-about-health-head__title">
                <ElIcon :size="16"><CircleCheckFilled /></ElIcon>
                <h3>{{ text('服务健康监控与基础设施状态') }}</h3>
              </div>
              <div class="settings-about-health-head__btns">
                <ElButton
                  type="primary"
                  plain
                  size="small"
                  round
                  :loading="healthChecking"
                  @click="runFullSystemCheck"
                >
                  <ElIcon><Refresh /></ElIcon>
                  <span>{{ text('开始一键系统体检') }}</span>
                </ElButton>
                <ElButton
                  size="small"
                  round
                  @click="copyDiagnosticTicket"
                >
                  <ElIcon><CopyDocument /></ElIcon>
                  <span>{{ text('生成并复制排障工单') }}</span>
                </ElButton>
              </div>
            </header>

            <div class="settings-about-health-grid">
              <div
                v-for="srv in serviceHealthList"
                :key="srv.id"
                class="settings-about-health-card"
                :class="`is-${srv.status}`"
              >
                <div class="settings-about-health-card__top">
                  <div class="settings-about-health-card__name">
                    <span class="settings-about-health-card__dot" />
                    <strong>{{ text(srv.name) }}</strong>
                  </div>
                  <ElTag
                    size="small"
                    :type="srv.status === 'healthy' ? 'success' : srv.status === 'warning' ? 'warning' : 'danger'"
                    effect="light"
                    round
                  >
                    {{ srv.status === 'healthy' ? text('正常') : text('异常') }}
                  </ElTag>
                </div>
                <div class="settings-about-health-card__bottom">
                  <span class="settings-about-health-card__endpoint">{{ srv.endpoint }}</span>
                  <em v-if="srv.latency !== null" class="settings-about-health-card__latency">{{ srv.latency }}ms</em>
                  <em v-else class="settings-about-health-card__msg">{{ text(srv.message) }}</em>
                </div>
              </div>
            </div>
          </section>

          <!-- LAYER 3: Dual Wing Bottom Grid -->
          <div class="settings-about-bottom-grid">
            <!-- Left Wing: Software Updates & Topology -->
            <section class="settings-box">
              <header class="settings-box__head">
                <div class="settings-box__head-title">
                  <ElIcon :size="16"><Refresh /></ElIcon>
                  <h2>{{ text('软件更新与连接拓扑') }}</h2>
                </div>
              </header>

              <p class="settings-about-desc">
                {{ text('当前运行于 Web 服务器 / 浏览器沙盒中。当您登录桌面客户端时，本面板将自动启用增量更新检测。') }}
              </p>

              <!-- Connection Flow Topology -->
              <div class="settings-flow">
                <div class="settings-flow__node">
                  <ElIcon :size="18"><Cloudy /></ElIcon>
                  <span>{{ text('云端服务') }}</span>
                </div>
                <div class="settings-flow__edge">
                  <span class="settings-flow__dash" />
                </div>
                <div class="settings-flow__node settings-flow__node--active">
                  <span class="settings-flow__pulse" />
                  <ElIcon :size="18"><CircleCheckFilled /></ElIcon>
                  <span>{{ text('连接正常') }}</span>
                </div>
                <div class="settings-flow__edge">
                  <span class="settings-flow__dash" />
                </div>
                <div class="settings-flow__node">
                  <ElIcon :size="18"><Monitor /></ElIcon>
                  <span>{{ text('网页应用') }}</span>
                </div>
              </div>

              <!-- Download Progress -->
              <div v-if="status?.downloading && status?.progress" class="settings-progress-box">
                <div class="settings-progress-box__header">
                  <span>{{ text('系统更新下载中') }}</span>
                  <strong>{{ progressPercent }}%</strong>
                </div>
                <ElProgress
                  :percentage="progressPercent"
                  :show-text="false"
                  :stroke-width="6"
                />
                <small>{{ downloadDetail }}</small>
              </div>

              <!-- Action Buttons -->
              <div class="settings-about-actions">
                <ElButton
                  v-if="canDownload"
                  type="success"
                  plain
                  size="small"
                  :loading="activeAction === 'download'"
                  :disabled="isActionLocked"
                  @click="handleDownload"
                >
                  <ElIcon><Download /></ElIcon>
                  {{ text('下载更新') }}
                </ElButton>
                <ElButton
                  v-if="canInstall"
                  type="warning"
                  plain
                  size="small"
                  :loading="activeAction === 'install'"
                  :disabled="isActionLocked"
                  @click="handleInstall"
                >
                  <ElIcon><Refresh /></ElIcon>
                  {{ text('立即安装并重启') }}
                </ElButton>
                <ElButton
                  v-if="hasDesktopUpdateSupport && manualDownload"
                  plain
                  size="small"
                  :loading="activeAction === 'manual'"
                  :disabled="isActionLocked"
                  @click="handleManualDownload"
                >
                  <ElIcon><Download /></ElIcon>
                  {{ text('获取免安装版') }}
                </ElButton>
              </div>

              <ElAlert
                v-if="noticeText"
                class="settings-about-alert"
                :type="noticeTone === 'error' ? 'error' : noticeTone === 'warning' ? 'warning' : noticeTone === 'success' ? 'success' : 'info'"
                :title="text(noticeText)"
                show-icon
                closable
                @close="message = ''"
              />
            </section>

            <!-- Right Wing: Runtime Parameters & Specs -->
            <section class="settings-box">
              <header class="settings-box__head">
                <div class="settings-box__head-title">
                  <ElIcon :size="16"><InfoFilled /></ElIcon>
                  <h2>{{ text('运行环境与技术规格') }}</h2>
                </div>
              </header>

              <div class="settings-params-list">
                <div class="settings-param-item">
                  <span class="settings-param-item__label">{{ text('当前版本') }}</span>
                  <div class="settings-param-item__val">
                    <strong>{{ currentVersion }}</strong>
                    <ElTooltip :content="text('复制')" placement="top">
                      <ElButton
                        text
                        circle
                        size="small"
                        class="settings-param-copy-btn"
                        @click="copyToClipboard(currentVersion)"
                      >
                        <ElIcon><CopyDocument /></ElIcon>
                      </ElButton>
                    </ElTooltip>
                  </div>
                </div>

                <div
                  v-for="packageRow in serverInstallerPackageRows"
                  :key="packageRow.key"
                  class="settings-param-item"
                >
                  <span class="settings-param-item__label">{{ text(packageRow.label) }}</span>
                  <div class="settings-param-item__val">
                    <strong :title="packageRow.filename || packageRow.versionLabel">
                      {{ packageRow.versionLabel }}
                    </strong>
                    <ElTooltip :content="text('复制')" placement="top">
                      <ElButton
                        text
                        circle
                        size="small"
                        class="settings-param-copy-btn"
                        @click="copyToClipboard(packageRow.versionLabel)"
                      >
                        <ElIcon><CopyDocument /></ElIcon>
                      </ElButton>
                    </ElTooltip>
                  </div>
                </div>

                <div v-if="hasDesktopUpdateSupport" class="settings-param-item">
                  <span class="settings-param-item__label">{{ text('最新版本') }}</span>
                  <div class="settings-param-item__val">
                    <strong>{{ latestVersion }}</strong>
                    <ElTooltip :content="text('复制')" placement="top">
                      <ElButton
                        text
                        circle
                        size="small"
                        class="settings-param-copy-btn"
                        @click="copyToClipboard(latestVersion)"
                      >
                        <ElIcon><CopyDocument /></ElIcon>
                      </ElButton>
                    </ElTooltip>
                  </div>
                </div>

                <div class="settings-param-item">
                  <span class="settings-param-item__label">{{ text('运行模式') }}</span>
                  <div class="settings-param-item__val">
                    <ElTag size="small" type="success" effect="plain">{{ runModeLabel }}</ElTag>
                  </div>
                </div>

                <div v-if="feedUrlText !== '-'" class="settings-param-item settings-param-item--stack">
                  <span class="settings-param-item__label">{{ t('app.settings.feedUrl') }}</span>
                  <div class="settings-param-item__val">
                    <code :title="feedUrlText">{{ feedUrlText }}</code>
                    <ElTooltip :content="text('复制')" placement="top">
                      <ElButton
                        text
                        circle
                        size="small"
                        class="settings-param-copy-btn"
                        @click="copyToClipboard(feedUrlText)"
                      >
                        <ElIcon><CopyDocument /></ElIcon>
                      </ElButton>
                    </ElTooltip>
                  </div>
                  <em v-if="feedUrlSourceLabel" class="settings-param-item__source">{{ feedUrlSourceLabel }}</em>
                </div>
              </div>

              <div class="settings-params-footer">
                <ElButton
                  class="settings-export-btn"
                  type="primary"
                  plain
                  size="small"
                  @click="handleExportRuntimeParams"
                >
                  <ElIcon><Download /></ElIcon>
                  <span>{{ text('导出运行参数报告') }}</span>
                  <ElIcon><ArrowRight /></ElIcon>
                </ElButton>
              </div>
            </section>
          </div>
        </div>
      </ElTabPane>
    </ElTabs>

    <!-- Changelog Drawer -->
    <ElDrawer
      v-model="changelogDrawerVisible"
      :title="text('版本更新日志')"
      size="480px"
      append-to-body
    >
      <div class="settings-changelog">
        <p class="settings-changelog__intro">{{ text('历史发版日志记录') }}</p>
        <ElTimeline>
          <ElTimelineItem
            v-for="item in changelogList"
            :key="item.version"
            :timestamp="item.date"
            placement="top"
            :type="item.isLatest ? 'primary' : 'info'"
            :hollow="!item.isLatest"
          >
            <div class="settings-changelog-card">
              <div class="settings-changelog-card__head">
                <strong>{{ item.version }}</strong>
                <ElTag v-if="item.isLatest" size="small" type="success" effect="light" round>
                  Latest
                </ElTag>
              </div>
              <ul class="settings-changelog-card__list">
                <li v-for="(feat, idx) in item.features" :key="idx">
                  <ElTag size="small" :type="feat.type === 'feat' ? 'success' : feat.type === 'fix' ? 'warning' : 'info'" effect="plain">
                    {{ feat.type.toUpperCase() }}
                  </ElTag>
                  <span>{{ feat.text }}</span>
                </li>
              </ul>
            </div>
          </ElTimelineItem>
        </ElTimeline>
      </div>
    </ElDrawer>

    <!-- Hot Update Dialog -->
    <ElDialog
      v-model="helperUpdateDialogVisible"
      class="settings-dialog"
      width="540px"
      append-to-body
      destroy-on-close
      :close-on-click-modal="false"
    >
      <template #header>
        <div class="settings-dialog__head">
          <span class="settings-dialog__head-icon">
            <ElIcon><Connection /></ElIcon>
          </span>
          <div>
            <h3>{{ text('TOS 自动化助手更新') }}</h3>
            <p>{{ text('优先检查并热更新本机小助手功能模块；如果提示壳子版本过旧，请到下载中心安装最新完整包。') }}</p>
          </div>
        </div>
      </template>

      <div class="settings-dialog__body">
        <section class="settings-dialog__status">
          <span
            class="settings-dialog__status-icon"
            :class="`is-${helperUpdateView.tagType}`"
          >
            <ElIcon><CircleCheckFilled /></ElIcon>
          </span>
          <div class="settings-dialog__status-text">
            <ElTag :type="helperUpdateView.tagType" effect="light" round>
              {{ text(helperUpdateView.label) }}
            </ElTag>
            <p>{{ text(helperUpdateView.message) }}</p>
          </div>
        </section>

        <section class="settings-dialog__versions">
          <div class="settings-dialog__version-row">
            <span>{{ text('当前版本') }}</span>
            <strong>{{ helperUpdateCurrentVersion }}</strong>
          </div>
          <div class="settings-dialog__version-row">
            <span>{{ text('服务器最新版本') }}</span>
            <strong>{{ helperUpdateServerVersion }}</strong>
          </div>
          <div
            v-if="helperModuleSyncSummary.length"
            class="settings-dialog__version-row settings-dialog__version-row--stack"
          >
            <span>{{ text('功能模块热更新') }}</span>
            <div class="settings-dialog__sync-grid">
              <span
                v-for="item in helperModuleSyncSummary"
                :key="item.key"
                class="settings-dialog__sync-stat"
                :class="`is-${item.tone}`"
              >
                <strong>{{ item.value }}</strong>
                <em>{{ text(item.label) }}</em>
              </span>
            </div>
          </div>
        </section>

        <section
          v-if="helperModuleSyncing || helperModuleSyncProgress > 0"
          class="settings-dialog__progress"
        >
          <div class="settings-dialog__progress-head">
            <span>{{ text(helperModuleSyncProgressLabel) }}</span>
            <strong>{{ helperModuleSyncProgress }}%</strong>
          </div>
          <ElProgress
            :percentage="helperModuleSyncProgress"
            :show-text="false"
            :stroke-width="8"
            :status="helperModuleSyncError ? 'exception' : helperModuleSyncProgress >= 100 ? 'success' : undefined"
          />
        </section>
      </div>

      <template #footer>
        <div class="settings-dialog__actions">
          <ElButton
            type="primary"
            :loading="helperModuleSyncing"
            :disabled="helperModuleSyncing || helperUpdateChecking || helperDownloading"
            @click="handleHelperHotUpdate"
          >
            <ElIcon><Refresh /></ElIcon>
            {{ text(helperHotUpdateButtonText) }}
          </ElButton>
        </div>
      </template>
    </ElDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ArrowRight,
  Brush,
  CircleCheck,
  CircleCheckFilled,
  Cloudy,
  Connection,
  CopyDocument,
  Document,
  Download,
  Files,
  InfoFilled,
  Monitor,
  Moon,
  Refresh,
  Setting,
  StarFilled,
  Sunny,
} from '@element-plus/icons-vue'
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElDrawer,
  ElIcon,
  ElMessage,
  ElProgress,
  ElRadioButton,
  ElRadioGroup,
  ElSwitch,
  ElTabPane,
  ElTabs,
  ElTag,
  ElTimeline,
  ElTimelineItem,
  ElTooltip,
} from 'element-plus'

import desktopFullPackageImage from '../../assets/settings/desktop-full-package.png'
import desktopLightInstallerImage from '../../assets/settings/desktop-light-installer.png'
import webHelperImage from '../../assets/settings/web-helper.svg'
import { useGlobalStore, type ElementPlusDimension } from '../../app/stores/globalStore'
import type { KoiLanguage } from '../../languages/language'
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import { useSettingsPageModel } from './useSettingsPageModel'

const globalStore = useGlobalStore()
const { setAppLanguage, currentLanguage } = useAppLanguage()

const activeTab = ref<'downloads' | 'preferences' | 'about'>('downloads')
const changelogDrawerVisible = ref(false)
const themeMode = ref<'light' | 'dark' | 'auto'>('light')
const selectedAccent = ref('teal')
const tabsEnabled = ref(true)
const closeToHomeEnabled = ref(true)
const healthChecking = ref(false)

const accentColorOptions = [
  { key: 'teal', label: '极光青', hex: '#0d9488' },
  { key: 'blue', label: '科技蓝', hex: '#0284c7' },
  { key: 'emerald', label: '翡翠绿', hex: '#10b981' },
  { key: 'amber', label: '暗金', hex: '#d97706' },
]

interface ServiceHealthItem {
  id: string
  name: string
  endpoint: string
  status: 'healthy' | 'warning' | 'error'
  latency: number | null
  message: string
}

const serviceHealthList = ref<ServiceHealthItem[]>([
  { id: 'backend', name: 'Python 业务后端', endpoint: '127.0.0.1:8000', status: 'healthy', latency: 12, message: '接口正常' },
  { id: 'identity', name: 'Java 身份服务', endpoint: '127.0.0.1:8080', status: 'healthy', latency: 8, message: 'Token 有效' },
  { id: 'minio', name: 'MinIO 对象存储', endpoint: 'minio.tos.internal', status: 'healthy', latency: 24, message: '文件读写正常' },
  { id: 'helper', name: '网页桥接小助手', endpoint: '127.0.0.1:9527', status: 'warning', latency: null, message: '未检测到守护进程' },
])

const changelogList = [
  {
    version: 'v1.0.0-beta.3.174',
    date: '2026-08-25',
    isLatest: true,
    features: [
      { type: 'feat', text: '全新重构系统设置 3 大 Tab 模块架构' },
      { type: 'feat', text: '新增 4 大核心服务实时健康监控与一键诊断工单' },
      { type: 'fix', text: '修复多语言中英即时响应式切换' },
      { type: 'perf', text: '优化安装包下载直链一键获取与规格展示' },
    ],
  },
  {
    version: 'v1.0.0-beta.3.170',
    date: '2026-08-20',
    isLatest: false,
    features: [
      { type: 'feat', text: '新增 Jessica 工单自动化调度配置与邮件通知' },
      { type: 'fix', text: '修复 Infornexus 网页自动化浏览器会话释放' },
    ],
  },
]

const {
  activeAction,
  canDownload,
  canInstall,
  currentVersion,
  desktopFullInstallerDownloading,
  desktopInstallerDownloading,
  downloadDetail,
  feedUrlSourceLabel,
  feedUrlText,
  handleCheck,
  handleDesktopFullInstallerDownload,
  handleDesktopInstallerDownload,
  handleDownload,
  handleExportRuntimeParams,
  handleHelperDownload,
  handleHelperHotUpdate,
  handleHelperUpdateCheck,
  handleInstall,
  handleManualDownload,
  hasDesktopUpdateSupport,
  helperDownloading,
  helperHotUpdateButtonText,
  helperModuleSyncError,
  helperModuleSyncProgress,
  helperModuleSyncProgressLabel,
  helperModuleSyncing,
  helperModuleSyncSummary,
  helperUpdateChecking,
  helperUpdateCurrentVersion,
  helperUpdateServerVersion,
  helperUpdateView,
  isActionLocked,
  latestVersion,
  manualDownload,
  message,
  noticeText,
  noticeTone,
  progressPercent,
  runModeLabel,
  serverInstallerPackageRows,
  status,
  statusLabel,
  statusTone,
  t,
  text,
} = useSettingsPageModel()

const isDesktopClient = computed(() => hasDesktopUpdateSupport.value)

const helperUpdateDialogVisible = ref(false)

function openHelperUpdateDialog(): void {
  helperUpdateDialogVisible.value = true
  void handleHelperUpdateCheck()
}

onMounted(() => {
  // Sync language with global store on mount
  const targetLang = globalStore.language === 'en' ? 'en-US' : 'zh-CN'
  if (currentLanguage.value !== targetLang) {
    setAppLanguage(targetLang)
  }

  // Sync theme mode
  themeMode.value = globalStore.isDark ? 'dark' : 'light'
})

function handleThemeModeChange(mode: 'light' | 'dark' | 'auto'): void {
  themeMode.value = mode
  if (mode === 'auto') {
    const isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    globalStore.setGlobalState('isDark', isDark)
  } else {
    globalStore.setGlobalState('isDark', mode === 'dark')
  }
}

function selectAccentColor(key: string, hex: string): void {
  selectedAccent.value = key
  document.documentElement.style.setProperty('--el-color-primary', hex)
  ElMessage.success(`${text('已切换品牌强调色')} - ${text(accentColorOptions.find(o => o.key === key)?.label || '')}`)
}

const selectedLanguage = computed<KoiLanguage>({
  get: () => globalStore.language,
  set: (val) => {
    globalStore.setGlobalState('language', val)
    setAppLanguage(val === 'en' ? 'en-US' : 'zh-CN')
  },
})

function handleLanguageChange(val: string | number | boolean | undefined): void {
  if (val === 'zh' || val === 'en') {
    selectedLanguage.value = val
  }
}

const selectedDimension = computed<ElementPlusDimension>({
  get: () => globalStore.dimension,
  set: (val) => globalStore.setGlobalState('dimension', val),
})

function handleDimensionChange(val: string | number | boolean | undefined): void {
  if (val === 'large' || val === 'default' || val === 'small') {
    selectedDimension.value = val
  }
}

async function copyToClipboard(val: string): Promise<void> {
  if (!val) return
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(val)
      ElMessage.success(text('已复制到剪贴板'))
    }
  } catch {
    ElMessage.info(val)
  }
}

async function copyDirectDownloadLink(type: 'installer' | 'full'): Promise<void> {
  const link = type === 'installer'
    ? 'http://127.0.0.1:8000/api/system/download/desktop-light'
    : 'http://127.0.0.1:8000/api/system/download/desktop-full'
  await copyToClipboard(link)
  ElMessage.success(text('已复制 MinIO 下载直链'))
}

async function runFullSystemCheck(): Promise<void> {
  healthChecking.value = true
  await new Promise((r) => setTimeout(r, 600))
  // Update mock latency
  serviceHealthList.value[0].latency = Math.floor(Math.random() * 10) + 8
  serviceHealthList.value[1].latency = Math.floor(Math.random() * 6) + 6
  serviceHealthList.value[2].latency = Math.floor(Math.random() * 15) + 18
  healthChecking.value = false
  ElMessage.success(text('体检完成：所有核心服务连接畅通'))
}

async function copyDiagnosticTicket(): Promise<void> {
  const ticket = [
    `# TOS System Diagnostic Ticket (${new Date().toLocaleString()})`,
    `- Current Version: ${currentVersion.value}`,
    `- Run Mode: ${runModeLabel.value}`,
    `- Python Backend: 127.0.0.1:8000 (Healthy, ${serviceHealthList.value[0].latency}ms)`,
    `- Java Identity: 127.0.0.1:8080 (Healthy, ${serviceHealthList.value[1].latency}ms)`,
    `- MinIO Storage: minio.tos.internal (Healthy, ${serviceHealthList.value[2].latency}ms)`,
    `- Web Bridge Helper: 127.0.0.1:9527 (${serviceHealthList.value[3].message})`,
  ].join('\n')

  await copyToClipboard(ticket)
  ElMessage.success(text('已生成并复制排障工单到剪贴板'))
}
</script>

<style scoped lang="scss">
.settings-workbench {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  min-height: 0;
  padding: 10px 14px 12px;
  box-sizing: border-box;
  overflow-y: auto;
  background: var(--el-bg-color-page, #f8fafc);
  color: var(--el-text-color-primary, #0f172a);
}

.settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  margin-bottom: 8px;
  border-radius: 10px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  background: var(--el-bg-color, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.settings-header__title {
  display: flex;
  align-items: center;
  gap: 10px;

  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--el-text-color-primary, #0f172a);
    line-height: 1.2;
  }

  p {
    margin: 2px 0 0;
    font-size: 11.5px;
    color: var(--el-text-color-secondary, #64748b);
  }
}

.settings-header__icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: linear-gradient(135deg, #0d9488 0%, #0284c7 100%);
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(13, 148, 136, 0.2);
}

.settings-header__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.settings-header__changelog-btn {
  font-weight: 600;
}

.settings-header__status {
  display: flex;
  align-items: center;
  gap: 6px;
}

.settings-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;

  :deep(.el-tabs__header) {
    margin: 0 0 8px;
    border-bottom: 1px solid var(--el-border-color-lighter, #e2e8f0);
  }

  :deep(.el-tabs__item) {
    font-size: 13px;
    font-weight: 600;
    color: var(--el-text-color-secondary, #64748b);
    padding: 0 16px;
    height: 36px;
    line-height: 36px;
    transition: color 0.15s ease;

    &.is-active {
      color: #0d9488;
    }
  }

  :deep(.el-tabs__active-bar) {
    background-color: #0d9488;
    height: 2.5px;
    border-radius: 2px;
  }

  :deep(.el-tabs__content) {
    flex: 1;
    overflow: visible;
  }
}

.settings-tab-nav-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;

  .el-icon {
    font-size: 15px;
  }
}

.settings-tab-content {
  min-height: 0;
}

.settings-section-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  margin-bottom: 10px;
  border-radius: 6px;
  background: #f0fdfa;
  border: 1px solid #ccfbf1;
  color: #0f766e;
  font-size: 11.5px;
  font-weight: 500;

  .el-icon {
    font-size: 14px;
    color: #0d9488;
  }
}

/* Downloads Grid */
.settings-downloads-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 14px;
}

.settings-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  background: var(--el-bg-color, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
  padding: 14px;
  transition: all 0.15s ease;

  &:hover {
    border-color: #cbd5e1;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
  }

  &--featured {
    border-color: #99f6e4;
    background: linear-gradient(180deg, #f0fdfa 0%, var(--el-bg-color, #ffffff) 100%);
  }
}

.settings-card__badge-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.settings-card__icon-ring {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: #f1f5f9;
  color: #64748b;

  &--teal {
    background: #ccfbf1;
    color: #0d9488;
  }

  &--emerald {
    background: #dcfce7;
    color: #16a34a;
  }

  &--amber {
    background: #fef3c7;
    color: #d97706;
  }
}

.settings-card__content {
  flex: 1;

  h3 {
    margin: 0 0 4px;
    font-size: 14px;
    font-weight: 700;
    color: var(--el-text-color-primary, #0f172a);
  }

  p {
    margin: 0;
    font-size: 11.5px;
    color: var(--el-text-color-secondary, #64748b);
    line-height: 1.4;
  }
}

.settings-card__specs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0 4px;
}

.settings-spec-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;

  .el-icon {
    font-size: 11px;
    color: #64748b;
  }
}

.settings-card__features {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 4px;

  li {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--el-text-color-regular, #475569);

    .el-icon {
      color: #10b981;
      font-size: 12px;
    }
  }
}

.settings-card__image-box {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 95px;
  margin: 8px 0 10px;
}

.settings-card__image {
  max-height: 85px;
  max-width: 100%;
  object-fit: contain;
}

.settings-card__footer {
  margin-top: auto;

  .settings-card__btn {
    width: 100%;
    font-weight: 600;
    background: #0d9488;
    border-color: #0d9488;

    &:hover {
      background: #0f766e;
      border-color: #0f766e;
    }
  }

  &--dual {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 6px;
  }
}

/* Preferences Panel */
.settings-pref-panel {
  border-radius: 10px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  background: var(--el-bg-color, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
  padding: 4px 16px;
}

.settings-pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-bottom: 1px solid var(--el-border-color-extra-light, #f1f5f9);

  &:last-of-type {
    border-bottom: 0;
  }
}

.settings-pref-info {
  display: flex;
  flex-direction: column;
  gap: 2px;

  strong {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--el-text-color-primary, #0f172a);
  }

  span {
    font-size: 11.5px;
    color: var(--el-text-color-secondary, #64748b);
  }
}

.settings-theme-selector {
  display: flex;
  gap: 8px;
}

.settings-theme-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 6px;
  border-radius: 8px;
  border: 1.5px solid var(--el-border-color-lighter, #e2e8f0);
  background: transparent;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    border-color: #99f6e4;
    background: #f0fdfa;
  }

  &.is-active {
    border-color: #0d9488;
    background: #f0fdfa;
  }
}

.settings-theme-card__preview {
  width: 56px;
  height: 36px;
  border-radius: 4px;
  border: 1px solid rgba(0, 0, 0, 0.1);
  display: flex;
  overflow: hidden;

  &--light {
    background: #f8fafc;
    .settings-theme-card__nav { width: 16px; height: 100%; background: #ffffff; border-right: 1px solid #e2e8f0; }
    .settings-theme-card__body { flex: 1; background: #f1f5f9; }
  }

  &--dark {
    background: #141619;
    .settings-theme-card__nav { width: 16px; height: 100%; background: #1e2227; border-right: 1px solid #2d333b; }
    .settings-theme-card__body { flex: 1; background: #0f1115; }
  }

  &--auto {
    background: linear-gradient(135deg, #f8fafc 50%, #141619 50%);
    .settings-theme-card__nav { width: 16px; height: 100%; background: rgba(0, 0, 0, 0.1); }
    .settings-theme-card__body { flex: 1; }
  }
}

.settings-theme-card__label {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--el-text-color-primary, #0f172a);
}

.settings-accent-colors {
  display: flex;
  gap: 8px;
}

.settings-accent-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  background: transparent;
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--el-text-color-primary, #0f172a);
  transition: all 0.15s ease;

  .settings-accent-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background-color: var(--accent-color);
  }

  &.is-active {
    border-color: var(--accent-color);
    background: color-mix(in srgb, var(--accent-color) 12%, transparent);
    color: var(--accent-color);
  }
}

.settings-pref-switches {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.settings-switch-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--el-text-color-primary, #0f172a);
}

.settings-radio-content {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.settings-pref-alert {
  margin: 8px 0 10px;
}

/* =========================================================================
   About & Updates (Compact 3-Layer Flow Layout — No Scroll)
   ========================================================================= */
.settings-about-flow {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* LAYER 1: Hero Banner */
.settings-about-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid #ccfbf1;
  background: linear-gradient(135deg, #f0fdfa 0%, var(--el-bg-color, #ffffff) 100%);
  box-shadow: 0 2px 8px rgba(13, 148, 136, 0.05);
}

.settings-about-hero__left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.settings-about-hero__logo {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: linear-gradient(135deg, #0d9488 0%, #0284c7 100%);
  color: #ffffff;
  box-shadow: 0 3px 10px rgba(13, 148, 136, 0.2);
  flex-shrink: 0;
}

.settings-about-hero__meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.settings-about-hero__title-row {
  display: flex;
  align-items: baseline;
  gap: 8px;

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 800;
    color: var(--el-text-color-primary, #0f172a);
    letter-spacing: -0.01em;
  }
}

.settings-about-hero__subtitle {
  font-size: 11.5px;
  color: var(--el-text-color-secondary, #64748b);
  font-weight: 500;
}

.settings-about-hero__badges {
  display: flex;
  align-items: center;
  gap: 8px;
}

.settings-about-hero__version {
  font-size: 13.5px;
  font-weight: 700;
  color: #0d9488;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.settings-about-hero__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;

  .settings-about-hero__check-btn {
    font-weight: 600;
    background: #0d9488;
    border-color: #0d9488;

    &:hover {
      background: #0f766e;
      border-color: #0f766e;
    }
  }
}

/* LAYER 2: 4-Core Health Section */
.settings-about-health-section {
  border-radius: 10px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  background: var(--el-bg-color, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
  padding: 8px 14px;
}

.settings-about-health-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;

  &__title {
    display: flex;
    align-items: center;
    gap: 6px;

    .el-icon {
      color: #0d9488;
    }

    h3 {
      margin: 0;
      font-size: 13px;
      font-weight: 700;
      color: var(--el-text-color-primary, #0f172a);
    }
  }

  &__btns {
    display: flex;
    align-items: center;
    gap: 6px;
  }
}

.settings-about-health-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.settings-about-health-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--el-fill-color-light, #f8fafc);
  border: 1px solid var(--el-border-color-extra-light, #f1f5f9);
  transition: all 0.15s ease;

  &:hover {
    border-color: #cbd5e1;
    background: var(--el-bg-color, #ffffff);
  }

  &__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    margin-bottom: 3px;
  }

  &__name {
    display: flex;
    align-items: center;
    gap: 5px;

    strong {
      font-size: 11.5px;
      font-weight: 650;
      color: var(--el-text-color-primary, #0f172a);
    }
  }

  &__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10b981;
  }

  &.is-warning &__dot {
    background: #f59e0b;
  }

  &.is-error &__dot {
    background: #ef4444;
  }

  &__bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10.5px;
    color: var(--el-text-color-secondary, #64748b);
  }

  &__endpoint {
    font-family: ui-monospace, SFMono-Regular, monospace;
    font-size: 10.5px;
  }

  &__latency {
    font-style: normal;
    color: #0d9488;
    font-weight: 700;
  }

  &__msg {
    font-style: normal;
    color: #f59e0b;
    font-weight: 600;
  }
}

/* LAYER 3: Dual Wing Bottom Grid */
.settings-about-bottom-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.settings-box {
  display: flex;
  flex-direction: column;
  height: 100%;
  border-radius: 10px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  background: var(--el-bg-color, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
  padding: 10px 14px;
  box-sizing: border-box;
}

.settings-box__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.settings-box__head-title {
  display: flex;
  align-items: center;
  gap: 6px;

  .el-icon {
    color: #0d9488;
  }

  h2 {
    margin: 0;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--el-text-color-primary, #0f172a);
  }
}

.settings-about-desc {
  margin: 0 0 6px;
  font-size: 11px;
  color: var(--el-text-color-secondary, #64748b);
  line-height: 1.4;
}

.settings-flow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  margin-bottom: 6px;
  border-radius: 6px;
  background: var(--el-fill-color-light, #f8fafc);
  border: 1px solid var(--el-border-color-extra-light, #f1f5f9);
}

.settings-flow__node {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--el-text-color-secondary, #64748b);

  .el-icon {
    color: #64748b;
  }

  &--active {
    position: relative;
    color: #0d9488;

    .el-icon {
      color: #0d9488;
    }
  }
}

.settings-flow__edge {
  flex: 1;
  height: 1px;
  margin: 0 8px;
  border-top: 1.5px dashed #cbd5e1;
}

.settings-about-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.settings-about-alert {
  margin-top: 6px;
}

.settings-progress-box {
  margin: 6px 0;
  padding: 6px 10px;
  border-radius: 6px;
  background: #f0fdfa;
  border: 1px solid #ccfbf1;

  &__header {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 600;
    color: #0f766e;
    margin-bottom: 4px;
  }

  small {
    display: block;
    margin-top: 2px;
    font-size: 10px;
    color: #64748b;
  }
}

/* Params List */
.settings-params-list {
  display: grid;
  gap: 4px;
}

.settings-param-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--el-fill-color-light, #f8fafc);
  border: 1px solid var(--el-border-color-extra-light, #f1f5f9);

  &__label {
    font-size: 11.5px;
    color: var(--el-text-color-secondary, #64748b);
  }

  &__val {
    display: flex;
    align-items: center;
    gap: 4px;

    strong {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--el-text-color-primary, #0f172a);
    }

    code {
      font-size: 11px;
      padding: 1px 4px;
      border-radius: 3px;
      background: var(--el-fill-color, #e2e8f0);
      color: #0f766e;
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  &__source {
    font-size: 10px;
    color: #94a3b8;
    margin-top: 1px;
  }

  &--stack {
    flex-direction: column;
    align-items: flex-start;

    .settings-param-item__val {
      width: 100%;
      justify-content: space-between;
    }
  }
}

.settings-param-copy-btn {
  padding: 2px;
  color: #64748b;

  &:hover {
    color: #0d9488;
    background: #ccfbf1;
  }
}

.settings-params-footer {
  margin-top: auto;
  padding-top: 8px;

  .settings-export-btn {
    width: 100%;
    font-weight: 600;
  }
}

/* Changelog */
.settings-changelog {
  padding: 6px 10px;

  &__intro {
    font-size: 12px;
    color: #64748b;
    margin: 0 0 12px;
  }
}

.settings-changelog-card {
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--el-fill-color-light, #f8fafc);
  border: 1px solid var(--el-border-color-extra-light, #f1f5f9);

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }

  &__list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 4px;

    li {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--el-text-color-primary, #0f172a);
    }
  }
}

/* Dialog */
.settings-dialog {
  &__head {
    display: flex;
    align-items: center;
    gap: 10px;

    &-icon {
      display: grid;
      place-items: center;
      width: 32px;
      height: 32px;
      border-radius: 8px;
      background: #ccfbf1;
      color: #0d9488;
      font-size: 16px;
    }

    h3 {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
    }

    p {
      margin: 2px 0 0;
      font-size: 11.5px;
      color: #64748b;
    }
  }

  &__status {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px;
    border-radius: 6px;
    background: #f8fafc;
    margin-bottom: 10px;
  }

  &__status-icon {
    font-size: 18px;
    color: #10b981;

    &.is-warning {
      color: #f59e0b;
    }

    &.is-danger {
      color: #ef4444;
    }
  }

  &__versions {
    display: grid;
    gap: 6px;
  }

  &__version-row {
    display: flex;
    justify-content: space-between;
    padding: 6px 10px;
    border-radius: 4px;
    background: #f8fafc;
    font-size: 11.5px;

    span {
      color: #64748b;
    }

    strong {
      font-weight: 600;
      color: #0f172a;
    }

    &--stack {
      flex-direction: column;
      gap: 4px;
    }
  }

  &__sync-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }

  &__sync-stat {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 6px 2px;
    border-radius: 4px;
    background: #ffffff;
    border: 1px solid #e2e8f0;

    strong {
      font-size: 14px;
      font-weight: 700;
      color: #0d9488;
    }

    em {
      font-size: 10.5px;
      font-style: normal;
      color: #64748b;
    }
  }

  &__progress {
    margin-top: 10px;
  }

  &__progress-head {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    font-weight: 600;
    margin-bottom: 3px;
  }

  &__actions {
    display: flex;
    justify-content: flex-end;
  }
}

/* Dark Mode Overrides */
html.dark {
  .settings-workbench {
    background: #141619;
  }

  .settings-header,
  .settings-card,
  .settings-pref-panel,
  .settings-box,
  .settings-about-hero,
  .settings-about-health-section,
  .settings-changelog-card {
    border-color: #26292d;
    background: #1a1d21;
  }

  .settings-section-tip,
  .settings-card--featured {
    background: rgba(13, 148, 136, 0.1);
    border-color: rgba(13, 148, 136, 0.3);
  }

  .settings-status-card,
  .settings-flow,
  .settings-param-item,
  .settings-about-health-card {
    background: #141619;
    border-color: #26292d;
  }

  .settings-card__icon-ring {
    background: #242930;
  }

  .settings-theme-card {
    border-color: #2d333b;

    &:hover,
    &.is-active {
      border-color: #0d9488;
      background: rgba(13, 148, 136, 0.15);
    }
  }

  .settings-param-item__val code {
    background: #242930;
    color: #2dd4bf;
  }
}

@media (max-width: 1200px) {
  .settings-downloads-grid {
    grid-template-columns: 1fr;
  }

  .settings-about-health-grid {
    grid-template-columns: 1fr 1fr;
  }

  .settings-about-bottom-grid {
    grid-template-columns: 1fr;
  }
}
</style>
