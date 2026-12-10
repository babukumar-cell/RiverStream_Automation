import { Locator, Page, expect as plainExpect } from '@playwright/test';
import { test, expect } from '../../src/fixtures/test.fixture';
import { Config } from '../../src/config/environment';
import { BillingPage, BillingPlan } from '../../src/pages/billing.page';
import { DowngradePlanDialog, DowngradeTarget, PendingDowngrade, change, downgradeButton, targetName } from '../../src/pages/downgrade.page';
import { OrganizationDetailsPage } from '../../src/pages/settings/organization-details.page';
import { OrganizationsPage } from '../../src/pages/settings/organizations.page';
import { PlanManagementPage } from '../../src/pages/settings/plan-management.page';
import { UsersPage } from '../../src/pages/settings/users.page';
import {
  PAID,
  TIERS,
  TierFacts,
  activePaidPlan,
  asDowngradeAdmin,
  addTempUser,
  asSuperAdmin,
  deleteTempUsers,
  dn,
  effectiveDatePattern,
  losses,
  lowerTargets,
  pickTarget,
  plans,
  readOrg,
  requires,
  signInAdmin,
  tempUser,
  usersOver,
} from './support/downgrade-plan-data';

/*
 * Source: requirement "Downgrade to a lower plan, including Free" (FDD docs/features/downgrade/REQUIREMENT.md, rules
 * DN-1 - DN-8) and Test Cases/Module_Wise_Test_Cases/20_Downgrade_Plan.xlsx (TC_DOWNGRADE_001 - 017).
 * Own suite (project downgrade-plan). Free Trial is not a downgrade target (by design, confirmed Dec 2026, although the
 * requirement text still mentions Free): only the lower paid plans are offered.
 *
 * On the organization of the Admin user PLAN_ADMIN_EMAIL, which must be on a paid plan (the Upgrade Plan suite
 * leaves it on Pro), in order (retries off: each step builds on the previous one):
 *   1. Super Admin: the Admin user's organization, its plan and limits; the plan limits (Plan Management)
 *   2. Super Admin chooses the organization (Settings > Organizations)
 *   3. Super Admin clicks Downgrade: the pop-up (plan, limits lowered, users to remove when needed, summary), the
 *      warning per plan, no Free Trial; schedules a downgrade and the downgrade details are captured (screenshots)
 *   4. Super Admin: Cancel downgrade > Keep downgrade (still scheduled), then Cancel downgrade > confirm: the current
 *      plan continues
 *   5. the Admin signs in
 *   6. the Admin downgrades (Billing), the Super Admin sees it; the last case cancels it again (DOWNGRADE_KEEP_PENDING
 *      =true leaves it scheduled)
 * What happens on the effective date (next billing cycle) cannot be produced in one run: those cases are manual.
 */

const VIDEO = { annotation: { type: 'video', description: 'Execution video attached to the report' } };
const note = (description: string) => test.info().annotations.push({ type: 'note', description });
const adminEmail = () => process.env.PLAN_ADMIN_EMAIL ?? '';
const planPattern = (p: DowngradeTarget) => (p === 'Free' ? 'Free( Trial)?' : p);

/**
 * Screenshot attached to the report. The pages scroll inside their own container, so a full-page screenshot only
 * shows what is in view: `focus` is scrolled into view first (the elements checked by expect are outlined in green).
 */
