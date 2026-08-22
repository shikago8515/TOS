// Compatibility facade for local tests and older packaging scripts. Runtime
// wiring imports the modular helper from run-observer-helper/index.mjs.
export { collectEvidencePage, validateEvidenceRequest } from './run-observer-helper/collector.mjs'
export { buildTosSourceRegistry, publicSourceRegistry } from './run-observer-helper/registry.mjs'
