import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { translateStaticText, translateText } from './appLanguage'

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url))

function collectSourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    const stats = statSync(path)

    if (stats.isDirectory()) {
      if (['node_modules', 'dist', 'build', 'out'].includes(name)) return []
      return collectSourceFiles(path)
    }

    if (/\.(vue|ts)$/u.test(name) && !/\.test\.ts$/u.test(name)) {
      return [path]
    }

    return []
  })
}

function collectStaticTextCallsWithChinese(): Array<{ file: string; phrase: string }> {
  const patterns = [
    /\btext\(\s*'([^']*[\u4e00-\u9fff][^']*)'\s*\)/gu,
    /\btext\(\s*"([^"]*[\u4e00-\u9fff][^"]*)"\s*\)/gu,
  ]
  const seen = new Set<string>()
  const phrases: Array<{ file: string; phrase: string }> = []

  for (const file of collectSourceFiles(sourceRoot)) {
    const source = readFileSync(file, 'utf8')

    for (const pattern of patterns) {
      let match: RegExpExecArray | null
      while ((match = pattern.exec(source))) {
        const phrase = match[1]
        const key = `${file}\u0000${phrase}`
        if (seen.has(key)) continue
        seen.add(key)
        phrases.push({ file, phrase })
      }
    }
  }

  return phrases
}

