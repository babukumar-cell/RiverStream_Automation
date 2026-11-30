import { Locator, Page, expect as plainExpect } from '@playwright/test';
import { test, expect } from '../../src/fixtures/test.fixture';
import { BillingPage, BillingPlan, UpgradePlanDialog, clickWhenSettled } from '../../src/pages/billing.page';
import { GeneralSettingsPage } from '../../src/pages/settings/general-settings.page';
import { UsersPage } from '../../src/pages/settings/users.page';
import { OrganizationDetailsPage } from '../../src/pages/settings/organization-details.page';
import { PlanManagementPage } from '../../src/pages/settings/plan-management.page';
import { CARDS, appDate, asSuperAdmin, mailDate, paymentDays, pdfText, showPdf } from '../autorenewal/support/autorenewal-data';
import {
  PAID,
  PlanFacts,
  activePaidPlan,
  asUpgradeAdmin,
  label,
  plans,
  readOrgLimits,
  reSignInAdmin,
  requires,
  requiresPlan,
  up,
  upgradeCost,
  usd,
  usdCode,
} from './support/upgrade-plan-data';

/*
 * Source: Test Cases/Module_Wise_Test_Cases/16_Upgrade_Plan.xlsx (TC_UPGRADE_001 - 019, without 004, 017 and 018), requirement
 * "Plan Upgrade - Upgrade an Active Subscription Plan Mid-Term". Own suite (project upgrade-plan).
 *
 * On the organization of the Admin user PLAN_ADMIN_EMAIL (new users cannot be set up while the set-password email
 * is not delivered), in order (retries off: payments cannot be repeated):
 *   1. Super Admin: the Admin user's organization and its plan (Users > user > Organization ID > organization page)
 *   2. no active paid plan -> the Admin buys Starter (Monthly, 4242 card)
 *   3. where the upgrade is offered (Billing, General settings) and the pop-up as the Super Admin
 *   4. Super Admin upgrades Starter -> Growth from the organization page (pop-up highlighted, current plan badge)
 *   5. limits, usage and Billing History after the upgrade
 *   6. the Admin upgrades Growth -> Pro from Billing (pop-up highlighted, current plan badge)
 *   7. Billing: "Already on the highest plan" highlighted; Super Admin: the organization's plan is Pro
 * A run that finds the organization on Growth or Pro starts from there (the earlier upgrade cases are skipped).
 * The next billing cycle is manual. TC_UPGRADE_004, 017 and 018 were removed.
 */

const ESC = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VIDEO = { annotation: { type: 'video', description: 'Execution video attached to the report' } };
const note = (description: string) => test.info().annotations.push({ type: 'note', description });

/** "Continue to pay $200 & upgrade to Growth" ("$200.00" accepted) */
const payButtonText = (amount: number, plan: BillingPlan) =>
  new RegExp(`^(Continue to pay|Pay) \\$${ESC(amount.toLocaleString('en-US'))}(\\.00)? & upgrade to ${plan}$`, 'i');
/** "$200.00" or "$200" */
const moneyText = (amount: number) => new RegExp(`\\$${ESC(amount.toLocaleString('en-US'))}(\\.00)?\\b`);
/** Date of a payment as the app may print it ("11/24/2026" or "Nov 24, 2026", local or UTC day) */
const dayPattern = (at: Date) => paymentDays(at).flatMap((d) => [appDate(d), mailDate(d)]).map(ESC).join('|');

