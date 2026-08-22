export type OrganizationEditorMode = 'create' | 'edit'

export interface OrganizationFilters {
  keyword: string
  enabled: '' | 'true' | 'false'
  type: '' | 'HEADQUARTERS' | 'FACTORY'
}

export interface OrganizationEditorSubmission {
  code: string
  name: string
  type: 'HEADQUARTERS' | 'FACTORY'
  version: number
}
