import { describe, expect, it } from 'vitest'
import { shouldRunAutomaticShippingPdfReconciliation } from './shippingPdfReconciliationTrigger'

describe('shouldRunAutomaticShippingPdfReconciliation', () => {
  it('runs for a partial executor result when Shipment Scan opened and at least one PDF exists', () => {
    expect(shouldRunAutomaticShippingPdfReconciliation({
      shipmentScanOpened: true,
      previewPdfArtifactCount: 1,
    })).toBe(true)
  })

  it.each([
    { shipmentScanOpened: false, previewPdfArtifactCount: 1 },
    { shipmentScanOpened: true, previewPdfArtifactCount: 0 },
  ])('does not run without Shipment Scan or PDF material', (input) => {
    expect(shouldRunAutomaticShippingPdfReconciliation(input)).toBe(false)
  })
})
