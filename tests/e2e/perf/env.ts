/**
 * Perf runs get their own ports by default (8031/5203) so they can run next to the E2E suite
 * (8011/5183) and the developer stack (8000/5173). Imported before `support/stack` reads them.
 */
process.env.E2E_API_PORT ??= '8031';
process.env.E2E_WEB_PORT ??= '5203';
// Failure artifacts never mix with the functional suite's folders.
process.env.E2E_OUTPUT_DIR ??= './perf-results/test-results';

export {};
