import { Locator, Page, Response } from '@playwright/test';
import { test, expect } from '../../src/fixtures/test.fixture';
import { BillingPage } from '../../src/pages/billing.page';
import { ArchiveOutcome, EditPlanPage, PLAN_NAMES, describeArchive, PlanData, PlanManagementPage, PlanName, usageLabels } from '../../src/pages/settings/plan-management.page';
import {
  BENEFIT,
  BENEFIT_EDITED,
  TEMP_ORG,
  base,
  editedValues,
  limitsOf,
  markClean,
  markDirty,
  plan,
  openOrganizations,
  readBaseline,
  readOrgLimits,
  requires,
  restoreBaseline,
  run,
  savePlan,
  signInAsPlanAdmin,
  today,
} from './support/plan-data';

/*
 * Source: Test Cases/Module_Wise_Test_Cases/15_Plan_Management.xlsx (TC_PLAN_001 - 040).
 * Settings > Plan Management as the Super Admin: the four predefined plans (Free Trial, Starter, Growth, Pro), their
 * counts, the Edit plan page (usage limits, retention, benefits, live preview; name / Plan ID / price / billing
 * period fixed), saving and where it shows (Create Organization, Billing, new and existing organizations), archive and
 * unarchive (one and several plans) and their counts. An Admin user (PLAN_ADMIN_EMAIL) checks the access
 * and the Billing page.
 *
 * Shared QA data: the plans are recorded before the run (plan-management.setup.ts), the last case puts every plan
 * back (limits, retention, benefits, archived or not) and plan-management.teardown.ts does it again if the run
 * stopped before that. Counts and values are compared with the API response the page loaded (GET listAllPlans).
 */

const note = (description: string) => test.info().annotations.push({ type: 'note', description });

/** Cases whose execution video is attached to the report (every case is recorded; the report keeps these) */
const VIDEO = { annotation: { type: 'video', description: 'Execution video attached to the report' } };

/** Known bug (logged 2026-11-26): Archive / Unarchive of a plan gets no answer for minutes; the dialog stays open */
const ARCHIVE_BUG =
  'Known bug: Archive / Unarchive plan gets no API answer (POST archivePlan) for over 60 seconds, sometimes over 3 minutes. ' +
  'The "Archive <plan>?" dialog stays open with no loading state, although the plan is archived / unarchived on the server.';

/** Records how an archive / unarchive went; the known bug when the API did not answer within 60 seconds */
function recordArchive(what: string, outcome: ArchiveOutcome): void {
  note(describeArchive(what, outcome));
  if (!outcome.answered) test.info().annotations.push({ type: 'issue', description: ARCHIVE_BUG });
}
const byName = (plans: PlanData[], name: PlanName) => plans.find((p) => p.name === name)!;
const available = (plans: PlanData[]) => plans.filter((p) => !p.archived);
const paid = (plans: PlanData[]) => available(plans).filter((p) => p.price > 0);
const featuresOf = (p: Pick<PlanData, 'maxUsers' | 'monthlyDocCount' | 'retentionDays' | 'isTrial' | 'additionalFeatures'>) => [
  ...usageLabels(p),
  ...(p.additionalFeatures ?? []),
];

async function openList(page: Page): Promise<{ list: PlanManagementPage; plans: PlanData[] }> {
  const list = new PlanManagementPage(page);
  return { list, plans: await list.open() };
}

async function openEdit(page: Page, name: PlanName = plan.edited): Promise<{ list: PlanManagementPage; edit: EditPlanPage; plans: PlanData[] }> {
  const { list, plans } = await openList(page);
  const edit = new EditPlanPage(page);
  await edit.openFrom(list, name);
  return { list, edit, plans };
}

/** Summary counts on the list match the plans the page loaded */
async function expectCounts(list: PlanManagementPage, plans: PlanData[]): Promise<void> {
  await expect(list.archivedPlansButton).toHaveText(`Archived plans (${plans.filter((p) => p.archived).length})`);
  await expect(list.stat('Available plans')).toHaveText(String(available(plans).length));
  await expect(list.stat('Paid plans')).toHaveText(String(paid(plans).length));
  const active = available(plans).reduce((n, p) => n + (p.activeOrgCount ?? 0), 0);
  await expect(list.stat('Active organizations')).toHaveText(String(active));
}

/** Plan cards of the Create Organization dialog (Settings > Organizations > Add Organization) */
async function openCreateOrganization(page: Page) {
  const { orgs } = await openOrganizations(page);
  return orgs.openCreateDialog();
}

/** Billing page of the signed-in Admin, without assuming which plans are offered */
async function openBilling(page: Page): Promise<BillingPage> {
  const billing = new BillingPage(page);
  await billing.navigateTo('/settings/billing');
  await expect(billing.heading).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^Loading\.\.\.$/)).toHaveCount(0, { timeout: 30_000 });
  await expect(billing.plans.root.locator('[role="button"][aria-pressed]').first()).toBeVisible({ timeout: 30_000 });
  return billing;
}

/**
 * Tries to save an invalid value: it must not be saved, and the page must say why (the field marked invalid, an error
 * message, or Save disabled). A value that was saved is put back at once.
 */
