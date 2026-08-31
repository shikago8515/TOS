/**
 * Pure Web pages must not act as a trusted local evidence helper.
 *
 * Helper registration, polling and evidence submission require a short-lived
 * `Authorization: Helper` credential bound to an approved device key. Browser
 * sessions only hold the signed-in user's portal session, so forwarding local
 * launcher logs from here would either fail authentication or weaken the
 * device boundary. The installed Electron helper owns that authenticated
 * transport after the user completes device pairing.
 *
 * Keep the installer as a compatibility no-op while older application entry
 * points still call it. It must never probe localhost, register a helper, poll
 * requests or submit evidence.
 */
export function installWebEvidenceRelay(_isActive: () => boolean): () => void {
  return () => undefined
}
