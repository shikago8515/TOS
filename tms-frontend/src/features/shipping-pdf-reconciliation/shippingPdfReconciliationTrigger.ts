export interface AutomaticShippingPdfReconciliationTriggerInput {
  shipmentScanOpened: boolean
  previewPdfArtifactCount: number
}

export function shouldRunAutomaticShippingPdfReconciliation(
  input: AutomaticShippingPdfReconciliationTriggerInput,
): boolean {
  return input.shipmentScanOpened
    && input.previewPdfArtifactCount > 0
}
