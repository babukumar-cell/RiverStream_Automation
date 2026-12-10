import { Locator, Page, expect } from '@playwright/test';
import { BillingPlan } from './billing.page';

/*
 * Plan downgrade (requirement "Downgrade to a lower plan, including Free", rules DN-1 - DN-8).
 *
 * "Downgrade your plan" pop-up, QA Dec 2026 (opened by "Downgrade" on the organization page or on Billing):
 *   Step 1 of 3  plan cards (buttons): "Growth  $449 / month  5 users · 400 documents / month · 60-day retention",
 *                "Starter ..." (lower paid plans only)                                       Cancel | Continue
 *   Step 2 of 3  "Moving from Pro to Growth lowers these limits"
 *                  Users 10 → 5 / Documents 1,000 → 400 / month / Retention 90 → 60 days (older files will be deleted)
 *                "On the effective date, documents older than the new retention period are deleted."  Back | Continue
 *   Step 3 of 3  "Pro → Growth on Jan 10, 2027, the end of your current term. You keep Pro until then."
 *                "No refund for the rest of the current term. Your billing frequency stays the same."
 *                "Auto-renews as Growth at $449 / month."
 *                "You can cancel the downgrade on the Billing page before the effective date."
 *                                                                           Back | Confirm downgrade to Growth
 *   With more users than the target allows, a users step comes after the limits ("Step 3 of 4"): "Starter allows 3 users
 *   and you have 4 active users. Select at least 1 user to make inactive ...", "1 selected (minimum 1, maximum 3)",
 *   one checkbox per user (the last admin is disabled).
 * Free Trial is never offered (by design): only the lower paid plans.
 */

/** A plan of the downgrade pop-up: the lower paid plans; 'Free' (Free Trial) only to check that it is not offered */
export type DowngradeTarget = 'Free' | BillingPlan;

/** Exact plan name on a card: "Free" / "Free Trial"; "Starter" */
export const cardName = (p: DowngradeTarget): RegExp => (p === 'Free' ? /^Free( Trial)?$/i : new RegExp(`^${p}$`, 'i'));
/** The plan named anywhere in a text */
export const targetName = (p: DowngradeTarget): RegExp => (p === 'Free' ? /\bFree( Trial)?\b/i : new RegExp(`\\b${p}\\b`, 'i'));

/** "a → b" (thousands separators optional) */
export const change = (from: number, to: number): RegExp => new RegExp(`^\\s*${num(from)}\\s*→\\s*${num(to)}\\b`);
const num = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',?');

/** The "Downgrade" button: organization page (Super Admin) and Billing Overview (Admin) */
export const downgradeButton = (page: Page): Locator =>
  page.locator('main').getByRole('button', { name: /^Downgrade( plan)?$/i }).first();

export type LimitRow = 'Users' | 'Documents' | 'Retention';