async function shot(page: Page, name: string, focus?: Locator): Promise<void> {
  if (focus) {
    await focus.first().evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
    await page.waitForTimeout(300);
  }
  const file = test.info().outputPath(`${name.replace(/[^\w.-]+/g, '_').slice(0, 80)}.png`);
  await page.screenshot({ path: file });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

/** The Current Subscription card (organization page and Billing): plan, badges, scheduled downgrade */
const subscriptionCard = (page: Page) => page.locator('main').getByText('Current Subscription', { exact: true });

/** The organization page of the run, as the Super Admin */
async function openOrg(page: Page): Promise<OrganizationDetailsPage> {
  requires(dn.orgId, "the Admin user's organization (TC_DOWNGRADE_001)");
  await asSuperAdmin(page);
  const details = new OrganizationDetailsPage(page);
  await details.goto(dn.orgId!);
  await plainExpect(details.subscriptionHeading).toBeVisible({ timeout: 30000 });
  return details;
}

/** Billing Overview of the Admin user */
async function openBilling(page: Page): Promise<BillingPage> {
  await asDowngradeAdmin(page);
  const billing = new BillingPage(page);
  await billing.goto();
  return billing;
}

/** The organization's paid plan at the start of the run; skips the step without one */
function currentPlan(): BillingPlan {
  requires(dn.orgId, "the Admin user's organization (TC_DOWNGRADE_001)");
  test.skip(!dn.currentPlan, 'Not run: the organization has no active paid plan (Starter, Growth or Pro), so there is nothing to downgrade.');
  return dn.currentPlan!;
}

/** Opens the downgrade pop-up (step 1 of 3) from the page's Downgrade button */
async function openDowngrade(page: Page): Promise<DowngradePlanDialog> {
  const button = downgradeButton(page);
  await expect(button, 'Downgrade button').toBeVisible({ timeout: 30000 });
  await button.click();
  const dialog = new DowngradePlanDialog(page);
  await dialog.waitForOpen();
  return dialog;
}

/** Names of the buttons on the page (attached as a note when an expected button is missing) */
async function buttonNames(page: Page): Promise<string> {
  return (await page.locator('main').getByRole('button').allInnerTexts()).map((t) => t.trim()).filter(Boolean).join(' | ');
}

/**
 * Step 2: the warning lists exactly the limits that drop, with the current and the new value (DN-3, DN-4):
 * "Moving from Pro to Growth lowers these limits", "Users 10 → 5", "Documents 1,000 → 400 / month",
 * "Retention 90 → 60 days (older files will be deleted)"
 */
async function checkLosses(dialog: DowngradePlanDialog, from: BillingPlan, to: DowngradeTarget): Promise<void> {
  const lost = losses(to);
  note(`${from} → ${to}: ${lost.length ? lost.map((l) => `${l.kind} ${l.from} → ${l.to}`).join(', ') : 'no limit drops'}.`);
  await expect(dialog.warningTitle).toHaveText(new RegExp(`^Moving from ${from} to ${planPattern(to)} lowers these limits$`));
  for (const kind of ['Users', 'Documents', 'Retention'] as const) {
    const loss = lost.find((l) => l.kind === kind);
    if (loss) await expect(dialog.limit(kind), `${to}: "${kind} ${loss.from} → ${loss.to}"`).toHaveText(change(loss.from, loss.to));
    else await plainExpect(dialog.limit(kind), `${to}: ${kind} does not drop, so it is not listed`).toHaveCount(0);
  }
  if (lost.some((l) => l.kind === 'Documents')) await expect(dialog.limit('Documents')).toHaveText(/ \/ month$/);
  if (lost.some((l) => l.kind === 'Retention')) {
    await expect(dialog.limit('Retention')).toHaveText(/ days \(older files will be deleted\)$/);
    await expect(dialog.retentionNote).toBeVisible();
  }
}

/**
 * Step 3: "Pro → Growth on Jan 10, 2027, the end of your current term. You keep Pro until then." (DN-1),
 * "No refund for the rest of the current term." (DN-2), "You can cancel the downgrade on the Billing page ..." (DN-8)
 */
async function checkSummary(dialog: DowngradePlanDialog, from: BillingPlan, to: DowngradeTarget): Promise<void> {
  await expect(dialog.confirmButton).toHaveText(new RegExp(`^Confirm downgrade to ${planPattern(to)}$`));
  await expect(dialog.summary).toContainText(new RegExp(`${from} → ${planPattern(to)} on `));
  await expect(dialog.summary).toContainText(`You keep ${from} until then.`);
  const date = effectiveDatePattern();
  if (date) await expect(dialog.summary, 'effective date = end of the current term (Expires At)').toContainText(date);
  else note(`"Expires At" (${dn.expiresAt ?? 'empty'}) is not a date: the effective date was not checked.`);
  await expect(dialog.noRefund, 'no refund (DN-2)').toBeVisible();
  await expect(dialog.cancelAtBillingNote).toBeVisible();
  await expect(dialog.root).toContainText(new RegExp(`Auto-renews as ${to} at \\$${plans()[to].price.toLocaleString('en-US')} / month`));
  note(`Summary: "${(await dialog.summary.innerText()).trim()}"`);
}

/**
 * Picks users to remove until the count fits the target plan (DN-5), never the Admin user. The next button stays
 * disabled until enough users are picked (AC-4). Returns the rows picked.
 */
async function selectUsersToRemove(dialog: DowngradePlanDialog, needed: number): Promise<string[]> {
  await expect(dialog.userCheckboxes.first(), `pick ${needed} user(s) to remove`).toBeVisible({ timeout: 30000 });
  const next = dialog.continueButton.or(dialog.confirmButton).first();
  const picked: string[] = [];
  const count = await dialog.userCheckboxes.count();
  for (let i = 0; i < count && picked.length < needed; i++) {
    const box = dialog.userCheckboxes.nth(i);
    const row = (await dialog.userRow(box).innerText().catch(() => '')).trim();
    if (adminEmail() && row.toLowerCase().includes(adminEmail().toLowerCase())) continue;
    if (await box.isDisabled()) continue;
    await expect(next, `${picked.length} of ${needed} picked: cannot go on yet`).toBeDisabled();
    await box.check();
    picked.push(row || `user ${i + 1}`);
  }
  expect(picked.length, `${needed} user(s) picked for removal`).toBe(needed);
  await expect(next, 'enough users picked: can go on').toBeEnabled();
  return picked;
}

/**
 * Schedules the downgrade from the open pop-up: plan (step 1), limits lowered (step 2), users to remove when the
 * users exceed the target limit, summary (step 3), Confirm. Each step is captured.
 */
async function confirmDowngrade(page: Page, dialog: DowngradePlanDialog, from: BillingPlan, to: DowngradeTarget, who: string): Promise<string[]> {
  await shot(page, `${who}: step 1, plans`);
  await dialog.toLimits(to);
  await checkLosses(dialog, from, to);
  await shot(page, `${who}: step 2, limits lowered (${from} → ${to})`);
  await dialog.continueButton.click();

  const needed = usersOver(to);
  let picked: string[] = [];
  if (needed > 0) {
    note(`${dn.usersUsed} users, ${to} allows ${plans()[to].users}: ${needed} to remove.`);
    picked = await selectUsersToRemove(dialog, needed);
    await shot(page, `${who}: users to remove`);
    if (await dialog.continueButton.isVisible()) await dialog.continueButton.click();
  }

  await expect(dialog.confirmButton).toBeVisible({ timeout: 15000 });
  await checkSummary(dialog, from, to);
  await shot(page, `${who}: step 3, summary (${from} → ${to})`);
  await dialog.confirmButton.click();
  await expect(dialog.root, 'the pop-up closes once the downgrade is scheduled').toBeHidden({ timeout: 30000 });
  return picked;
}

/** Reloads until the page shows the scheduled downgrade to `to` (DN-1) */
async function expectPending(page: Page, to: DowngradeTarget, reload: () => Promise<unknown>): Promise<PendingDowngrade> {
  const pending = new PendingDowngrade(page);
  try {
    await expect(async () => {
      await reload();
      await expect(pending.note).toBeVisible({ timeout: 5000 });
    }).toPass({ timeout: 90_000, intervals: [3000, 5000, 10000] });
  } catch (err) {
    await shot(page, 'No scheduled downgrade found on the page');
    note(`Buttons on the page: ${await buttonNames(page)}`);
    throw err;
  }
  await expect(pending.note, `badge "Downgrading to ${to} on <effective date>"`).toHaveText(new RegExp(`^Downgrading to ${planPattern(to)} on `));
  const date = effectiveDatePattern();
  if (date) await expect(pending.note, 'effective date = end of the current term (DN-1)').toContainText(date);
  await expect(pending.banner).toHaveText(new RegExp(`^Your plan changes from ${dn.currentPlan} to ${planPattern(to)} on .+ and then renews as ${planPattern(to)}\\.$`));
  await expect(pending.cancelButton).toBeVisible();
  note(`Scheduled downgrade: "${(await pending.note.innerText()).trim()}" / "${(await pending.banner.innerText()).trim()}"`);
  return pending;
}

/**
 * Cancels the scheduled downgrade on the open page (Cancel downgrade, then the confirm button of the "Keep <plan>?"
 * prompt, captured) and reloads until it is gone (DN-8)
 */
async function cancelPending(page: Page, reload: () => Promise<unknown>, who: string): Promise<void> {
  const pending = new PendingDowngrade(page);
  await pending.cancelButton.click();
  await expect(pending.keepPrompt).toBeVisible();
  await expect(pending.confirmCancelButton).toBeVisible();
  await shot(page, `${who}: "${(await pending.keepPrompt.innerText()).trim()}" prompt`, pending.keepPrompt);
  await pending.confirmCancelButton.click();
  await expect(async () => {
    await reload();
    await plainExpect(pending.note).toHaveCount(0, { timeout: 5000 });
  }).toPass({ timeout: 90_000, intervals: [3000, 5000, 10000] });
}

// Each case attaches its own screenshots: Playwright's automatic end-of-test screenshot would repeat the last one
const OWN_SCREENSHOTS = { annotation: { type: 'no-final-screenshot', description: 'Each case attaches its own screenshots' } };

test.describe('River Stream - Downgrade Plan (TC_DOWNGRADE_001 - 017)', OWN_SCREENSHOTS, () => {
  test.describe.configure({ mode: 'default', retries: 0 });
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async () => {
    test.setTimeout(300_000);
  });

  // Safety net: temporary users of TC_DOWNGRADE_006 left behind by a timeout are deleted at the end of the run
  test.afterAll(async ({ browser }) => {
    if (!dn.tempUsers?.length || !dn.orgId) return;
    test.setTimeout(600_000);
    const context = await browser.newContext({ storageState: Config.adminStorageState, baseURL: Config.baseUrl });
    try {
      const page = await context.newPage();
      await deleteTempUsers(page, new OrganizationDetailsPage(page));
    } catch (err) {
      console.warn(`[downgrade-plan] delete these temporary users of ${dn.orgName} by hand: ${dn.tempUsers?.join(', ')} (${(err as Error).message})`);
    } finally {
      await context.close();
    }
  });

  // =========================================================================================
  // Steps 1 - 2: Super Admin, the organization
  // =========================================================================================

  test("TC_DOWNGRADE_001: Verify that the Super Admin can find the Admin user's organization, its paid plan and its limits.", VIDEO, async ({ page }) => {
    const email = process.env.PLAN_ADMIN_EMAIL;
    test.skip(!email || !process.env.PLAN_ADMIN_PASSWORD, 'Not run: PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD are not set (.env locally; repository secrets on GitHub Actions).');
    await asSuperAdmin(page);

    // Plan limits of this run (Plan Management, GET listAllPlans); Free = "Free Trial"
    const all = await new PlanManagementPage(page).open();
    const facts = Object.fromEntries(
      TIERS.map((t) => {
        const p = all.find((x) => x.name === (t === 'Free' ? 'Free Trial' : t))!;
        return [t, { price: p.price, documents: t === 'Free' ? (p.docAllowance ?? p.monthlyDocCount) : p.monthlyDocCount, users: p.maxUsers, retentionDays: p.retentionDays } satisfies TierFacts];
      }),
    ) as Record<DowngradeTarget, TierFacts>;
    dn.plans = facts;
    note(`Plans: ${TIERS.map((t) => `${t} $${facts[t].price}, ${facts[t].documents} documents, ${facts[t].users} users, ${facts[t].retentionDays} days`).join('; ')}`);

    // Settings > Users > the Admin user > Organization ID
    const users = new UsersPage(page);
    await users.goto();
    await users.search(email!);
    const card = users.userCard(email!).first();
    await expect(card).toBeVisible();
    await card.getByRole('button').filter({ has: page.locator('svg.lucide-eye') }).click();
    await page.waitForURL(/\/users\/[^/]+$/);
    const orgIdField = page.locator('main').getByText('Organization ID', { exact: true }).locator('xpath=following::input[1]');
    await expect(orgIdField).toHaveValue(/^ORG\d+$/, { timeout: 30000 });
    dn.orgId = await orgIdField.inputValue();

    // The organization page: plan, limits, users, end of the cycle
    const details = new OrganizationDetailsPage(page);
    const l = await readOrg(details, dn.orgId!);
    dn.orgName = (await details.nameHeading.innerText()).trim();
    dn.limits = l;
    dn.usersUsed = l.usersUsed;
    dn.expiresAt = l.expiresAt;
    dn.currentPlan = activePaidPlan(l);
    note(`${dn.orgName} (${dn.orgId}): plan "${l.plan || 'none'}"${l.expired ? ' (expired)' : ''}, expires ${l.expiresAt || '?'}; ${l.usageText}; ${l.usersUsed} of ${l.userLimit} users; retention ${l.retentionDays} days.`);
    await expect(details.planInput).toBeVisible();
    await expect(details.expiresAtInput).toBeVisible();
    await expect(details.documentLimitUsage).toBeVisible();
    await expect(details.userLimitUsage).toBeVisible();
    await expect(details.retentionInput).toBeVisible();
    await shot(page, `Organization ${dn.orgName}: plan and limits`, details.planInput);
    expect(dn.currentPlan, `the organization is on a paid plan (${PAID.join(' / ')}) that can be downgraded`).toBeTruthy();
  });

  test('TC_DOWNGRADE_002: Verify that the Super Admin can choose the organization from Settings > Organizations and sees the Downgrade button.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    await asSuperAdmin(page);
    const orgs = new OrganizationsPage(page);
    await orgs.goto();
    await orgs.openDetails(dn.orgName!); // searches the name and opens its card
    const details = new OrganizationDetailsPage(page);
    await details.expectLoaded(dn.orgName!);
    // Bill History before any downgrade (TC_DOWNGRADE_009: no refund or credit), then closed again
    await details.openBillHistory();
    dn.historyRows = await details.billHistoryRows.count();
    await details.billHistoryCloseButton.click();
    await plainExpect(details.billHistoryHeading).toBeHidden();
    // The Subscription section: current plan and the Downgrade button
    await expect(details.subscriptionHeading).toBeVisible();
    await expect(details.planInput).toHaveValue(new RegExp(`^${from}\\b`, 'i'));
    await expect(downgradeButton(page)).toBeVisible();
    await expect(downgradeButton(page)).toBeEnabled();
    await shot(page, `Organization page: ${from}, Downgrade button`, details.subscriptionHeading);
  });

  // =========================================================================================
  // Step 3: Super Admin, Downgrade pop-up
  // =========================================================================================

  test('TC_DOWNGRADE_003: Verify that the Downgrade pop-up offers only the plans below the current one.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    await openOrg(page);
    const dialog = await openDowngrade(page);
    const offered = await dialog.offeredPlans();
    note(`Offered on ${from}: ${offered.join(', ') || 'none'}.`);
    const expected = lowerTargets(from).reverse();
    expect(offered, `plans offered on ${from}: the lower paid plans only`).toEqual(expected);
    // each lower plan's card, with its price and limits (outlined in the screenshot)
    for (const plan of expected) {
      await expect(dialog.card(plan), `${plan} card`).toBeVisible();
      await expect(dialog.card(plan)).toContainText(`$${plans()[plan].price.toLocaleString('en-US')} / month`);
      await expect(dialog.card(plan)).toContainText(`${plans()[plan].users} users`);
    }
    // the current plan and the higher ones are not offered
    for (const plan of PAID.slice(PAID.indexOf(from))) await plainExpect(dialog.card(plan), `${plan} is not offered`).toHaveCount(0);
    await expect(dialog.step).toHaveText('Step 1 of 3');
    await shot(page, `Downgrade pop-up, step 1: ${expected.join(' and ')} offered (Super Admin, ${from})`);
  });

  test('TC_DOWNGRADE_004: Verify that the warning lists exactly what is lost or capped for each lower paid plan (users, documents, retention).', VIDEO, async ({ page }) => {
    const from = currentPlan();
    const paidTargets = lowerTargets(from);
    test.skip(!paidTargets.length, `Not run: there is no paid plan below ${from}.`);
    await openOrg(page);
    const dialog = await openDowngrade(page);
    for (const to of paidTargets) {
      await dialog.toLimits(to);
      await checkLosses(dialog, from, to);
      await shot(page, `Downgrade warning: ${from} → ${to}`);
      await dialog.backButton.click();
      await expect(dialog.step).toHaveText('Step 1 of 3');
    }
  });

  test('TC_DOWNGRADE_005: Verify that Free Trial is not offered as a downgrade target.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    await openOrg(page);
    const dialog = await openDowngrade(page);
    // By design (confirmed Dec 2026): a paid plan can be downgraded to a lower paid plan only, never to Free Trial
    await plainExpect(dialog.card('Free'), 'Free Trial is not offered as a downgrade target').toHaveCount(0);
    await plainExpect(dialog.root.getByText(/\bFree( Trial)?\b/i), 'no Free Trial option anywhere in the pop-up').toHaveCount(0);
    const offered = await dialog.offeredPlans();
    expect(offered, `only the lower paid plans are offered on ${from}`).toEqual(lowerTargets(from).reverse());
    for (const plan of offered) await expect(dialog.card(plan), `${plan} card`).toBeVisible();
    await shot(page, `Downgrade pop-up on ${from}: ${offered.join(' and ')} offered, no Free Trial`);
  });

  test('TC_DOWNGRADE_006: Verify that the downgrade cannot go on until enough users are selected for removal when users exceed the target limit.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    // The lowest paid plan below the current one has the smallest user limit
    const to = lowerTargets(from).at(-1);
    test.skip(!to, `Not run: there is no paid plan below ${from}.`);
    const limit = plans()[to!].users;
    const details = await openOrg(page);
    // Temporary users (AUTO_, reserved .example domain: no invite reaches a real mailbox) until the users exceed the
    // target limit by one; they are deleted at the end, whatever happens
    const extra = Math.max(0, limit + 1 - (dn.usersUsed ?? 0));
    test.setTimeout(300_000 + extra * 180_000); // creating a user can take minutes on QA
    const added: string[] = [];
    try {
      for (let i = 1; i <= extra; i++) {
        const user = tempUser(i);
        await addTempUser(details, user);
        added.push(user.email);
      }
      const users = (dn.usersUsed ?? 0) + added.length;
      const needed = users - limit;
      note(`${added.length} temporary user(s) added: ${users} users, ${to} allows ${limit}, so ${needed} must be picked for removal.`);
      await details.goto(dn.orgId!);
      await expect(details.userLimitUsage).toContainText(`${users} of`);
      await shot(page, `Organization with ${users} users`, details.userLimitUsage);

      const dialog = await openDowngrade(page);
      await dialog.toLimits(to!);
      await expect(dialog.limit('Users')).toHaveText(change(dn.limits!.userLimit, limit));
      await dialog.continueButton.click(); // after the warning: the users to remove
      try {
        await selectUsersToRemove(dialog, needed);
      } catch (err) {
        await shot(page, `No users-to-remove step after the warning (${users} users, ${to} allows ${limit})`, dialog.root);
        throw err;
      }
      await shot(page, `Users to remove: ${needed} picked for ${to}`, dialog.root);
      // nothing is confirmed: close the pop-up
      await dialog.closeButton.click();
      await expect(dialog.root).toBeHidden();
      await plainExpect(new PendingDowngrade(page).note, 'no downgrade is scheduled').toHaveCount(0);
    } finally {
      await deleteTempUsers(page, details);
    }
  });

  test('TC_DOWNGRADE_007: Verify that Cancel on the Downgrade pop-up closes it and changes nothing.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    const details = await openOrg(page);
    const dialog = await openDowngrade(page);
    const to = lowerTargets(from)[0];
    test.skip(!to, `Not run: there is no paid plan below ${from}.`);
    await dialog.selectPlan(to);
    await expect(dialog.card(to)).toBeVisible();
    await expect(dialog.cancelButton).toBeVisible();
    await shot(page, `Downgrade pop-up: ${to} selected, before Cancel`);
    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
    await expect(details.planInput, 'Cancel changes nothing').toHaveValue(new RegExp(`^${from}\\b`, 'i'));
    await plainExpect(new PendingDowngrade(page).note, 'no downgrade is scheduled').toHaveCount(0);
    await expect(downgradeButton(page)).toBeVisible();
    await shot(page, `After Cancel: still on ${from}, no downgrade scheduled`, details.subscriptionHeading);
  });

  test('TC_DOWNGRADE_008: Verify that the Super Admin can schedule a downgrade: the current plan stays active and the lower plan applies from the next billing cycle.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    const to = pickTarget('DOWNGRADE_SA_TARGET', from);
    dn.superAdminTarget = to;
    const details = await openOrg(page);
    const dialog = await openDowngrade(page);
    await confirmDowngrade(page, dialog, from, to, 'Super Admin');
    dn.superAdminScheduledAt = new Date();
    await expectPending(page, to, () => details.goto(dn.orgId!));
    // DN-1: the current plan and its limits stay until the end of the cycle
    await expect(details.planInput, `${from} stays active until the end of the cycle`).toHaveValue(new RegExp(`^${from}\\b`, 'i'));
    const l = await readOrg(details, dn.orgId!);
    expect(l.documentLimit, `${from} document limit unchanged`).toBe(dn.limits!.documentLimit);
    expect(l.userLimit, `${from} user limit unchanged`).toBe(dn.limits!.userLimit);
    await expect(new PendingDowngrade(page).note).toBeVisible();
    await shot(page, `Downgrading details: ${from} → ${to} (Super Admin)`, new PendingDowngrade(page).note);
  });

  test('TC_DOWNGRADE_009: Verify that no refund or credit is generated when the downgrade is scheduled.', async ({ page }) => {
    requires(dn.superAdminScheduledAt, 'the scheduled downgrade (TC_DOWNGRADE_008)');
    const details = await openOrg(page);
    await details.openBillHistory();
    await expect(details.billHistoryPanel).toBeVisible();
    if (dn.historyRows !== undefined) await expect(details.billHistoryRows, 'no new Bill History row').toHaveCount(dn.historyRows);
    await plainExpect(details.billHistoryRows.filter({ hasText: /refund|credit/i }), 'no refund or credit row').toHaveCount(0);
    await plainExpect(details.billHistoryRows.filter({ hasText: /-\s*\$|\(\$|USD\s*-/ }), 'no negative amount').toHaveCount(0);
    await shot(page, 'Bill History after scheduling the downgrade', details.billHistoryHeading);
  });

  // =========================================================================================
  // Step 4: Super Admin keeps, then cancels the downgrade
  // =========================================================================================

  test('TC_DOWNGRADE_010: Verify that Keep downgrade in the cancel prompt leaves the scheduled downgrade in place.', VIDEO, async ({ page }) => {
    requires(dn.superAdminScheduledAt, 'the scheduled downgrade (TC_DOWNGRADE_008)');
    const from = currentPlan();
    const to = dn.superAdminTarget!;
    const details = await openOrg(page);
    const pending = new PendingDowngrade(page);
    await expect(pending.note).toBeVisible({ timeout: 30000 });

    // Cancel downgrade asks first: "Keep Pro? It will continue to renew as before."  [confirm] [Keep downgrade]
    await pending.cancelButton.click();
    await expect(pending.keepPrompt).toHaveText(`Keep ${from}? It will continue to renew as before.`);
    await expect(pending.confirmCancelButton).toBeVisible();
    await expect(pending.keepDowngradeButton).toBeVisible();
    note(`Prompt buttons: "${(await pending.confirmCancelButton.innerText()).trim()}" | "Keep downgrade".`);
    await shot(page, `Cancel downgrade prompt: "Keep ${from}?"`, pending.keepPrompt);

    // Keep downgrade: the prompt closes and nothing changes
    await pending.keepDowngradeButton.click();
    await plainExpect(pending.keepPrompt, 'the prompt closes').toBeHidden();
    await expect(pending.note, 'still scheduled').toHaveText(new RegExp(`^Downgrading to ${planPattern(to)} on `));
    await expect(pending.banner).toBeVisible();
    await expect(pending.cancelButton, 'Cancel downgrade is offered again').toBeVisible();
    await shot(page, `After Keep downgrade: still downgrading to ${to}`, pending.note);

    // ...and it is kept by the application, not only on the page: still scheduled after a reload, plan unchanged
    await expectPending(page, to, () => details.goto(dn.orgId!));
    await expect(details.planInput, `${from} until the effective date`).toHaveValue(new RegExp(`^${from}\\b`, 'i'));
    if (dn.expiresAt) await expect(details.expiresAtInput, 'the cycle end is unchanged').toHaveValue(dn.expiresAt);
    await shot(page, `After reload: downgrade to ${to} still scheduled`, pending.note);
  });

  test('TC_DOWNGRADE_011: Verify that the Super Admin can cancel the scheduled downgrade and the current plan continues as normal.', VIDEO, async ({ page }) => {
    requires(dn.superAdminScheduledAt, 'the scheduled downgrade (TC_DOWNGRADE_008)');
    const from = currentPlan();
    const details = await openOrg(page);
    const pending = new PendingDowngrade(page);
    await expect(pending.note).toBeVisible({ timeout: 30000 });
    await expect(pending.banner).toBeVisible();
    await expect(pending.cancelButton).toBeVisible();
    await shot(page, 'Before cancelling the downgrade (Super Admin)', pending.note);
    await cancelPending(page, () => details.goto(dn.orgId!), 'Super Admin');
    dn.superAdminCancelledAt = new Date();
    await expect(details.planInput, `${from} continues`).toHaveValue(new RegExp(`^${from}\\b`, 'i'));
    if (dn.expiresAt) await expect(details.expiresAtInput, 'the cycle end is unchanged').toHaveValue(dn.expiresAt);
    await expect(downgradeButton(page), 'Downgrade is offered again').toBeVisible();
    await shot(page, 'After cancelling the downgrade (Super Admin)', details.subscriptionHeading);
  });

  // =========================================================================================
  // Steps 5 - 6: the Admin downgrades
  // =========================================================================================

  test('TC_DOWNGRADE_012: Verify that the Admin can log in and sees the current plan and the Downgrade option on the Billing page.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    test.skip(!!dn.superAdminScheduledAt && !dn.superAdminCancelledAt, "Not run: the Super Admin's downgrade (TC_DOWNGRADE_008) is still scheduled.");
    await signInAdmin(page);
    const billing = new BillingPage(page);
    await billing.openFromSidebar();
    await expect(billing.subscriptionPlan).toContainText(from);
    await expect(billing.plans.currentPlanBadge(from)).toBeVisible();
    dn.renewalDate = (await billing.subscriptionStatusText.innerText().catch(() => '')).match(/on (\S+)\.$/)?.[1];
    await plainExpect(new PendingDowngrade(page).note, 'no downgrade is scheduled').toHaveCount(0);
    await expect(downgradeButton(page)).toBeVisible();
    await shot(page, `Billing Overview (Admin): ${from}`, billing.subscriptionCard);
  });

  test('TC_DOWNGRADE_013: Verify that the Admin can downgrade to a lower plan from the Billing page after the warning, picking users to remove when needed.', VIDEO, async ({ page }) => {
    const from = currentPlan();
    test.skip(!!dn.superAdminScheduledAt && !dn.superAdminCancelledAt, "Not run: the Super Admin's downgrade (TC_DOWNGRADE_008) is still scheduled.");
    const to = pickTarget('DOWNGRADE_ADMIN_TARGET', from);
    dn.adminTarget = to;
    const billing = await openBilling(page);
    const dialog = await openDowngrade(page);
    dn.usersToRemove = await confirmDowngrade(page, dialog, from, to, 'Admin');
    dn.adminScheduledAt = new Date();
    if (dn.usersToRemove?.length) note(`Users picked for removal: ${dn.usersToRemove.join(' | ')}`);
    await expectPending(page, to, () => billing.goto());
    // DN-1: the current plan stays until the end of the cycle
    await expect(billing.subscriptionPlan, `${from} stays active until the end of the cycle`).toContainText(from);
    await expect(billing.plans.currentPlanBadge(from)).toBeVisible();
    await shot(page, `Downgrading details: ${from} → ${to} (Admin, Billing)`, billing.subscriptionCard);
  });

  test("TC_DOWNGRADE_014: Verify that the Super Admin sees the Admin's scheduled downgrade and the organization keeps its plan and limits until the effective date.", VIDEO, async ({ page }) => {
    requires(dn.adminScheduledAt, "the Admin's downgrade (TC_DOWNGRADE_013)");
    const from = currentPlan();
    const details = await openOrg(page);
    await expectPending(page, dn.adminTarget!, () => details.goto(dn.orgId!));
    const l = await readOrg(details, dn.orgId!);
    expect(l.plan, `${from} until the effective date`).toMatch(new RegExp(`^${from}\\b`, 'i'));
    expect(l.documentLimit, 'document limit unchanged').toBe(dn.limits!.documentLimit);
    expect(l.userLimit, 'user limit unchanged').toBe(dn.limits!.userLimit);
    expect(l.retentionDays, 'retention unchanged').toBe(dn.limits!.retentionDays);
    expect(l.usersUsed, 'no user removed yet').toBe(dn.usersUsed);
    await shot(page, `Organization page: downgrade to ${dn.adminTarget} scheduled`, new PendingDowngrade(page).note);
  });

  test('TC_DOWNGRADE_015: Verify that the Admin can cancel the scheduled downgrade from the Billing page and the original plan renews as usual.', VIDEO, async ({ page }) => {
    requires(dn.adminScheduledAt, "the Admin's downgrade (TC_DOWNGRADE_013)");
    test.skip(process.env.DOWNGRADE_KEEP_PENDING === 'true', `Not run: DOWNGRADE_KEEP_PENDING=true, the downgrade to ${dn.adminTarget} stays scheduled.`);
    const from = currentPlan();
    const billing = await openBilling(page);
    await expect(new PendingDowngrade(page).note).toBeVisible({ timeout: 30000 });
    await expect(new PendingDowngrade(page).cancelButton).toBeVisible();
    await shot(page, 'Billing (Admin) before cancelling the downgrade', billing.subscriptionCard);
    await cancelPending(page, () => billing.goto(), 'Admin');
    await expect(billing.subscriptionPlan).toContainText(from);
    await expect(billing.subscriptionBadge).toHaveText('Active');
    if (dn.renewalDate) await expect(billing.subscriptionStatusText, 'renews as usual').toHaveText(`Renews automatically on ${dn.renewalDate}.`);
    else await expect(billing.subscriptionStatusText).toHaveText(/^Renews automatically on /);
    await shot(page, `Billing after cancelling the downgrade: ${from} renews as usual`, billing.subscriptionCard);
  });

  // =========================================================================================
  // Manual: the effective date (start of the next billing cycle) cannot be produced in one run
  // =========================================================================================

  test("TC_DOWNGRADE_016: Verify that on the effective date the target plan's limits are applied and the selected users are removed.", async () => {
    test.fixme(true, "Manual: at the start of the next cycle the organization moves to the target plan's limits (users, documents / month, retention) and the users picked for removal can no longer log in.");
  });

  test('TC_DOWNGRADE_017: Verify that on the effective date files older than the new retention period are deleted.', async () => {
    test.fixme(true, 'Manual: needs documents older than the target retention and a downgrade that has taken effect; older files are deleted, newer ones stay.');
  });

});
