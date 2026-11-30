import { test as setup } from '@playwright/test';
import { prepareBaseline } from './support/plan-data';

/**
 * Plan Management suite, before the cases: puts back what an earlier, unfinished run changed, deletes its temporary
 * organization and records the plans as the defaults the suite restores (see support/plan-data.ts).
 */
setup('record the default plans', async ({ browser }) => {
  setup.setTimeout(10 * 60_000);
  await prepareBaseline(browser);
});