describe('appLanguage', () => {
  it('uses Invoice compare labels for the Jessca home overview text', () => {
    expect(translateText('app.home.metricExcelDetail', 'zh-CN')).toContain('jessica - Invoice 核对')
    expect(translateText('app.home.serviceFilesStatus', 'zh-CN')).toBe('jessica - Invoice 核对')
  })

  it('translates common upload and automation page text in English mode', () => {
    const phrases = [
      '释放文件',
      '不支持的文件格式：demo.txt',
      '只上传 1 个，支持 .xls / .xlsx',
      '只上传 1 个，支持 .xls / .xlsx / .xlsm',
      '只上传 1 个，需包含 Result Set',
      '文件上传',
      '处理进度',
      '网页自动化',
      '选择自动化入口，上传 Excel 并启动本地浏览器执行',
      '搜索入口名称或标签',
      '运行模式',
      '进入场景',
      '详情',
      '没有匹配的自动化入口',
      '请调整搜索条件，或联系管理员添加新的自动化场景。',
      '万代shipping 自动化',
      'Infor Nexus 万代运输业务自动化',
      '进入 https://network.infornexus.com，后续承接万代本地直连浏览器自动化链路。',
      'released Bulk 自动化',
      'Infor Nexus released Bulk 自动化流程',
      '请返回 Jane - Infornexus 页面重新选择场景。',
      '当前入口不存在，请返回 Jane - Infornexus 页面重新进入。',
      '请返回 Eric - Infornexus 页面重新选择场景。',
      '当前入口不存在，请返回 Eric - Infornexus 页面重新进入。',
      '先登录 Infor Nexus 并进入 released Bulk 场景，后续页面操作会继续在这个独立场景里扩展。',
      '上传 Excel 后启动可视浏览器，读取第二列 10 位 ID 并在 Infor Nexus 自动搜索、勾选和添加。',
      'Invoice 自动下载',
      'Excel Invoice 批量下载',
      '上传 Excel 后按 Invoice Number 发起请求下载，并保存到指定本机目录。',
      '请求下载 Invoice PDF',
      '下载保存目录',
      '选择 Invoice 下载保存目录',
      '上传 Excel 并下载 Invoice PDF',
      '等待上传 Excel 并填写下载保存目录。',
      '正在上传 Excel 并发起 Invoice PDF 请求下载...',
      '搜索并添加 Infornexus ID',
      '本机执行器会读取 Excel 第二列 ID，登录 Infor Nexus 后自动搜索、勾选和添加。',
      '上传 Excel 并执行自动搜索添加',
      '待命',
      '未就绪',
      '执行中',
      '发送中',
      '未完成',
      '异常',
      '等待上传 Excel，并执行 Infornexus 自动搜索添加。',
      '本机执行器尚未就绪，请先启动执行器后再试。',
      '正在上传 Excel，并启动 Infornexus 自动搜索添加...',
      '本地执行失败，HTTP 500。',
      'Infornexus 自动搜索添加完成。已处理 2/3 个 ID。',
      '本地执行异常：网络错误',
      '2 组必传',
      '3 组必传 + 2 组可选',
      '选择 Bulk 类型',
      'Unreleased Bulk 和 released Bulk 会进入不同的浏览器自动化逻辑。',
      '等待选择 Excel 文件。',
      'demo.xlsx 已选择，等待启动。',
    ]

    for (const phrase of phrases) {
      expect(translateStaticText(phrase, 'en-US')).not.toBe(phrase)
    }
  })

  it('translates Inspection Report formats and Packing List PDF guidance', () => {
    const expectedTranslations = new Map([
      [
        '支持 .xls / .xlsx；请包含 PO、PO NUMBER、PO# 或 PO号列',
        'Supports .xls / .xlsx. Include a PO, PO NUMBER, or PO# column.',
      ],
      [
        '请选择 .xls / .xlsx 文件；不支持 .xlsm。',
        'Choose a .xls or .xlsx file. .xlsm is not supported.',
      ],
      ['上传 Packing List PDF（可多选）', 'Upload Packing List PDFs (multiple)'],
      [
        '点击或拖入一份或多份 Packing List PDF',
        'Click or drop one or more Packing List PDFs',
      ],
      [
        'Packing List PDF 需包含 Shipment Number、Invoice Number、Total Quantity、Total Cartons 与 Ex-Factory Date；请勿上传 TC INV 或 Commercial Invoice。',
        'Packing List PDFs must include Shipment Number, Invoice Number, Total Quantity, Total Cartons, and Ex-Factory Date. Do not upload TC INV or Commercial Invoice files.',
      ],
      ['已选择 2 份 Packing List PDF', '2 Packing List PDFs selected'],
      ['2 份 Packing List PDF', '2 Packing List PDFs'],
    ])

    for (const [phrase, translation] of expectedTranslations) {
      expect(translateStaticText(phrase, 'en-US')).toBe(translation)
    }
  })

  it('translates Jessca and process history visible text in English mode', () => {
    const expectedTranslations = new Map([
      ['下载历史结果', 'Download History Results'],
      ['查看近30天已归档的历史结果', 'View archived results from the last 30 days'],
      ['当前模块未配置历史结果页', 'No history results page is configured for this module'],
      ['历史结果', 'History Results'],
      ['可下载结果', 'Downloadable Results'],
      ['当前页', 'Current Page'],
      ['全部模块', 'All Modules'],
      ['工作区', 'Workspace'],
      ['全部工作区', 'All Workspaces'],
      ['远端读取失败，当前显示本机缓存', 'Remote loading failed. Showing local cache.'],
      ['远端不可用，当前为本机缓存回退模式', 'Remote history is unavailable. Local cache fallback is active.'],
      ['待归档结果（本机）', 'Pending Archive Results (Local)'],
      ['清空本机记录', 'Clear Local Records'],
      ['正在读取历史结果', 'Loading history results'],
      ['近30天暂无已归档结果', 'No archived results in the last 30 days'],
      ['处理时间', 'Processed At'],
      ['摘要', 'Summary'],
      ['输入文件', 'Input Files'],
      ['大小', 'Size'],
      ['操作', 'Actions'],
      ['未知人员', 'Unknown Person'],
      ['未知人员历史页', 'Unknown person history page'],
      ['历史结果读取失败', 'Failed to load history results'],
      ['历史结果文件下载失败', 'Failed to download history result file'],
      ['支持 .pdf', 'Supports .pdf'],
      ['支持 .pdf，最多 20 个', 'Supports .pdf, up to 20 files'],
      ['文件处理结果', 'File Processing Results'],
      ['TC INV 处理结果', 'TC INV Processing Results'],
      ['输出文件', 'Output File'],
      ['处理信息', 'Processing Details'],
      ['生成完成', 'Generation completed'],
      ['生成失败', 'Generation failed'],
      ['生成失败，请重试', 'Generation failed. Please try again.'],
      ['文件处理失败，请重试', 'File processing failed. Please try again.'],
      ['批次生成失败，请重试', 'Batch generation failed. Please try again.'],
      ['重试失败，请稍后再试', 'Retry failed. Please try again later.'],
      ['请核对该 PDF 后重试', 'Check this PDF and try again.'],
      ['请先上传至少 1 个 TC INV PDF，再开始生成。', 'Upload at least one TC INV PDF before generating.'],
      ['一次最多选择 20 个 TC INV PDF，已忽略其余 3 个。', 'You can select up to 20 TC INV PDFs. 3 additional files were ignored.'],
      ['生成完成：成功 2 个。', 'Generation completed: 2 succeeded.'],
      ['批次生成完成：成功 1 个，失败 1 个。', 'Batch generation completed: 1 succeeded, 1 failed.'],
      ['生成失败：2 个文件均未生成。', 'Generation failed: none of the 2 files were generated.'],
      ['核对中...', 'Reconciling...'],
      ['请先补齐必传文件，再开始核对。', 'Upload all required files before reconciling.'],
      ['下载结果失败，请稍后重试', 'Failed to download the result. Please try again later.'],
      ['匹配数量', 'Matched Count'],
      ['异常诊断', 'Exception Diagnostics'],
      ['TC核对记录', 'TC Compare Records'],
      ['TC异常', 'TC Exceptions'],
    ])

    for (const [phrase, expected] of expectedTranslations) {
      const translated = translateStaticText(phrase, 'en-US')

      expect(translated).toBe(expected)
      expect(translated).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('translates automation account profile manager dynamic text in English mode', () => {
    const expectedTranslations = new Map([
      ['请先填写账号和密码；编辑已有账号时可留空保持原密码。', 'Fill in the account and password first. When editing an existing account, leave the password blank to keep the current password.'],
      ['密码已安全保存', 'Password saved securely'],
      ['密码无法解密，请编辑并重新保存', 'Password cannot be decrypted. Edit and save it again.'],
      ['尚未保存密码', 'No password saved'],
      ['原密码无法解密，请重新输入', 'Original password cannot be decrypted. Re-enter it.'],
      ['密码已安全保存，留空表示不修改', 'Password saved securely. Leave blank to keep it unchanged.'],
      ['编辑账号档案', 'Edit Account Profile'],
      ['新增账号档案', 'New Account Profile'],
      ['保存修改', 'Save Changes'],
      ['保存账号', 'Save Account'],
    ])

    for (const [phrase, expected] of expectedTranslations) {
      const translated = translateStaticText(phrase, 'en-US')

      expect(translated).toBe(expected)
      expect(translated).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('translates inspection report dynamic factory counts in English mode', () => {
    expect(translateStaticText('已从账号读取 3 个工厂', 'en-US')).toBe('Loaded 3 factories from the account')
  })

  it('translates every static Chinese text() call in English mode', () => {
    const untranslated = collectStaticTextCallsWithChinese()
      .map(({ file, phrase }) => ({
        file,
        phrase,
        translated: translateStaticText(phrase, 'en-US'),
      }))
      .filter(({ phrase, translated }) => translated === phrase || /[\u4e00-\u9fff]/u.test(translated))

    expect(untranslated).toEqual([])
  })

  it('translates second-batch business page text in English mode', () => {
    const phrases = [
      'Release/Unrelease + 国家区域统计 → 标准成品表',
      '上传国家/区域统计文件',
      'BOM汇总',
      '多 BOM 文件 + Pack 映射 → MAIN COMPONENT 汇总',
      'PRODUCTION核对',
      'T1 PRODUCTION × BOM汇总 → PRODUCTION差异核对',
      'OUTBOUND核对',
      'T1 OUTBOUND × TMS 报表 → 出库差异核对',
      '核对进度',
      '检查 C-D-E-F、材料多缺并计算料率',
      'BOM汇总 生成的材料清单',
      '包含 Result Set 的 TMS 报表',
      'SAP BTP 自动化流程',
      '数据核对',
      '内销对账单数据写入',
      'Turnover数据写入',
      '追加进度',
      '写入进度',
      '写入中...',
      '追加中...',
      'iPLEX 导出表',
      'Turnover Excel',
      'Sample/Bulk 来源文件',
      '可一次上传多个合并Sample、合并BULK工作簿，按上传顺序追加缺失行',
      '内销对账单',
      '外部 Electron 子应用',
      '刷新状态',
      '启动应用',
      '模块详情',
      '基本信息',
      '模块 ID',
      '模块名称',
      '接入方式',
      '部署信息',
      '入口文件',
      '运行状态',
      '备注',
      '部署时请保留完整运行时目录',
      '当前状态',
      'Electron 子应用',
      '已检测到 Infornexus 外部应用。',
      '未找到 Infornexus 整包，请确认 external-apps/infornexus 目录完整。',
      '读取状态失败',
      'Infornexus 已启动。',
      '启动失败',
      '未读取',
      '整包缺失',
      '网页数据爬取',
      'adidas 材料数据收集器',
      '通过外部浏览器登录后自动监听 Materials 接口，批量采集并本地落盘。',
      '打开外部浏览器',
      '操作提示',
      '运行流程',
      '采集方式',
      '浏览器监听',
      '外部 Edge/Chrome 登录后监听 Materials 接口响应',
      '保存策略',
      '自动落盘',
      '默认每 2000 条保存 JSON 与 CSV 双格式',
      '恢复能力',
      '断点续传',
      '本地保存去重 ID 与待保存批次，支持恢复',
      '采集器运行在外部浏览器窗口中，不会在主应用里直接请求 adidas 页面。',
      '登录入口、账号权限和 Materials 列表页路径都按业务实际操作为准。',
      '采集结束前先保存当前批次，避免剩余数据只在内存里。',
      '打开外部 Edge/Chrome，在右侧"网页地址"输入登录入口并前往',
      '在外部浏览器里完成账号登录，并按正常路径进入 Materials 列表页',
      '进入 Materials 列表页，确认右上角显示"接口捕获：已启用"',
      '点击"获取当前页"或"开始自动翻页"',
      '结束前点击"保存当前批次"，避免剩余数据未落盘',
      '打开 adidas 外部浏览器失败',
      'adidas 外部浏览器已在运行',
      'adidas 外部浏览器已打开',
      '内销对账单数据写入',
      'Turnover数据写入',
      '来源提取行',
      'Sample 行',
      'Bulk 行',
      '重复跳过',
      '相似已追加',
      '目标处理行',
      '排除行',
      '排除列',
      'QTY 合计',
      'Purchase 合计',
      'Sales 含税合计',
      '诊断项',
      '源行',
      '写入行',
      'Sales 写入',
      'Purchase 写入',
      '清空旧行',
      'Infornexus 子应用',
      '当前运行环境不支持外部子应用管理',
      '当前运行环境不支持启动外部子应用',
      '本机后台启动器版本过旧，缺少 adidas 网页端启动接口。请重启或更新后台启动器后再试。',
      '无法一键启动本机后台启动器。请确认已安装新版 TOS，且浏览器允许打开 tos://automation/launcher/start。',
      '本机启动器请求失败，HTTP 500',
    ]

    for (const phrase of phrases) {
      const translated = translateStaticText(phrase, 'en-US')

      expect(translated).not.toBe(phrase)
      expect(translated).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('translates settings, system menu, and release update page text in English mode', () => {
    const phrases = [
      '系统',
      '版本更新记录',
      '查看每次更新影响的页面和内容',
      '语言、版本更新与自动化助手',
      '更新管理中心',
      '检查、下载与安装桌面客户端更新',
      '下载中',
      '检查更新',
      '下载更新',
      '安装中...',
      '安装并重启',
      '免安装版',
      '桌面客户端更新',
      '当前运行在服务器 / 浏览器环境，桌面客户端会显示自动更新能力。',
      '系统更新下载中',
      '下载中心',
      '根据您的使用场景，选择部署桌面完整端或安装网页轻量级扩展',
      '独立桌面客户端套件',
      'TOS 桌面端轻量安装器',
      '在线下载',
      '体积轻巧，首选安装。在线从 MinIO 自动下载完整组件。',
      '获取中...',
      '安全下载轻量安装器',
      'TOS 桌面端全量部署包',
      '离线全量',
      '集成完整运行环境，完全离线一键部署，适合物理内网环境。',
      '安全下载离线全量包',
      '免安装绿色便携版',
      '绿色便携',
      '解压即用，无缝集成运行组件。',
      '准备中...',
      '获取免安装版',
      '网页自动化助手',
      'TOS 网页桥接小助手',
      '浏览器专属',
      '专为 Web 浏览器打造的轻量级桥接组件，网页端直连调度。',
      '极速轻量：免去客户端安装',
      '即开即用：网页与本机无缝桥接',
      '安全隔离：严格鉴权防越权',
      '极速下载助手扩展',
      '线上连接中',
      '当前运行于 Web 服务器 / 浏览器沙盒中。当您登录桌面客户端时，本面板将自动启用增量更新检测。',
      '云端服务',
      '网页应用',
      '运行参数',
      '轻量安装器版本',
      '离线全量包版本',
      '网页小助手版本',
      '预览参考',
      '自动化助手安装包',
      '新用户安装后即可在浏览器页面启动本机自动化助手。',
      '下载安装包',
      '版本与环境',
      '已打开自动化助手安装包下载。',
      '自动化助手安装包下载失败',
      'TOS 自动化助手更新',
      '优先检查并热更新本机小助手功能模块；如果提示壳子版本过旧，请到下载中心安装最新完整包。',
      '功能模块热更新',
      '已检查',
      '已更新',
      '已最新',
      '待切换',
      '受限',
      '检查并热更新功能模块',
      '自动化功能模块热更新完成。',
      '自动化功能模块已经是最新。',
      '探索我们每一次的演进：功能迭代、页面优化与系统修复。',
      '刷新记录',
      '总计记录数',
      '涉及页面',
      '最新版本',
      '暂无相关记录',
      '当前筛选条件下没有找到版本更新日志。',
      '本次更新带来了一些性能提升与细节优化。',
      '全局通用',
      '获取版本记录失败，请检查网络后重试。',
      '本地版本说明',
      '后端未连接，当前显示本地版本说明。',
      '无法连接后端服务',
      '版本更新记录页本地 fallback 支持展示内置历史版本记录。',
      '修复 Draft & Packing List 核对结果中 Goods Description 误带入 PDF 免责声明和页码的问题。',
      '修复版本更新记录页在浏览器模式且后端未启动时显示 Failed to fetch 的问题，改为展示本地版本说明。',
      '优化处理记录面板为内部滚动，避免长记录撑高页面。',
      '修正 Draft & Packing List 核对结果中字段缺失状态，只显示“需反馈”，不再附带 Nydia。',
      '优化 Draft & Packing List 核对结果分隔行样式，组间空白行改用浅色填充，避免误判为空白问题行。',
      '重建 Work Sales 明细',
      'Work Sales 改为从 BULK Sales 导出表重建 TURNOVER 的 Turnover Details 明细，目标表旧明细会先清空再按源行写入。',
      '断点续跑',
      '继续未完成',
      '只重试失败',
      '待继续',
      '暂无可续跑批次',
      '上传执行后，如果中途失败或中断，这里会出现“继续未完成”。',
      '请先上传 Excel 文件，文件需包含 PO# 和 Invoice# 列。',
      '请先上传 Excel 文件，文件需包含 INVOICE NUMBER 和 STATUS 列。',
      '请先选择或填写下载保存目录。',
      '无法解析响应。',
      '自动化执行失败。',
      '自动化执行异常。',
      '本机执行器缺少当前自动化接口，系统已同步最新自动化逻辑但接口仍不可用。请确认服务器 automation-modules 模块包已发布，或重启本机自动化执行器后再试。',
      '没有可继续的自动下载箱单批次。',
      '请先选择自动下载箱单 Excel。',
    ]

    for (const phrase of phrases) {
      const translated = translateStaticText(phrase, 'en-US')

      expect(translated).not.toBe(phrase)
      expect(translated).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