async function expectRejected(page: Page, edit: EditPlanPage, field: 'maxUsers' | 'documents' | 'retention' | 'grace', value: string, setup?: () => Promise<void>) {
  const label = `${field} = "${value}"`;
  if (setup) await setup();
  await edit[field].fill(value);
  const writes: Response[] = [];
  const onResponse = (r: Response) => {
    if (!['GET', 'OPTIONS'].includes(r.request().method()) && /\/api\/.*plan/i.test(r.url())) writes.push(r);
  };
  page.on('response', onResponse);
  const saveEnabled = await edit.saveButton.isEnabled();
  if (saveEnabled) await edit.saveButton.click();
  // A valid form asks "Save changes to <plan>?": an invalid value must not get that far (Cancel, never Confirm)
  const confirmOffered = await edit.saveDialog().isVisible({ timeout: 3000 }).catch(() => false);
  if (confirmOffered) {
    await edit.saveDialog().getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(edit.saveDialog()).toBeHidden();
  }
  await page.waitForTimeout(1000);
  page.off('response', onResponse);

  const accepted = writes.some((r) => r.status() < 300) || confirmOffered;
  const invalid = (await edit[field].getAttribute('aria-invalid')) === 'true';
  const message = await edit.main
    .locator('p[class*="text-red"], p[class*="text-destructive"], [role="alert"]')
    .or(page.locator('[data-sonner-toast][data-type="error"]'))
    .evaluateAll((es) => es.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e.textContent ?? '').trim()).filter(Boolean));
  const outcome = writes.some((r) => r.status() < 300) ? 'SAVED by the API' : confirmOffered ? 'the save confirmation was offered (cancelled)' : 'not saved';
  note(`${label}: Save ${saveEnabled ? 'enabled' : 'disabled'}; ${outcome}; field invalid: ${invalid}; message: ${message.join(' | ') || 'none'}`);
  expect.soft(accepted, `${label} must not be saved`).toBe(false);
  expect.soft(!saveEnabled || invalid || message.length > 0, `${label}: the page tells the user the value is not valid`).toBe(true);

  if (writes.some((r) => r.status() < 300)) {
    await savePlan(page, plan.edited, base(plan.edited));
    await new PlanManagementPage(page).open();
    await edit.openFrom(new PlanManagementPage(page), plan.edited);
  } else if (await edit.resetButton.isEnabled()) {
    await edit.resetButton.click();
  }
  await expect(edit.saveButton).toBeDisabled();
}