export class DowngradePlanDialog {
  readonly page: Page;
  readonly root: Locator;
  readonly heading: Locator;
  /** "Step 1 of 3" */
  readonly step: Locator;
  readonly planCards: Locator;
  readonly loadingPlans: Locator;
  /** Step 2: "Moving from Pro to Growth lowers these limits" */
  readonly warningTitle: Locator;
  readonly limitRows: Locator;
  /** Step 2: "On the effective date, documents older than the new retention period are deleted." */
  readonly retentionNote: Locator;
  /** Step 3: "Pro → Growth on Jan 10, 2027, the end of your current term. You keep Pro until then." */
  readonly summary: Locator;
  readonly noRefund: Locator;
  readonly cancelAtBillingNote: Locator;
  /** Users to remove (DN-5): one checkbox per user */
  readonly userCheckboxes: Locator;
  readonly continueButton: Locator;
  readonly confirmButton: Locator;
  readonly cancelButton: Locator;
  readonly backButton: Locator;
  /** The X in the top right corner */
  readonly closeButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Downgrade your plan', exact: true }) });
    this.heading = this.root.getByRole('heading', { name: 'Downgrade your plan', exact: true });
    this.step = this.root.getByText(/^Step \d of \d$/);
    this.planCards = this.root.locator('button[type="button"]').filter({ hasText: /\/\s*month/ });
    this.loadingPlans = this.root.getByText('Loading plans...', { exact: true });
    this.warningTitle = this.root.getByText(/^Moving from \w+ to [\w ]+ lowers these limits$/);
    this.limitRows = this.root.locator('li');
    this.retentionNote = this.root.getByText('On the effective date, documents older than the new retention period are deleted.', { exact: true });
    this.summary = this.root.getByText(/the end of your current term\. You keep \w+ until then\./);
    this.noRefund = this.root.getByText(/^No refund for the rest of the current term\./);
    this.cancelAtBillingNote = this.root.getByText('You can cancel the downgrade on the Billing page before the effective date.', { exact: true });
    this.userCheckboxes = this.root.getByRole('checkbox');
    this.continueButton = this.root.getByRole('button', { name: 'Continue', exact: true });
    this.confirmButton = this.root.getByRole('button', { name: /^Confirm downgrade to [\w ]+$/ });
    this.cancelButton = this.root.getByRole('button', { name: 'Cancel', exact: true });
    this.backButton = this.root.getByRole('button', { name: 'Back', exact: true });
    this.closeButton = this.root.getByRole('button', { name: 'Close', exact: true });
  }

  async waitForOpen(): Promise<void> {
    await expect(this.heading, 'the downgrade pop-up opens').toBeVisible({ timeout: 30000 });
    await expect(this.loadingPlans).toHaveCount(0, { timeout: 30000 });
    await expect(this.step).toHaveText('Step 1 of 3');
  }

  /** Plan card of step 1 (a button holding the plan name, its price and its limits) */
  card(plan: DowngradeTarget): Locator {
    return this.planCards.filter({ has: this.page.locator('span').filter({ hasText: cardName(plan) }) });
  }

  /** The target plans offered, in the order Free, Starter, Growth, Pro */
  async offeredPlans(): Promise<DowngradeTarget[]> {
    const out: DowngradeTarget[] = [];
    for (const plan of ['Free', 'Starter', 'Growth', 'Pro'] as const) {
      if (await this.card(plan).count()) out.push(plan);
    }
    return out;
  }

  async selectPlan(plan: DowngradeTarget): Promise<void> {
    await expect(this.card(plan), `${plan} is offered`).toBeVisible();
    await this.card(plan).click();
    await expect(this.continueButton).toBeEnabled();
  }

  /** Step 1 -> step 2 (the limits the downgrade lowers) */
  async toLimits(plan: DowngradeTarget): Promise<void> {
    await this.selectPlan(plan);
    await this.continueButton.click();
    await expect(this.step).toHaveText(/^Step 2 of \d$/);
  }

  /** Value of a limit row of step 2 ("10 → 5") */
  limit(row: LimitRow): Locator {
    return this.limitRows.filter({ has: this.page.locator('span').filter({ hasText: new RegExp(`^${row}$`) }) }).locator('span').last();
  }

  /** Row text of a user checkbox (name / email next to it) */
  userRow(checkbox: Locator): Locator {
    return checkbox.locator('xpath=ancestor::*[self::label or self::li or self::tr or @role="row" or @role="option"][1]');
  }
}

/**
 * The scheduled downgrade, the same on the Billing Overview (Admin) and the organization page (Super Admin), QA Dec 2026:
 *   CURRENT SUBSCRIPTION  "Pro (Monthly)"  badge "Downgrading to Growth on 1/10/2027"
 *   banner "Your plan changes from Pro to Growth on 1/10/2027 and then renews as Growth."  "Cancel downgrade"
 * "Cancel downgrade" asks in the banner first: "Keep Pro? It will continue to renew as before."
 *   [orange: confirms the cancellation, "Cancelling..." while it runs]  [Keep downgrade]
 */
export class PendingDowngrade {
  readonly page: Page;
  /** Badge next to the current plan: "Downgrading to Growth on 1/10/2027" */
  readonly note: Locator;
  /** "Your plan changes from Pro to Growth on 1/10/2027 and then renews as Growth." */
  readonly banner: Locator;
  readonly cancelButton: Locator;
  /** "Keep Pro? It will continue to renew as before." (after Cancel downgrade) */
  readonly keepPrompt: Locator;
  /** Confirms the cancellation (the orange button next to the prompt) */
  readonly confirmCancelButton: Locator;
  /** Leaves the downgrade scheduled */
  readonly keepDowngradeButton: Locator;

  constructor(page: Page) {
    this.page = page;
    const main = page.locator('main');
    this.note = main.getByText(/^Downgrading to [\w ]+ on \S+$/).first();
    this.banner = main.getByText(/^Your plan changes from \w+ to [\w ]+ on \S+ and then renews as [\w ]+\.$/).first();
    this.cancelButton = main.getByRole('button', { name: 'Cancel downgrade', exact: true }).first();
    this.keepPrompt = main.getByText(/^Keep \w+\? It will continue to renew as before\.$/).first();
    this.keepDowngradeButton = main.getByRole('button', { name: 'Keep downgrade', exact: true }).first();
    this.confirmCancelButton = this.keepPrompt
      .locator('xpath=..')
      .getByRole('button')
      .filter({ hasNotText: /^Keep downgrade$/ })
      .first();
  }

  /** Cancel downgrade, then confirms it in the "Keep <plan>?" prompt */
  async cancel(): Promise<void> {
    await this.cancelButton.click();
    await expect(this.keepPrompt).toBeVisible();
    await this.confirmCancelButton.click();
  }

  /** Cancel downgrade, then Keep downgrade: the downgrade stays scheduled */
  async keep(): Promise<void> {
    await this.cancelButton.click();
    await expect(this.keepPrompt).toBeVisible();
    await this.keepDowngradeButton.click();
    await expect(this.keepPrompt).toBeHidden();
  }
}