/** Full-page screenshot attached to the report (a step before the page changes) */
async function shot(page: Page, name: string): Promise<void> {
  // saved as a file (a report rebuilt from summary.json keeps file attachments only)
  const file = test.info().outputPath(`${name.replace(/[^\w.-]+/g, '_').slice(0, 80)}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

/** The organization page of the run, as the Super Admin */
async function openOrg(page: Page): Promise<OrganizationDetailsPage> {
  requires(up.orgId, "the Admin user's organization (TC_UPGRADE_001)");
  await asSuperAdmin(page);
  const details = new OrganizationDetailsPage(page);
  await details.goto(up.orgId!);
  await plainExpect(details.subscriptionHeading).toBeVisible({ timeout: 30000 });
  return details;
}

/** Billing Overview of the Admin user */
async function openBilling(page: Page): Promise<BillingPage> {
  await asUpgradeAdmin(page);
  const billing = new BillingPage(page);
  await billing.navigateTo('/settings/billing');
  // page-load waits: not highlighted (only the checked elements are)
  await plainExpect(billing.heading).toBeVisible({ timeout: 30000 });
  await plainExpect(page.getByText(/^Loading\.\.\.$/)).toHaveCount(0, { timeout: 30000 });
  await plainExpect(billing.plans.root.locator('[role="button"][aria-pressed]').first()).toBeVisible({ timeout: 30000 });
  return billing;
}

/** Billing Overview: reloads until the plan shows (upgrades are applied by Stripe webhooks) */
async function waitForBillingPlan(page: Page, plan: BillingPlan): Promise<BillingPage> {
  let billing!: BillingPage;
  await expect(async () => {
    billing = await openBilling(page);
    await expect(billing.subscriptionPlan).toHaveText(label(plan), { timeout: 5000 });
  }).toPass({ timeout: 180_000, intervals: [3000, 5000, 10000] });
  return billing;
}

/** Organization page: reloads until the plan shows */
async function waitForOrgPlan(page: Page, plan: BillingPlan): Promise<OrganizationDetailsPage> {
  let details!: OrganizationDetailsPage;
  await expect(async () => {
    details = await openOrg(page);
    await expect(details.planInput).toHaveValue(new RegExp(`^${plan} \\(monthly\\)$`, 'i'), { timeout: 5000 });
  }).toPass({ timeout: 180_000, intervals: [3000, 5000, 10000] });
  return details;
}

/**
 * Pays the open pop-up: "Continue to pay $X & upgrade to <plan>", then whatever follows: the pop-up closes (charged to
 * the saved card), a confirmation button ("Pay ..." / "Confirm ..."), or Stripe's card form (4242 card) when no card
 * is saved. Each step is attached to the report.
 */
async function payUpgrade(page: Page, dialog: UpgradePlanDialog): Promise<void> {
  await clickWhenSettled(dialog.payButton);
  const confirm = page
    .getByRole('dialog')
    .getByRole('button', { name: /^(Pay|Confirm|Subscribe|Upgrade)\b.*(\$[\d,.]+)?.*$|^Confirm( payment| upgrade)?$/i })
    .filter({ hasNotText: /^Continue to pay/i })
    .first();
  // Stripe's card form (no saved card): wait for it to load before anything is clicked, so "Pay" is never clicked
  // with an empty card
  const stripeFrame = page.getByRole('dialog').locator('iframe[title*="Secure payment input"]');
  await plainExpect(stripeFrame.or(confirm).first()).toBeVisible({ timeout: 30000 }).catch(() => {});
  const needsCard = (await stripeFrame.count()) > 0;
  if (needsCard) {
    await plainExpect(dialog.paymentElement.cardTab).toBeVisible({ timeout: 60000 });
    note('No saved card was offered: the 4242 card was entered.');
    await dialog.paymentElement.selectCard();
    await dialog.paymentElement.fillCard(CARDS.success);
  }
  const deadline = Date.now() + 150_000;
  let clicks = 0;
  while (Date.now() < deadline) {
    if ((await page.getByRole('dialog').count()) === 0) return;
    // one click; a second only if the pop-up is still open after 30 s with the button enabled again
    if (clicks === 0 || (clicks === 1 && Date.now() > deadline - 120_000)) {
      if (await confirm.isEnabled({ timeout: 500 }).catch(() => false)) {
        if (clicks === 0) await shot(page, `Payment step: ${(await confirm.innerText()).trim()}`);
        note(`After "Continue to pay": clicked "${(await confirm.innerText()).trim()}".`);
        await clickWhenSettled(confirm);
        clicks++;
      }
    }
    await page.waitForTimeout(2000);
  }
  await expect(page.getByRole('dialog'), 'the pop-up closes after the payment').toHaveCount(0, { timeout: 5000 });
}

/**
 * The plan shown at the bottom of the Admin's sidebar ("Pro Plan / Valid until ..."). It is read at login: the session
 * that was open during the purchase keeps the earlier plan, so the Admin signs in again and the sidebar must show the
 * new plan (highlighted).
 */
async function expectSidebarPlan(page: Page, plan: BillingPlan): Promise<void> {
  const before = (await page.locator('aside').innerText().catch(() => '')).match(/((Free Trial|Free trial|Starter|Growth|Pro)\s+Plan\s*)?Valid until\s+[A-Za-z]{3} \d{1,2} \d{4}/)?.[0];
  await reSignInAdmin(page);
  const aside = page.locator('aside');
  await plainExpect(aside).toContainText(/Valid until/i, { timeout: 30000 });
  const after = (await aside.innerText()).match(/((Free Trial|Free trial|Starter|Growth|Pro)\s+Plan\s*)?Valid until\s+[A-Za-z]{3} \d{1,2} \d{4}/)?.[0];
  note(`Sidebar before signing in again: "${(before ?? '?').replace(/\s+/g, ' ')}"; after: "${(after ?? '?').replace(/\s+/g, ' ')}" (subscription: ${plan}).`);
  // "Valid until" = the renewal date of the subscription ("Renews automatically on 12/27/2026" -> "Dec 27 2026")
  if (up.renewalDate) {
    const d = new Date(up.renewalDate);
    const validUntil = `${d.toLocaleDateString('en-US', { month: 'short' })} ${d.getDate()} ${d.getFullYear()}`;
    await expect(aside.getByText(new RegExp(`Valid until\\s+${validUntil}$`)), `sidebar "Valid until ${validUntil}" (the renewal date)`).toBeVisible();
  }
  await expect(aside.getByText(`${plan} Plan`, { exact: true }), `sidebar after signing in again shows "${plan} Plan"`).toBeVisible();
  await shot(page, `Sidebar after signing in again: ${plan} Plan`);
}

/** General settings > Subscription: the plan is shown in an input of the card */
async function expectGeneralPlan(general: GeneralSettingsPage, plan: BillingPlan): Promise<void> {
  await expect
    .poll(async () => (await general.subscriptionCard.locator('input').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value))).join(' | '), {
      message: `General settings: Subscription plan ${plan}`,
      timeout: 30000,
    })
    .toMatch(new RegExp(`\\b${plan}\\b`, 'i'));
  await expect(general.subscriptionCard).toBeVisible();
}

/** The upgrade option is not offered: no "Upgrade Plan" button (or a disabled one) */
async function expectNoUpgrade(button: Locator, where: string): Promise<void> {
  if (await button.count()) await expect(button, `${where}: Upgrade Plan disabled`).toBeDisabled();
  else await plainExpect(button, `${where}: no Upgrade Plan button`).toHaveCount(0);
}

/**
 * The pop-up: "Currently on <from>", only the higher plans, the three steps, and for each plan the price difference
 * and the remaining documents (new limit - documents already used); ends with `select` selected
 */
async function checkPopup(dialog: UpgradePlanDialog, from: BillingPlan, select: BillingPlan): Promise<void> {
  const higher = PAID.slice(PAID.indexOf(from) + 1);
  await expect(dialog.heading).toBeVisible();
  await expect(dialog.currentlyOn).toHaveText(`Currently on ${from}`);
  expect(await dialog.offeredPlans(), `plans offered on ${from}`).toEqual(higher);
  for (const [step, text] of [['01', dialog.payTodayStep], ['02', dialog.availableStep], ['03', dialog.renewalStep]] as const) {
    await expect(dialog.root.getByText(new RegExp(`^\\s*${step}\\s*·`)).first(), `step ${step}`).toBeVisible();
    await expect(text).toBeVisible();
  }
  await expect(dialog.benefitsNote).toBeVisible();
  await expect(dialog.supportNote).toBeVisible();
  const used = up.docsUsed ?? 0;
  for (const plan of [...higher.filter((p) => p !== select), select]) {
    await dialog.selectPlan(plan);
    const cost = upgradeCost(from, plan);
    await expect(dialog.payButton, `${plan}: ${usd(plans()[plan].price)} - ${usd(plans()[from].price)}`).toHaveText(payButtonText(cost, plan));
    await expect(dialog.root.getByText(moneyText(cost)).first(), `${plan}: pay today`).toBeVisible();
    await expect(dialog.root.getByText(`${from} → ${plan}`, { exact: true }), `${plan}: step 02`).toBeVisible();
    await expect(dialog.remaining, `${plan}: remaining = ${plans()[plan].documents} - ${used}`).toHaveText(
      new RegExp(`^=\\s*${ESC((plans()[plan].documents - used).toLocaleString('en-US'))}$`),
    );
  }
  await expect(dialog.card(select)).toContainText('Selected');
}

test.describe('River Stream - Upgrade Plan (TC_UPGRADE_001 - 019)', () => {
  test.describe.configure({ mode: 'default', retries: 0 });
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async () => {
    test.setTimeout(420_000);
  });

  // =========================================================================================
  // The Admin user's organization and its plan
  // =========================================================================================

  test("TC_UPGRADE_001: Verify that the Super Admin can find the Admin user's organization and its plan.", VIDEO, async ({ page }) => {
    const email = process.env.PLAN_ADMIN_EMAIL;
    test.skip(!email || !process.env.PLAN_ADMIN_PASSWORD, 'Not run: PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD are not set (.env locally; repository secrets on GitHub Actions).');
    await asSuperAdmin(page);

    // Plan prices and limits of this run (Plan Management, GET listAllPlans)
    const all = await new PlanManagementPage(page).open();
    const facts = Object.fromEntries(
      PAID.map((name) => {
        const p = all.find((x) => x.name === name)!;
        return [name, { price: p.price, documents: p.monthlyDocCount, users: p.maxUsers, retentionDays: p.retentionDays } satisfies PlanFacts];
      }),
    ) as Record<BillingPlan, PlanFacts>;
    up.plans = facts;
    note(`Plans: ${PAID.map((p) => `${p} $${facts[p].price}, ${facts[p].documents} documents, ${facts[p].users} users, ${facts[p].retentionDays} days`).join('; ')}`);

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
    up.orgId = await orgIdField.inputValue();
    await shot(page, 'Admin user details: Organization ID');

    // The organization page: plan, expiry, usage
    const details = new OrganizationDetailsPage(page);
    const l = await readOrgLimits(details, up.orgId!);
    up.orgName = (await details.nameHeading.innerText()).trim();
    up.activePlan = activePaidPlan(l);
    up.docsUsed = l.documentsUsed;
    note(`${up.orgName} (${up.orgId}): plan "${l.plan || 'none'}"${l.expired ? ' (expired)' : ''}; ${l.usageText}; user limit ${l.userLimit}; retention ${l.retentionDays} days.`);
    await expect(details.planInput).toBeVisible();
    await expect(details.documentLimitUsage).toBeVisible();
  });

  test('TC_UPGRADE_002: Verify that the Admin can subscribe to the Starter (Monthly) plan when the organization has no active paid plan.', VIDEO, async ({ page }) => {
    requires(up.orgId, "the Admin user's organization (TC_UPGRADE_001)");
    test.skip(!!up.activePlan, `Not run: the organization already has an active paid plan (${up.activePlan}); the run starts from it.`);
    const billing = await openBilling(page);
    await billing.startCheckout('Starter', 'Monthly');
    await expect(billing.subscribingTo).toHaveText(`Subscribing to ${label('Starter')}`);
    await billing.paymentElement.selectCard();
    await billing.paymentElement.fillCard(CARDS.success);
    up.starterBoughtAt = new Date();
    await clickWhenSettled(billing.subscribeButton);
    await billing.waitForSubscriptionBadge(/^Active$/, 180_000);
    await expect(billing.subscriptionPlan).toHaveText(label('Starter'));
    up.activePlan = 'Starter';
    const status = (await billing.subscriptionStatusText.innerText()).trim();
    up.renewalDate = status.match(/on (\S+)\.$/)?.[1];
    note(`Starter (Monthly) active: "${status}"`);
    await expect(billing.plans.currentPlanBadge('Starter')).toBeVisible();
    await expect(billing.subscriptionBadge).toHaveText('Active');
  });

  // =========================================================================================
  // Where the upgrade is offered
  // =========================================================================================

  test('TC_UPGRADE_003: Verify that the Upgrade Plan button replaces Pay Now on the Billing Overview and opens the pop-up.', async ({ page }) => {
    requiresPlan('Starter', 'the upgrade option on Starter');
    const billing = await openBilling(page);
    await plainExpect(billing.payNowButton, 'no Pay Now while the paid plan is active').toHaveCount(0);
    await expect(billing.plans.currentPlanBadge('Starter')).toBeVisible();
    up.renewalDate ??= (await billing.subscriptionStatusText.innerText()).match(/on (\S+)\.$/)?.[1];
    await expect(billing.upgradePlanButton).toBeVisible();
    await shot(page, 'Billing Overview: Upgrade Plan button');
    await billing.upgradePlanButton.click();
    await billing.upgradeDialog.waitForOpen();
    await expect(billing.upgradeDialog.root).toBeVisible();
  });

  // TC_UPGRADE_004 removed (2026-11-27): invalid case (General settings "Upgrade Plan" pop-up)

  test('TC_UPGRADE_005: Verify the Upgrade Plan pop-up on the organization page: only higher plans, the three steps and the price difference.', VIDEO, async ({ page }) => {
    requiresPlan('Starter', 'the pop-up on Starter');
    const details = await openOrg(page);
    await expect(details.planInput).toHaveValue(/^Starter \(monthly\)$/i);
    await plainExpect(details.payNowButton, 'no Pay Now while the paid plan is active').toHaveCount(0);
    await expect(details.upgradePlanButton).toBeVisible();
    await details.upgradePlanButton.click();
    const dialog = new UpgradePlanDialog(page);
    await dialog.waitForOpen();
    await checkPopup(dialog, 'Starter', 'Growth');
    await shot(page, 'Upgrade Plan pop-up (Super Admin, Starter)');
    await dialog.cancelButton.click();
    await expect(dialog.root).toBeHidden();
    await expect(details.planInput, 'Cancel changes nothing').toHaveValue(/^Starter \(monthly\)$/i);
  });

  // =========================================================================================
  // First upgrade: Starter -> Growth (Super Admin, organization page)
  // =========================================================================================

  test('TC_UPGRADE_006: Verify that the Super Admin can upgrade the organization from Starter to Growth and the current plan badge moves to Growth.', VIDEO, async ({ page }) => {
    requiresPlan('Starter', 'the upgrade Starter -> Growth');
    const details = await openOrg(page);
    up.docsUsed = (await readOrgLimits(details, up.orgId!)).documentsUsed;
    await details.upgradePlanButton.click();
    const dialog = new UpgradePlanDialog(page);
    await dialog.waitForOpen();
    await dialog.selectPlan('Growth');
    await expect(dialog.payButton).toHaveText(payButtonText(upgradeCost('Starter', 'Growth'), 'Growth'));
    await expect(dialog.root).toBeVisible();
    await shot(page, 'Upgrade Plan pop-up: Growth selected (Super Admin)');
    up.firstUpgradeAt = new Date();
    await payUpgrade(page, dialog);
    await waitForOrgPlan(page, 'Growth');
    up.activePlan = 'Growth';
    note(`Upgraded to Growth by the Super Admin; ${usd(upgradeCost('Starter', 'Growth'))} charged.`);
    // Current plan badge on Billing (the Admin's view)
    const billing = await waitForBillingPlan(page, 'Growth');
    await plainExpect(billing.plans.currentPlanBadge('Starter'), 'Starter is no longer the current plan').toHaveCount(0);
    await expect(billing.plans.currentPlanBadge('Growth')).toBeVisible();
  });

  test('TC_UPGRADE_007: Verify that the new plan shows on the Billing and Settings pages immediately, with the same renewal date.', VIDEO, async ({ page }) => {
    requires(up.firstUpgradeAt, 'the upgrade to Growth (TC_UPGRADE_006)');
    const billing = await openBilling(page);
    await expect(billing.subscriptionPlan).toHaveText(label('Growth'));
    await expect(billing.upgradedNote).toHaveText(new RegExp(`Upgraded from Starter on (${dayPattern(up.firstUpgradeAt!)})`, 'i'));
    // The upgrade covers the rest of the current term: the renewal date does not change
    if (up.renewalDate) await expect(billing.subscriptionStatusText).toHaveText(`Renews automatically on ${up.renewalDate}.`);
    await expect(billing.upgradePlanButton, 'Pro is still higher').toBeVisible();
    // The sidebar plan box ("Growth Plan / Valid until ...") is read at login: the Admin logs in again, then it shows
    // the new plan and its expiry date
    await expectSidebarPlan(page, 'Growth');
    const general = new GeneralSettingsPage(page);
    await general.openFromSidebar();
    await expectGeneralPlan(general, 'Growth');
    if (await general.upgradedNote.count()) await expect(general.upgradedNote).toHaveText(/Upgraded from Starter on /i);
    else note('General settings shows no "Upgraded from" note.');
  });

  test('TC_UPGRADE_008: Verify that the documents already used are carried over to the new plan limit.', async ({ page }) => {
    requires(up.firstUpgradeAt, 'the upgrade to Growth (TC_UPGRADE_006)');
    const used = up.docsUsed ?? 0;
    const details = await openOrg(page);
    const l = await readOrgLimits(details, up.orgId!);
    note(`Growth: ${l.usageText}; expected ${used} of ${plans().Growth.documents} (${plans().Growth.documents - used} remaining).`);
    expect(l.documentLimit, 'Growth document limit').toBe(plans().Growth.documents);
    expect(l.documentsUsed, 'usage carried over from Starter').toBe(used);
    await expect(details.documentLimitUsage).toContainText(`${used} of ${plans().Growth.documents.toLocaleString('en-US')}`);
  });

  test('TC_UPGRADE_009: Verify that the user limit switches to the new plan.', async ({ page }) => {
    requires(up.firstUpgradeAt, 'the upgrade to Growth (TC_UPGRADE_006)');
    const details = await openOrg(page);
    const l = await readOrgLimits(details, up.orgId!);
    note(`Growth user limit: ${l.userLimit}.`);
    expect(l.userLimit, 'Growth user limit').toBe(plans().Growth.users);
    await expect(details.userLimitUsage).toContainText(`of ${plans().Growth.users}`);
  });

  test('TC_UPGRADE_010: Verify that the data retention switches to the new plan.', async ({ page }) => {
    requires(up.firstUpgradeAt, 'the upgrade to Growth (TC_UPGRADE_006)');
    note('Functional retention needs documents older than the old retention and is checked manually; this case checks the retention setting.');
    const details = await openOrg(page);
    const l = await readOrgLimits(details, up.orgId!);
    expect(l.retentionDays, 'Growth retention (days)').toBe(plans().Growth.retentionDays);
    await expect(details.retentionInput).toHaveValue(new RegExp(`^${plans().Growth.retentionDays}$`));
  });

  test('TC_UPGRADE_011: Verify that the upgrade payment is listed in Billing History as "Upgrade from Starter" with an invoice.', async ({ page }, testInfo) => {
    requires(up.firstUpgradeAt, 'the upgrade to Growth (TC_UPGRADE_006)');
    const billing = await openBilling(page);
    await billing.openTab('Billing History');
    const row = billing.historyRows.filter({ hasText: 'Upgrade from Starter' }).first();
    await expect(row).toBeVisible({ timeout: 60000 });
    await expect(billing.historyCell(row, 'Plan')).toHaveText(label('Growth'));
    await expect(billing.historyCell(row, 'Amount')).toHaveText(usdCode(upgradeCost('Starter', 'Growth')));
    up.firstInvoiceNo = (await billing.historyCell(row, 'Invoice').innerText()).trim();

    const downloading = page.waitForEvent('download');
    await billing.downloadButton(row).click();
    const download = await downloading;
    up.invoicePdf = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(up.invoicePdf);
    await testInfo.attach(download.suggestedFilename(), { path: up.invoicePdf, contentType: 'application/pdf' });
    await showPdf(page, up.invoicePdf);
    await expect(pdfText(page, up.firstInvoiceNo!)).toBeVisible();
    await expect(pdfText(page, moneyText(upgradeCost('Starter', 'Growth'))).first()).toBeVisible();
  });

  // =========================================================================================
  // Second upgrade: Growth -> Pro (the Admin, Billing)
  // =========================================================================================

  test('TC_UPGRADE_012: Verify that the Admin can upgrade from Growth to Pro on the Billing page and the current plan badge moves to Pro.', VIDEO, async ({ page }) => {
    requiresPlan('Growth', 'the upgrade Growth -> Pro');
    const billing = await openBilling(page);
    await expect(billing.plans.currentPlanBadge('Growth')).toBeVisible();
    await billing.upgradePlanButton.click();
    const dialog = billing.upgradeDialog;
    await dialog.waitForOpen();
    await checkPopup(dialog, 'Growth', 'Pro');
    await expect(dialog.payButton).toHaveText(payButtonText(upgradeCost('Growth', 'Pro'), 'Pro'));
    await shot(page, 'Upgrade Plan pop-up: Pro selected (Admin)');
    up.secondUpgradeAt = new Date();
    await payUpgrade(page, dialog);
    const after = await waitForBillingPlan(page, 'Pro');
    up.activePlan = 'Pro';
    note(`Upgraded to Pro by the Admin; ${usd(upgradeCost('Growth', 'Pro'))} charged.`);
    await plainExpect(after.plans.currentPlanBadge('Growth'), 'Growth is no longer the current plan').toHaveCount(0);
    await expect(after.plans.currentPlanBadge('Pro')).toBeVisible();
  });

  test('TC_UPGRADE_013: Verify the Pro limits after the second upgrade: usage carried over, users and retention.', async ({ page }) => {
    requires(up.secondUpgradeAt, 'the upgrade to Pro (TC_UPGRADE_012)');
    const used = up.docsUsed ?? 0;
    const details = await openOrg(page);
    const l = await readOrgLimits(details, up.orgId!);
    note(`Pro: ${l.usageText}, users ${l.userLimit}, retention ${l.retentionDays} days.`);
    expect(l.documentLimit, 'Pro document limit').toBe(plans().Pro.documents);
    expect(l.documentsUsed, 'usage carried over').toBe(used);
    expect(l.userLimit, 'Pro user limit').toBe(plans().Pro.users);
    expect(l.retentionDays, 'Pro retention (days)').toBe(plans().Pro.retentionDays);
    const billing = await openBilling(page);
    await expect(billing.upgradedNote).toHaveText(new RegExp(`Upgraded from Growth on (${dayPattern(up.secondUpgradeAt!)})`, 'i'));
  });

  test('TC_UPGRADE_014: Verify that the second upgrade is listed in Billing History as "Upgrade from Growth".', async ({ page }) => {
    requires(up.secondUpgradeAt, 'the upgrade to Pro (TC_UPGRADE_012)');
    const billing = await openBilling(page);
    await billing.openTab('Billing History');
    const row = billing.historyRows.filter({ hasText: 'Upgrade from Growth' }).first();
    await expect(row).toBeVisible({ timeout: 60000 });
    await expect(billing.historyCell(row, 'Plan')).toHaveText(label('Pro'));
    await expect(billing.historyCell(row, 'Amount')).toHaveText(usdCode(upgradeCost('Growth', 'Pro')));
    await expect(billing.downloadButton(row)).toBeEnabled();
  });

  // =========================================================================================
  // Highest plan
  // =========================================================================================

  test('TC_UPGRADE_015: Verify that the Billing page tells the Admin the organization is already on the highest plan (Pro).', VIDEO, async ({ page }) => {
    requiresPlan('Pro', 'the highest-plan state');
    const current = await openBilling(page); // the session of the run, as left by the upgrade
    up.renewalDate ??= (await current.subscriptionStatusText.innerText()).match(/on (\S+)\.$/)?.[1];
    await expectSidebarPlan(page, 'Pro');
    const billing = await openBilling(page);
    await expect(billing.subscriptionPlan).toHaveText(label('Pro'));
    await expect(billing.plans.currentPlanBadge('Pro')).toBeVisible();
    await expectNoUpgrade(billing.upgradePlanButton, 'Billing Overview');
    await expect(billing.highestPlanMessage).toHaveText('You are already on the highest plan (Pro). There is no higher plan to upgrade to.');
  });

  test('TC_UPGRADE_016: Verify that the Super Admin sees the organization on Pro with the "Already on the highest plan" badge.', VIDEO, async ({ page }) => {
    requiresPlan('Pro', 'the highest-plan state');
    // General settings (Admin): no upgrade offered
    const general = new GeneralSettingsPage(page);
    await openBilling(page);
    await general.openFromSidebar();
    await expectNoUpgrade(general.upgradePlanButton, 'General settings');
    // Organization page (Super Admin): Pro, and the badge in place of Upgrade plan
    const details = await openOrg(page);
    await expect(details.planInput).toHaveValue(/^Pro \(monthly\)$/i);
    await expectNoUpgrade(details.upgradePlanButton, 'Organization details');
    note(`Organization page: ${(await details.documentLimitUsage.innerText()).trim()}, plan ${await details.planInput.inputValue()}.`);
    await expect(details.highestPlanBadge).toBeVisible();
  });

  // =========================================================================================
  // Manual (cannot be produced on demand in one run)
  // =========================================================================================

  // TC_UPGRADE_017 removed (2026-11-27): no saved card / 3D Secure

  // TC_UPGRADE_018 removed (2026-11-27): expired plan / failed renewal payment

  test('TC_UPGRADE_019: Verify that the next billing cycle renews the upgraded plan at full price with full limits.', async () => {
    test.fixme(true, 'Manual: at the end of the term the upgraded plan renews at its full price with its full limits and the usage resets.');
  });
});
