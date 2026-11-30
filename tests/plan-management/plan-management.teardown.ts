import { test as teardown } from '@playwright/test';
import { resetAfterRun } from './support/plan-data';

/**
 * Plan Management suite, after every case (also when cases failed or the run stopped early): deletes the temporary
 * organization and resets every plan to the defaults recorded before the run, when the last case did not.
 */
teardown('reset the plans to their defaults', async ({ browser }) => {
  teardown.setTimeout(10 * 60_000);
  await resetAfterRun(browser);
});
