import { computed, reactive, watch } from 'vue'

export type WorkbookFontFamily = 'system' | 'arial' | 'aptos'
export type WorkbookFontSize = 'compact' | 'standard' | 'large'
export type WorkbookColor = 'tos' | 'excel' | 'blue'

export interface WorkbookAppearance {
  fontFamily: WorkbookFontFamily
  fontSize: WorkbookFontSize
  color: WorkbookColor
}

const defaultAppearance: WorkbookAppearance = {
  fontFamily: 'system',
  fontSize: 'standard',
  color: 'tos',
}

const fontFamilies: Record<WorkbookFontFamily, string> = {
  system: 'Inter, "Segoe UI", "Microsoft YaHei", sans-serif',
  arial: 'Arial, "Microsoft YaHei", sans-serif',
  aptos: 'Aptos, Calibri, "Microsoft YaHei", sans-serif',
}

const fontSizes: Record<WorkbookFontSize, string> = {
  compact: '11px',
  standard: '12px',
  large: '14px',
}

const colors: Record<WorkbookColor, { accent: string; dark: string; soft: string; header: string }> = {
  tos: { accent: '#0b8d82', dark: '#08766e', soft: '#e9f8f6', header: '#f2f8f7' },
  excel: { accent: '#217346', dark: '#185c37', soft: '#e8f4ed', header: '#edf6f0' },
  blue: { accent: '#2563eb', dark: '#1d4ed8', soft: '#eff6ff', header: '#eef4ff' },
}

export function useWorkbookAppearance(storageKey: string) {
  const appearance = reactive<WorkbookAppearance>(loadAppearance(storageKey))
  const appearanceStyle = computed<Record<string, string>>(() => {
    const palette = colors[appearance.color]
    return {
      '--sheet-font-family': fontFamilies[appearance.fontFamily],
      '--sheet-font-size': fontSizes[appearance.fontSize],
      '--sheet-teal': palette.accent,
      '--sheet-teal-dark': palette.dark,
      '--sheet-teal-soft': palette.soft,
      '--sheet-header': palette.header,
    }
  })

  watch(appearance, (value) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(value))
    } catch {
      // Appearance persistence is optional in restricted embedded browsers.
    }
  }, { deep: true })

  return { appearance, appearanceStyle }
}

function loadAppearance(storageKey: string): WorkbookAppearance {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '{}') as Partial<WorkbookAppearance>
    return {
      fontFamily: stored.fontFamily && stored.fontFamily in fontFamilies ? stored.fontFamily : defaultAppearance.fontFamily,
      fontSize: stored.fontSize && stored.fontSize in fontSizes ? stored.fontSize : defaultAppearance.fontSize,
      color: stored.color && stored.color in colors ? stored.color : defaultAppearance.color,
    }
  } catch {
    return { ...defaultAppearance }
  }
}