test.describe('River Stream - Plan Management (TC_PLAN_001 - 040)', () => {
  // Archive / unarchive take up to a few minutes in QA (auto-renewal of the organizations on the plan is stopped, their admins emailed)
  test.describe.configure({ retries: 0, timeout: 8 * 60_000 });

  // ================================================================ Access

  test('TC_PLAN_001: Super Admin opens Plan Management from Settings', async ({ page }) => {
    await page.goto('/dashboard');
    const list = new PlanManagementPage(page);
    await expect(page.locator('aside')).toBeVisible({ timeout: 30_000 });
    const plans = await list.openFromSidebar();
    expect(plans.length, 'plans loaded').toBeGreaterThan(0);
    await expect(page).toHaveURL(/\/settings\/plans$/);
    await expect(list.subtitle).toBeVisible();
    await expect(list.navLink).toBeVisible();
    await expect(list.heading).toBeVisible();
  });

  test('TC_PLAN_002: Admin user does not see Plan Management in the Settings menu', async ({ page }) => {
    await signInAsPlanAdmin(page);
    const aside = page.locator('aside');
    await aside.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(aside.getByRole('button', { name: 'Billing', exact: true }).or(aside.getByRole('link', { name: 'Billing', exact: true })).first()).toBeVisible();
    await expect(aside.getByText('Plan Management', { exact: true })).toHaveCount(0);
    await expect(aside.getByText('Organizations', { exact: true })).toHaveCount(0);
    await expect(aside.getByRole('button', { name: 'General', exact: true }).or(aside.getByRole('link', { name: 'General', exact: true })).first()).toBeVisible();
  });

  test('TC_PLAN_003: Admin user cannot open the Plan Management URL', async ({ page }) => {
    await signInAsPlanAdmin(page);
    await page.goto('/settings/plans');
    await expect(page).not.toHaveURL(/\/settings\/plans/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Plan Management' })).toHaveCount(0);
    await expect(page.locator('main').last()).toBeVisible();
    note(`/settings/plans sent the Admin to ${new URL(page.url()).pathname}`);
    await expect(page.locator('main h1, header h1').first()).toBeVisible();
  });

  // ================================================================ List and counts

  test('TC_PLAN_004: The four predefined plans are listed in order', async ({ page }) => {
    const { list, plans } = await openList(page);
    const shown = available(plans).map((p) => p.name);
    expect(await list.cardNames(), 'plan cards').toEqual(shown);
    expect([...plans.map((p) => p.name)].sort(), 'predefined plans').toEqual([...PLAN_NAMES].sort());
    await expect(list.main.getByRole('heading', { name: 'Available plans', exact: true })).toBeVisible();
    await expect(list.predefinedCount()).toHaveText(`${shown.length} predefined plan${shown.length === 1 ? '' : 's'}`);
  });

  test('TC_PLAN_005: Summary counts match the plans (archived, available, paid, active organizations)', async ({ page }) => {
    const { list, plans } = await openList(page);
    note(`API: ${plans.map((p) => `${p.name} ${p.archived ? 'archived' : 'available'}, $${p.price}, ${p.activeOrgCount} org(s)`).join('; ')}`);
    expect(plans.filter((p) => p.archived).length, 'archived plans before the run').toBe(0);
    await expectCounts(list, plans);
    await expect(list.stat('Active organizations')).toBeVisible();
  });

  test('TC_PLAN_006: Each card shows its active organizations and the counts add up', async ({ page }) => {
    const { list, plans } = await openList(page);
    let sum = 0;
    for (const p of available(plans)) {
      const n = p.activeOrgCount ?? 0;
      sum += n;
      await expect(list.orgCount(p.name)).toHaveText(`${n} active organization${n === 1 ? '' : 's'}`);
    }
    expect(await list.statValue('Active organizations'), 'Active organizations = sum of the cards').toBe(sum);

    // Organizations list (Super Admin): organizations per plan; an expired / ended subscription is not "active"
    const { rows } = await openOrganizations(page);
    const perPlan = PLAN_NAMES.map((name) => ({ name, listed: rows.filter((r) => r.plan?.name === name).length, active: byName(plans, name).activeOrgCount }));
    note(`Organizations list: ${rows.length} organizations; per plan (listed / active on the card): ${perPlan.map((x) => `${x.name} ${x.listed}/${x.active}`).join(', ')}`);
    for (const x of perPlan) expect(x.active, `${x.name}: active organizations <= organizations on the plan`).toBeLessThanOrEqual(x.listed);

    await openList(page);
    await expect(list.orgCount(plan.edited)).toBeVisible();
  });

  test('TC_PLAN_007: Each card shows price, period, inheritance, generated usage labels and benefits', async ({ page }) => {
    const { list, plans } = await openList(page);
    for (const p of available(plans)) {
      await expect(list.price(p.name)).toHaveText(`$${p.price.toLocaleString('en-US')}`);
      await expect(list.planCard(p.name)).toContainText(p.isTrial ? /for \d+ days/ : '/ month');
      await expect(list.inherits(p.name)).toHaveText(p.inheritsFrom ? `Everything in ${p.inheritsFrom}, plus:` : `${p.name}:`);
      expect(p.usageLabels, `${p.name}: usage labels generated from the limits`).toEqual(usageLabels(p));
      await expect(list.cardFeatures(p.name)).toHaveText(featuresOf(p));
      await expect(list.updated(p.name)).toBeVisible();
      await expect(list.planCard(p.name).getByRole('button', { name: 'Edit plan', exact: true })).toBeVisible();
    }
    await expect(list.planCard(plan.edited)).toBeVisible();
  });

  test('TC_PLAN_008: Plans cannot be created or deleted; Free Trial cannot be archived', async ({ page }) => {
    const { list, plans } = await openList(page);
    await expect(list.main.getByRole('button', { name: /(add|create|new) plan/i })).toHaveCount(0);
    await expect(list.main.getByRole('button', { name: /delete/i })).toHaveCount(0);
    await expect(list.archiveButton('Free Trial')).toHaveCount(0);
    for (const p of paid(plans)) await expect(list.archiveButton(p.name)).toBeVisible();
    const edit = new EditPlanPage(page);
    await edit.openFrom(list, plan.edited);
    await expect(edit.main.getByRole('button', { name: /delete|archive/i })).toHaveCount(0);
    await expect(edit.main.getByRole('button')).toHaveText(['Back to Plan Management', 'Reset', 'Save changes', 'Add benefit']);
  });

  // ================================================================ Edit plan page

  test('TC_PLAN_009: Edit plan shows name, Plan ID, price, billing period and description read-only', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    await expect(page).toHaveURL(new RegExp(`/settings/plans/${p.planId}$`));
    await expect(edit.detail('Plan name')).toHaveText(p.name);
    await expect(edit.detail('Plan ID')).toHaveText(p.planId);
    await expect(edit.detail('Price')).toHaveText(`$${p.price} / month`);
    await expect(edit.detail('Billing period')).toHaveText(/^Monthly/);
    await expect(edit.detail('Description')).toHaveText(p.description);
    await expect(edit.section('Plan details').locator('input, textarea, select, [contenteditable="true"]')).toHaveCount(0);
    await expect(edit.section('Plan details')).toContainText("Pricing can't be changed here.");
  });

  test('TC_PLAN_010: Usage limits and retention are editable with their rules; Reset and Save wait for a change', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    await expect(edit.maxUsers).toHaveValue(String(p.maxUsers));
    await expect(edit.documents).toHaveValue(String(p.monthlyDocCount));
    await expect(edit.retention).toHaveValue(String(p.retentionDays));
    await expect(edit.grace).toHaveValue(String(p.retentionGraceDays ?? 0));
    await expect(edit.retention).toHaveAttribute('min', '1');
    await expect(edit.retention).toHaveAttribute('max', '120');
    await expect(edit.section('Usage limits')).toContainText('Yearly billing gets 12x this allowance.');
    await expect(edit.section('Retention policy')).toContainText('1 to 120 days.');
    await expect(edit.section('Retention policy')).toContainText('Retention + grace can be at most 149 days.');
    for (const input of [edit.maxUsers, edit.documents, edit.retention, edit.grace]) await expect(input).toBeEditable();
    await expect(edit.resetButton).toBeDisabled();
    await expect(edit.saveButton).toBeDisabled();
    await edit.maxUsers.fill(String(p.maxUsers + 1));
    await expect(edit.resetButton).toBeEnabled();
    await expect(edit.saveButton).toBeEnabled();
    await edit.resetButton.click();
    await expect(edit.saveButton).toBeDisabled();
  });

  test('TC_PLAN_011: Edit plan tells how many organizations are on the plan and that they change at renewal', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const n = byName(plans, plan.edited).activeOrgCount;
    requires(n > 0, `organizations on ${plan.edited}`);
    await expect(edit.notice).toContainText(new RegExp(`^${n} organization\\(s\\) (are|is) on this plan\\.`));
    await expect(edit.notice).toContainText(
      `Saving changes doesn't change their current subscription: the changes apply from their next renewal, and they'll see an "updated features" notice on their Billing page.`,
    );
  });

  test('TC_PLAN_012: Usage labels are generated from the limits and cannot be edited', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    await expect(edit.usageChips()).toHaveText(usageLabels(p));
    const benefitInputs = await edit.benefitInputs.count();

    await edit.maxUsers.fill('1');
    await edit.documents.fill('1234');
    await edit.retention.fill('45');
    await expect(edit.usageChips()).toHaveText(['1 User', '1,234 Documents /month', '45 Days Document History Retention']);
    await edit.maxUsers.fill('12');
    await expect(edit.usageChips().first()).toHaveText('12 Users');
    // The generated labels are text, not inputs (only the added benefits are)
    await expect(edit.usageChips().locator('input')).toHaveCount(0);
    expect(await edit.benefitInputs.count(), 'benefit inputs unchanged').toBe(benefitInputs);
    await edit.resetButton.click();
    await expect(edit.usageChips()).toHaveText(usageLabels(p));
  });

  test('TC_PLAN_013: Live preview follows the changes; name, price and inheritance stay fixed', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    await expect(edit.previewFeatures()).toHaveText(featuresOf(p));
    const v = editedValues(p);
    await edit.maxUsers.fill(String(v.maxUsers));
    await edit.documents.fill(String(v.monthlyDocCount));
    await edit.retention.fill(String(v.retentionDays));
    await expect(edit.previewFeatures()).toHaveText(featuresOf({ ...p, ...v }));
    await expect(edit.preview.locator('h3')).toHaveText(p.name);
    await expect(edit.preview.locator('span.text-4xl')).toHaveText(`$${p.price}`);
    await expect(edit.preview).toContainText('/ month');
    await expect(edit.preview).toContainText(`Everything in ${p.inheritsFrom}, plus:`);
    await expect(edit.preview).toContainText(p.description);
    await expect(edit.previewFeatures()).toHaveText(featuresOf({ ...p, ...v }));
    await edit.resetButton.click();
  });

  test('TC_PLAN_014: Benefits can be added, edited and removed (80 characters at most)', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    const before = await edit.benefitInputs.count();

    await edit.addBenefit(BENEFIT);
    await expect(edit.benefitInputs.last()).toHaveAccessibleName(`Benefit ${before + 1}`);
    await expect(edit.previewFeatures().last()).toHaveText(BENEFIT);
    await expect(edit.saveButton).toBeEnabled();

    await edit.benefitInputs.last().fill(BENEFIT_EDITED);
    await expect(edit.previewFeatures().last()).toHaveText(BENEFIT_EDITED);
    await expect(edit.previewFeatures().filter({ hasText: new RegExp(`^${BENEFIT.replace(/[()]/g, '\\$&')}$`) })).toHaveCount(0);

    await expect(edit.benefitInputs.last()).toHaveAttribute('maxlength', '80');
    await edit.benefitInputs.last().fill('');
    await edit.benefitInputs.last().pressSequentially('B'.repeat(90));
    expect((await edit.benefitInputs.last().inputValue()).length, 'benefit length').toBeLessThanOrEqual(80);

    await edit.benefitInputs.last().fill(BENEFIT_EDITED);
    await edit.removeBenefitButton(BENEFIT_EDITED).click();
    await expect(edit.benefitInputs).toHaveCount(before);
    await expect(edit.previewFeatures()).toHaveText(featuresOf(p));
    await expect(edit.saveButton).toBeDisabled();
    await expect(edit.addBenefitButton).toBeVisible();
  });

  test('TC_PLAN_015: Reset discards every unsaved change', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    const original = await edit.values();
    const v = editedValues(p);
    await edit.maxUsers.fill(String(v.maxUsers));
    await edit.documents.fill(String(v.monthlyDocCount));
    await edit.retention.fill(String(v.retentionDays));
    await edit.grace.fill(String(v.retentionGraceDays));
    await edit.addBenefit(BENEFIT);
    expect(await edit.values(), 'changed').not.toEqual(original);
    await edit.resetButton.click();
    expect(await edit.values(), 'after Reset').toEqual(original);
    await expect(edit.resetButton).toBeDisabled();
    await expect(edit.saveButton).toBeDisabled();
    await expect(edit.previewFeatures()).toHaveText(featuresOf(p));
  });

  test('TC_PLAN_016: Leaving Edit plan without saving keeps the plan unchanged', async ({ page }) => {
    const { edit, list, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    await edit.maxUsers.fill(String(p.maxUsers + 3));
    await edit.addBenefit(BENEFIT);
    const prompt = await edit.leave();
    note(prompt ? `Leaving with unsaved changes asked: "${prompt}" (accepted)` : 'Leaving with unsaved changes did not ask anything');
    await expect(page).toHaveURL(/\/settings\/plans$/);
    const after = await list.open();
    expect(limitsOf(byName(after, plan.edited)), 'plan after leaving').toEqual(limitsOf(p));
    await edit.openFrom(list, plan.edited);
    await expect(edit.maxUsers).toHaveValue(String(p.maxUsers));
    await expect(edit.benefitInputs).toHaveCount((p.additionalFeatures ?? []).length);
    await edit.leave();
    await expect(list.cardFeatures(plan.edited)).toHaveText(featuresOf(p));
  });

  // ---------------------------------------------------------------- Reset / Save changes enable only on an edit
  // (read-only: every change is undone with Reset, nothing is saved)

  test('TC_PLAN_037: Reset and Save changes are disabled when Edit plan opens, for every plan', async ({ page }) => {
    const { list, plans } = await openList(page);
    const edit = new EditPlanPage(page);
    for (const p of available(plans)) {
      await edit.openFrom(list, p.name);
      await expect(edit.resetButton, `${p.name}: Reset`).toBeDisabled();
      await expect(edit.saveButton, `${p.name}: Save changes`).toBeDisabled();
      if (p.name !== available(plans).at(-1)!.name) await edit.leave();
    }
    await expect(edit.saveButton).toBeDisabled();
    await expect(edit.resetButton).toBeDisabled();
  });

  test('TC_PLAN_038: Changing any usage limit or retention value enables Reset and Save changes', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    const changes: [string, Locator, string][] = [
      ['Maximum users', edit.maxUsers, String(p.maxUsers + 1)],
      ['Documents per month', edit.documents, String(p.monthlyDocCount + 1)],
      ['Document history retention', edit.retention, String(p.retentionDays > 1 ? p.retentionDays - 1 : 2)],
      ['Grace period', edit.grace, String((p.retentionGraceDays ?? 0) > 0 ? (p.retentionGraceDays ?? 0) - 1 : 1)],
    ];
    for (const [label, input, value] of changes) {
      await expect(edit.saveButton, `before changing ${label}`).toBeDisabled();
      await input.fill(value);
      await expect(edit.resetButton, `${label} changed: Reset`).toBeEnabled();
      await expect(edit.saveButton, `${label} changed: Save changes`).toBeEnabled();
      await edit.resetButton.click();
      await expect(edit.resetButton, `${label} reset: Reset`).toBeDisabled();
      await expect(edit.saveButton, `${label} reset: Save changes`).toBeDisabled();
    }
    // Final evidence: a change with both buttons enabled, then undone
    await edit.maxUsers.fill(String(p.maxUsers + 1));
    await expect(edit.resetButton).toBeEnabled();
    await expect(edit.saveButton).toBeEnabled();
    await edit.resetButton.click();
    await expect(edit.saveButton).toBeDisabled();
  });

  test('TC_PLAN_039: Adding, editing or removing a benefit enables Reset and Save changes', async ({ page }) => {
    // Free Trial has a benefit of its own ("Intelligent Document Processing") to edit and remove
    const { edit, plans } = await openEdit(page, 'Free Trial');
    const p = byName(plans, 'Free Trial');
    requires((p.additionalFeatures ?? []).length, 'a benefit on Free Trial');
    const first = p.additionalFeatures[0];
    const steps: [string, () => Promise<void>][] = [
      ['Add benefit', () => edit.addBenefit(BENEFIT)],
      ['Edit a benefit', () => edit.benefitInputs.first().fill(`${first} (edited)`)],
      ['Remove a benefit', () => edit.removeBenefitButton(first).click()],
    ];
    for (const [label, change] of steps) {
      await expect(edit.saveButton, `before: ${label}`).toBeDisabled();
      await change();
      await expect(edit.resetButton, `${label}: Reset`).toBeEnabled();
      await expect(edit.saveButton, `${label}: Save changes`).toBeEnabled();
      await edit.resetButton.click();
      await expect(edit.saveButton, `${label} reset: Save changes`).toBeDisabled();
      await expect(edit.benefitInputs).toHaveCount(p.additionalFeatures.length);
    }
    await edit.addBenefit(BENEFIT);
    await expect(edit.resetButton).toBeEnabled();
    await expect(edit.saveButton).toBeEnabled();
    await edit.resetButton.click();
    await expect(edit.saveButton).toBeDisabled();
  });

  test('TC_PLAN_040: Clicking into fields or typing the same value back does not enable Reset and Save changes', async ({ page }) => {
    const { edit, plans } = await openEdit(page);
    const p = byName(plans, plan.edited);
    // Focus only
    for (const input of [edit.maxUsers, edit.documents, edit.retention, edit.grace]) await input.click();
    await expect(edit.resetButton, 'after clicking the fields: Reset').toBeDisabled();
    await expect(edit.saveButton, 'after clicking the fields: Save changes').toBeDisabled();
    // Retyping the saved value
    await edit.maxUsers.fill(String(p.maxUsers));
    await expect(edit.saveButton, 'same users value retyped').toBeDisabled();
    // A change, then the original value typed back by hand (no Reset)
    await edit.maxUsers.fill(String(p.maxUsers + 1));
    await expect(edit.saveButton, 'users changed').toBeEnabled();
    await edit.maxUsers.fill(String(p.maxUsers));
    await expect(edit.resetButton, 'users changed back by hand: Reset').toBeDisabled();
    await expect(edit.saveButton, 'users changed back by hand: Save changes').toBeDisabled();
  });

  test('TC_PLAN_017: Maximum users rejects 0, negative, empty and too large values', async ({ page }) => {
    markDirty();
    const { edit } = await openEdit(page);
    for (const value of ['0', '-1', '', '10001']) await expectRejected(page, edit, 'maxUsers', value);
    await expect(edit.maxUsers).toBeVisible();
  });

  test('TC_PLAN_018: Documents per month rejects 0, empty and too large values', async ({ page }) => {
    markDirty();
    const { edit } = await openEdit(page);
    for (const value of ['0', '', '1000001']) await expectRejected(page, edit, 'documents', value);
    await expect(edit.documents).toBeVisible();
  });

  test('TC_PLAN_019: Retention rejects 0 / 121 days and a grace period over the 149-day total', async ({ page }) => {
    markDirty();
    const { edit } = await openEdit(page);
    for (const value of ['0', '121', '']) await expectRejected(page, edit, 'retention', value);
    await expectRejected(page, edit, 'grace', '-1');
    // 120 + 30 = 150 days (each value is valid on its own)
    await expectRejected(page, edit, 'grace', '30', async () => {
      await edit.retention.fill('120');
    });
    await expect(edit.grace).toBeVisible();
  });

  test('TC_PLAN_020: Free Trial labels have no "/month" and no retention label', async ({ page }) => {
    const { edit, plans } = await openEdit(page, 'Free Trial');
    const p = byName(plans, 'Free Trial');
    await expect(edit.detail('Plan ID')).toHaveText(p.planId);
    await expect(edit.usageChips()).toHaveText(usageLabels(p));
    await edit.maxUsers.fill(String(p.maxUsers + 1));
    await edit.documents.fill(String(p.monthlyDocCount + 10));
    await expect(edit.usageChips()).toHaveText(usageLabels({ ...p, maxUsers: p.maxUsers + 1, monthlyDocCount: p.monthlyDocCount + 10 }));
    await expect(edit.usageChips().filter({ hasText: /\/month|Retention/ })).toHaveCount(0);
    await expect(edit.preview).toContainText('Free Trial:');
    await edit.resetButton.click();
    await expect(edit.saveButton).toBeDisabled();
    await expect(edit.usageChips()).toHaveText(usageLabels(p));
  });

  // ================================================================ Save and where it shows

  test('TC_PLAN_021: Saving the plan of the Admin user updates its card with the generated labels, the benefit and the date', async ({ page }) => {
    const b = base(plan.edited);
    const v = editedValues(b);

    // Organizations on the plan, with their limits before the save (TC_PLAN_024 compares)
    const { rows } = await openOrganizations(page);
    const onPlan = rows.filter((r) => r.plan?.name === plan.edited).slice(0, 3);
    const existing = [];
    for (const r of onPlan) {
      const l = await readOrgLimits(page, r.orgId);
      existing.push({ orgId: r.orgId, name: r.name, plan: l.plan, documentLimit: l.documentLimit, userLimit: l.userLimit, retentionDays: l.retentionDays });
    }
    run.existingOrgs = existing;
    note(`Organizations on ${plan.edited} before the save: ${existing.map((o) => `${o.name} (${o.orgId}) ${o.documentLimit} docs / ${o.userLimit} users / ${o.retentionDays} days`).join('; ') || 'none'}`);

    markDirty();
    const { edit, list } = await openEdit(page);
    await edit.maxUsers.fill(String(v.maxUsers));
    await edit.documents.fill(String(v.monthlyDocCount));
    await edit.grace.fill('0');
    await edit.retention.fill(String(v.retentionDays));
    await edit.grace.fill(String(v.retentionGraceDays));
    await edit.addBenefit(BENEFIT);
    const saved = await edit.save();
    expect(saved.status(), 'save API status').toBeLessThan(300);
    note(`Saved through ${saved.request().method()} ${new URL(saved.url()).pathname}: users ${b.maxUsers} -> ${v.maxUsers}, documents ${b.monthlyDocCount} -> ${v.monthlyDocCount}, retention ${b.retentionDays} -> ${v.retentionDays}, grace ${b.retentionGraceDays} -> ${v.retentionGraceDays}, benefit "${BENEFIT}"`);
    run.saved = true;

    const plans = await list.open();
    const p = byName(plans, plan.edited);
    expect(limitsOf(p), 'saved plan').toEqual({ ...limitsOf(b), ...v, additionalFeatures: [...(b.additionalFeatures ?? []), BENEFIT] });
    expect(p.usageLabels, 'generated labels').toEqual(usageLabels({ ...b, ...v }));
    for (const other of PLAN_NAMES.filter((n) => n !== plan.edited)) expect(limitsOf(byName(plans, other)), `${other} unchanged`).toEqual(limitsOf(base(other)));
    await expect(list.updated(plan.edited)).toHaveText(`Updated ${today()}`);
    await expect(list.cardFeatures(plan.edited)).toHaveText(featuresOf(p));
  });

  test('TC_PLAN_022: The saved values are kept when Edit plan is opened again', VIDEO, async ({ page }) => {
    requires(run.saved, `${plan.edited} saved (TC_PLAN_021)`);
    const v = editedValues(base(plan.edited));
    const { edit } = await openEdit(page);
    await expect(edit.maxUsers).toHaveValue(String(v.maxUsers));
    await expect(edit.documents).toHaveValue(String(v.monthlyDocCount));
    await expect(edit.retention).toHaveValue(String(v.retentionDays));
    await expect(edit.grace).toHaveValue(String(v.retentionGraceDays));
    await expect(edit.benefitInputs.last()).toHaveValue(BENEFIT);
    await expect(edit.saveButton).toBeDisabled();
    await expect(edit.usageChips()).toHaveText(usageLabels({ ...base(plan.edited), ...v }));
  });

  test('TC_PLAN_023: Create Organization offers the saved plan features', async ({ page }) => {
    requires(run.saved, `${plan.edited} saved (TC_PLAN_021)`);
    const { plans } = await openList(page);
    const dialog = await openCreateOrganization(page);
    for (const p of available(plans)) await expect(dialog.planCard(p.name).locator('li')).toHaveText(featuresOf(p));
    await expect(dialog.planCard(plan.edited).locator('li')).toContainText([BENEFIT]);
    await expect(dialog.planCard(plan.edited)).toBeVisible();
    await dialog.close();
  });

  test('TC_PLAN_024: Organizations already on the edited plan keep their current limits', async ({ page }) => {
    requires(run.saved, `${plan.edited} saved (TC_PLAN_021)`);
    const existing = run.existingOrgs ?? [];
    requires(existing.length, `organizations on ${plan.edited}`);
    let last;
    for (const o of existing) {
      last = await readOrgLimits(page, o.orgId);
      expect(
        { plan: last.plan, documentLimit: last.documentLimit, userLimit: last.userLimit, retentionDays: last.retentionDays },
        `${o.name} (${o.orgId}) after the plan was saved`,
      ).toEqual({ plan: o.plan, documentLimit: o.documentLimit, userLimit: o.userLimit, retentionDays: o.retentionDays });
    }
    await expect(last!.details.documentLimitInput).toBeVisible();
    await expect(last!.details.userLimitInput).toBeVisible();
  });

  test('TC_PLAN_025: The Admin user sees the new features and the "updated features" notice', async ({ page }) => {
    requires(run.saved, `${plan.edited} saved (TC_PLAN_021)`);
    const b = base(plan.edited);
    const v = editedValues(b);
    requires(plan.adminOnEdited, `the Admin user on a paid plan (read before the run: ${plan.admin ?? 'unknown'})`);
    await signInAsPlanAdmin(page);
    await expect(page.locator('aside')).toContainText(`${plan.edited} Plan`);
    const billing = await openBilling(page);
    await expect(billing.plans.features(plan.edited)).toHaveText(featuresOf({ ...b, ...v, additionalFeatures: [...(b.additionalFeatures ?? []), BENEFIT] }));
    const notice = billing.page.locator('main').getByText(/updated features|features (have been |were )?updated|plan (has been |was )?updated/i).first();
    await expect(notice).toBeVisible({ timeout: 30_000 });
    note(`Billing notice: ${(await notice.innerText()).trim()}`);
  });

  test('TC_PLAN_026: Organization-specific plans are not assigned from Plan Management', async ({ page }) => {
    const { edit } = await openEdit(page);
    // No organization selection on the plan: it changes the predefined plan for everyone
    await expect(edit.main.getByRole('combobox')).toHaveCount(0);
    await expect(edit.main.getByPlaceholder(/organization/i)).toHaveCount(0);
    // An organization's own plan and limits are on its details page (Subscription)
    const existing = run.existingOrgs ?? [];
    const { rows } = existing.length ? { rows: [] } : await openOrganizations(page);
    const orgId = existing[0]?.orgId ?? rows.find((r) => r.plan?.name)?.orgId;
    requires(orgId, 'an organization with a plan');
    const l = await readOrgLimits(page, orgId!);
    note(`${orgId}: plan ${l.plan}, ${l.documentLimit} documents, ${l.userLimit} users, ${l.retentionDays} days. There is no Subscriptions page in QA (/settings/subscriptions is a 404).`);
    await expect(l.details.subscriptionHeading).toBeVisible();
    await expect(l.details.planInput).toBeVisible();
  });

  test('TC_PLAN_027: A new organization on the edited plan gets the saved limits and the counts go up by one', VIDEO, async ({ page }) => {
    requires(run.saved, `${plan.edited} saved (TC_PLAN_021)`);
    const v = editedValues(base(plan.edited));
    const { plans } = await openList(page);
    const before = { plan: byName(plans, plan.edited).activeOrgCount, active: available(plans).reduce((n, p) => n + p.activeOrgCount, 0) };
    run.countsBeforeTempOrg = before;

    const dialog = await openCreateOrganization(page);
    await dialog.fill({ name: TEMP_ORG.name, domain: TEMP_ORG.domain, plan: plan.edited, period: 'Monthly' });
    const orgId = await dialog.submit();
    run.tempOrgId = orgId;
    note(`Created ${TEMP_ORG.name} (${orgId}) on ${plan.edited}`);

    const l = await readOrgLimits(page, orgId);
    expect({ plan: l.plan, documentLimit: l.documentLimit, userLimit: l.userLimit, retentionDays: l.retentionDays }, 'new organization').toEqual({
      plan: expect.stringContaining(plan.edited),
      documentLimit: v.monthlyDocCount,
      userLimit: v.maxUsers,
      retentionDays: v.retentionDays,
    });

    const { list, plans: after } = await openList(page);
    expect(byName(after, plan.edited).activeOrgCount, `${plan.edited} organizations`).toBe(before.plan + 1);
    await expectCounts(list, after);
    await expect(list.stat('Active organizations')).toHaveText(String(before.active + 1));
    await expect(list.orgCount(plan.edited)).toHaveText(`${before.plan + 1} active organization${before.plan + 1 === 1 ? '' : 's'}`);
  });

  test('TC_PLAN_028: Deleting the new organization brings the counts back', VIDEO, async ({ page }) => {
    requires(run.tempOrgId, `the organization of TC_PLAN_027`);
    const before = run.countsBeforeTempOrg!;
    const { orgs } = await openOrganizations(page);
    await orgs.deleteFromList(TEMP_ORG.name);
    run.tempOrgId = undefined;
    const { list, plans } = await openList(page);
    expect(byName(plans, plan.edited).activeOrgCount, `${plan.edited} organizations`).toBe(before.plan);
    await expectCounts(list, plans);
    await expect(list.stat('Active organizations')).toHaveText(String(before.active));
    await expect(list.orgCount(plan.edited)).toHaveText(`${before.plan} active organization${before.plan === 1 ? '' : 's'}`);
  });

  // ================================================================ Archive

  test('TC_PLAN_029: Archive asks for confirmation; Cancel keeps the plan', VIDEO, async ({ page }) => {
    const { list, plans } = await openList(page);
    const p = byName(plans, 'Pro');
    await list.archiveButton('Pro').click();
    const dialog = list.archiveDialog();
    await expect(dialog).toContainText('Archive Pro?');
    await expect(dialog).toContainText("Pro will be hidden from every plan selection: Billing, new organizations and upgrades. It can't be bought or renewed.");
    await expect(dialog).toContainText(
      `${p.activeOrgCount} organization${p.activeOrgCount === 1 ? '' : 's'} currently on this plan will keep their benefits until their current subscription ends.`,
    );
    await expect(dialog.getByRole('button', { name: 'Archive plan', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    const after = await list.open();
    expect(byName(after, 'Pro').archived, 'Pro archived').toBeFalsy();
    await expectCounts(list, after);
    await expect(list.planCard('Pro')).toBeVisible();
  });

  test('TC_PLAN_030: Archiving the plan of the Admin user moves it to Archived plans and updates the counts', async ({ page }) => {
    const { list, plans: before } = await openList(page);
    markDirty();
    recordArchive(`Archive ${plan.archived[0]}`, await list.archive(plan.archived[0]));
    const plans = await list.open();
    expect(byName(plans, plan.archived[0]).archived, `${plan.archived[0]} archived`).toBe(true);
    expect(await list.archivedCount(), 'Archived plans (N)').toBe(1);
    expect(await list.statValue('Available plans'), 'Available plans').toBe(available(before).length - 1);
    expect(await list.statValue('Paid plans'), 'Paid plans').toBe(paid(before).length - 1);
    await expectCounts(list, plans);
    expect(await list.cardNames(), 'available cards').toEqual(available(plans).map((p) => p.name));
    note(`Active organizations after archiving ${plan.archived[0]}: ${await list.statValue('Active organizations')} (before: ${available(before).reduce((n, p) => n + p.activeOrgCount, 0)})`);

    await list.openArchived();
    await expect(list.main).toContainText("Archived plans can't be chosen for new subscriptions. Unarchive a plan to offer it again.");
    await expect(list.archivedTotal()).toHaveText('1 archived plan');
    await expect(list.unarchiveButton(plan.archived[0])).toBeVisible();
    await expect(list.planCard(plan.archived[0])).toBeVisible();
  });

  test('TC_PLAN_031: An archived plan is not offered to a new organization', async ({ page }) => {
    const { plans } = await openList(page);
    requires(byName(plans, plan.archived[0]).archived, `${plan.archived[0]} archived (TC_PLAN_030)`);
    // Settings > Organizations: the Add Organization button (highlighted) before the click
    const { orgs } = await openOrganizations(page);
    await expect(orgs.addOrganizationButton).toBeVisible();
    await test.info().attach('Add Organization button', { body: await page.screenshot(), contentType: 'image/png' });
    const dialog = await orgs.openCreateDialog();
    await expect(dialog.planCard(plan.archived[0])).toHaveCount(0);
    for (const p of available(plans)) await expect(dialog.planCard(p.name)).toBeVisible();
    // The dialog stays open: the final screenshot shows the plans offered (the archived plan is not among them)
    await dialog.planCards.first().scrollIntoViewIfNeeded();
    note(`Create Organization offers: ${(await dialog.planCards.locator('h3').allInnerTexts()).join(', ')} (${plan.archived[0]} archived)`);
    await expect(dialog.planCards).toHaveCount(available(plans).length);
  });

  test('TC_PLAN_032: Organizations already on the archived plan keep it', async ({ page }) => {
    const { plans } = await openList(page);
    requires(byName(plans, plan.archived[0]).archived, `${plan.archived[0]} archived (TC_PLAN_030)`);
    const existing = run.existingOrgs ?? [];
    for (const o of existing) {
      const l = await readOrgLimits(page, o.orgId);
      expect({ plan: l.plan, documentLimit: l.documentLimit, userLimit: l.userLimit }, `${o.name} (${o.orgId})`).toEqual({
        plan: o.plan,
        documentLimit: o.documentLimit,
        userLimit: o.userLimit,
      });
    }
    // The Admin user: still on the archived plan, which is not offered on Billing
    requires(plan.adminOnEdited, `the Admin user on a paid plan (read before the run: ${plan.admin ?? 'unknown'})`);
    await signInAsPlanAdmin(page);
    await expect(page.locator('aside')).toContainText(`${plan.archived[0]} Plan`);
    const billing = await openBilling(page);
    await expect(billing.plans.card(plan.archived[0]).getByRole('button', { name: 'Get Started', exact: true })).toHaveCount(0);
    note(`Billing plan cards for the Admin: ${(await page.locator('main [role="button"][aria-pressed] h3').allInnerTexts()).join(', ')}`);
    await expect(page.locator('aside')).toContainText(`${plan.archived[0]} Plan`);
  });

  test('TC_PLAN_033: Archiving a second plan: both are archived and the counts follow', async ({ page }) => {
    const { list, plans: before } = await openList(page);
    requires(byName(before, plan.archived[0]).archived, `${plan.archived[0]} archived (TC_PLAN_030)`);
    markDirty();
    recordArchive(`Archive ${plan.archived[1]}`, await list.archive(plan.archived[1]));
    const plans = await list.open();
    expect(await list.archivedCount(), 'Archived plans (N)').toBe(2);
    expect(await list.statValue('Available plans'), 'Available plans').toBe(PLAN_NAMES.length - 2);
    expect(await list.statValue('Paid plans'), 'Paid plans').toBe(PLAN_NAMES.length - 3);
    await expectCounts(list, plans);
    expect(await list.cardNames(), 'available cards').toEqual(PLAN_NAMES.filter((n) => !(plan.archived as string[]).includes(n)));

    const dialog = await openCreateOrganization(page);
    await expect(dialog.planCards).toHaveCount(2);
    for (const name of plan.archived) await expect(dialog.planCard(name)).toHaveCount(0);
    await dialog.close();

    await list.open();
    await list.openArchived();
    await expect(list.archivedTotal()).toHaveText('2 archived plans');
    for (const name of plan.archived) await expect(list.unarchiveButton(name)).toBeVisible();
  });

  test('TC_PLAN_034: Unarchiving the first plan offers it again and updates the counts', async ({ page }) => {
    const { list, plans: before } = await openList(page);
    requires(byName(before, plan.archived[0]).archived, `${plan.archived[0]} archived (TC_PLAN_030)`);
    const archivedBefore = before.filter((p) => p.archived).length;
    await list.openArchived();
    recordArchive(`Unarchive ${plan.archived[0]}`, await list.unarchive(plan.archived[0]));
    const plans = await list.open();
    expect(byName(plans, plan.archived[0]).archived, `${plan.archived[0]} archived`).toBeFalsy();
    expect(await list.archivedCount(), 'Archived plans (N)').toBe(archivedBefore - 1);
    await expectCounts(list, plans);
    expect(await list.cardNames(), 'available cards').toEqual(available(plans).map((p) => p.name));

    const dialog = await openCreateOrganization(page);
    await expect(dialog.planCard(plan.archived[0])).toBeVisible();
    await dialog.close();
    await list.open();
    await expect(list.planCard(plan.archived[0])).toBeVisible();
  });

  test('TC_PLAN_035: Unarchiving the second plan brings every plan and count back', async ({ page }) => {
    const { list, plans: before } = await openList(page);
    requires(byName(before, plan.archived[1]).archived, `${plan.archived[1]} archived (TC_PLAN_033)`);
    await list.openArchived();
    recordArchive(`Unarchive ${plan.archived[1]}`, await list.unarchive(plan.archived[1]));
    const plans = await list.open();
    expect(plans.filter((p) => p.archived).length, 'archived plans').toBe(0);
    await expectCounts(list, plans);
    expect(await list.cardNames(), 'available cards').toEqual(PLAN_NAMES);
    const baseline = readBaseline()!.plans;
    for (const p of plans) expect(p.activeOrgCount, `${p.name} organizations`).toBe(byName(baseline, p.name).activeOrgCount);

    await list.openArchived();
    await expect(list.archivedTotal()).toHaveText('0 archived plans');
    await expect(list.noArchivedMessage()).toBeVisible();
    await list.backToAvailableButton().click();
    const dialog = await openCreateOrganization(page);
    await expect(dialog.planCards).toHaveCount(PLAN_NAMES.length);
    await dialog.close();
    await list.open();
    await expect(list.archivedPlansButton).toHaveText('Archived plans (0)');
  });

  // ================================================================ Reset

  test('TC_PLAN_036: Every plan is reset to its default values', async ({ page }) => {
    const baseline = readBaseline();
    requires(baseline, 'the defaults recorded before the run');
    const changed = await restoreBaseline(page);
    markClean();
    note(`Reset: ${changed.join('; ') || 'nothing to change'}`);
    const { list, edit, plans } = await openEdit(page);
    const b = base(plan.edited);
    expect(await edit.values(), `${plan.edited} edit page`).toEqual({
      users: String(b.maxUsers),
      documents: String(b.monthlyDocCount),
      retention: String(b.retentionDays),
      grace: String(b.retentionGraceDays ?? 0),
      benefits: b.additionalFeatures ?? [],
    });
    await edit.leave();
    await list.open();
    await expectCounts(list, plans);
    for (const p of plans) await expect(list.cardFeatures(p.name)).toHaveText(featuresOf(byName(baseline!.plans, p.name)));
    await expect(list.planCard(plan.edited)).toBeVisible();
  });
});
