import { Page, Locator, Response, expect } from '@playwright/test';
import { BasePage } from '../base.page';

/*
 * Settings > Plan Management (Super Admin only), Nov 2026 UI.
 *   /settings/plans            list: counts (Archived plans (N), Available plans, Active organizations, Paid plans) and
 *                              one card per predefined plan (Free Trial, Starter, Growth, Pro): price, period,
 *                              "Everything in <plan>, plus:", usage labels, benefits, "N active organizations",
 *                              "Updated <date>" / "Not edited yet", "Edit plan", "Archive <plan>" (not on Free Trial)
 *   /settings/plans/<planId>   Edit plan: fixed details (name, Plan ID, price, billing period, description), usage
 *                              limits (Maximum users, Documents per month), retention (days 1-120, grace; total <= 149),
 *                              plan benefits (generated usage labels + "Add benefit" / "Remove benefit"), live preview,
 *                              Reset / Save changes
 *   Archived plans view        "Archived Plans": the archived plans and their Unarchive action
 * Data: GET /api/listAllPlans (plans with maxUsers, monthlyDocCount, retentionDays, retentionGraceDays,
 * additionalFeatures, usageLabels, inheritsFrom, archived, activeOrgCount).
 */

export type PlanName = 'Free Trial' | 'Starter' | 'Growth' | 'Pro';
export const PLAN_NAMES: PlanName[] = ['Free Trial', 'Starter', 'Growth', 'Pro'];

export interface PlanData {
  planId: string;
  name: PlanName;
  description: string;
  price: number;
  billingPeriod: string;
  maxUsers: number;
  monthlyDocCount: number;
  docAllowance?: number;
  retentionDays: number;
  retentionGraceDays?: number;
  inheritsFrom: string | null;
  isTrial?: boolean;
  usageLabels: string[];
  additionalFeatures: string[];
  features: string[];
  archived: boolean;
  activeOrgCount: number;
  updatedAt?: string;
}

const isListPlans = (r: Response) => r.request().method() === 'GET' && /\/api\/listAllPlans\b/.test(r.url());

export class PlanManagementPage extends BasePage {
  readonly main: Locator;
  readonly heading: Locator;
  readonly subtitle: Locator;
  readonly archivedPlansButton: Locator;
  readonly navLink: Locator;

  constructor(page: Page) {
    super(page);
    this.main = page.locator('main').last();
    this.heading = this.main.getByRole('heading', { name: 'Plan Management', exact: true });
    this.subtitle = this.main.getByText('Manage usage limits, retention and benefits for your predefined plans.', { exact: true });
    this.archivedPlansButton = this.main.getByRole('button', { name: /^Archived plans \(\d+\)$/ });
    this.navLink = page.locator('aside').getByRole('button', { name: 'Plan Management', exact: true }).or(page.locator('aside').getByRole('link', { name: 'Plan Management', exact: true })).first();
  }

  /** Opens the list and returns the plans the page loaded (listAllPlans) */
  async open(): Promise<PlanData[]> {
    let plans: PlanData[] | undefined;
    for (let attempt = 1; !plans; attempt++) {
      const loaded = this.page.waitForResponse(isListPlans, { timeout: 60_000 });
      await this.navigateTo('/settings/plans');
      try {
        plans = ((await (await loaded).json()) as { plans: PlanData[] }).plans;
      } catch (err) {
        // The browser sometimes drops the body of a response the page fetched twice: load the page again
        if (attempt >= 3) throw err;
      }
    }
    await expect(this.heading).toBeVisible({ timeout: 30_000 });
    await expect(this.planCard(PLAN_NAMES[0]).or(this.main.getByText(/No (available )?plans/i)).first()).toBeVisible({ timeout: 30_000 });
    return plans;
  }

  /** Opens Settings > Plan Management from the sidebar (the Settings group expands on click) */
  async openFromSidebar(): Promise<PlanData[]> {
    const aside = this.page.locator('aside');
    if (!(await this.navLink.isVisible().catch(() => false))) await aside.getByRole('button', { name: 'Settings', exact: true }).click();
    const loaded = this.page.waitForResponse(isListPlans, { timeout: 60_000 });
    await this.navLink.click();
    await this.page.waitForURL(/\/settings\/plans$/);
    const plans = ((await (await loaded).json()) as { plans: PlanData[] }).plans;
    await expect(this.heading).toBeVisible({ timeout: 30_000 });
    return plans;
  }

  /** Number shown above a summary label ("4" above "Available plans") */
  stat(label: 'Available plans' | 'Active organizations' | 'Paid plans'): Locator {
    return this.main.locator(`xpath=.//span[normalize-space()="${label}"]/preceding-sibling::span[1]`).first();
  }

  async statValue(label: 'Available plans' | 'Active organizations' | 'Paid plans'): Promise<number> {
    return Number((await this.stat(label).innerText()).replace(/[^\d]/g, ''));
  }

  async archivedCount(): Promise<number> {
    return Number((await this.archivedPlansButton.innerText()).match(/\((\d+)\)/)![1]);
  }

  /** A plan card of the list (or of the Archived Plans view): the rounded card around the plan's <h3> */
  planCard(name: PlanName): Locator {
    return this.main.locator(`xpath=.//h3[normalize-space()="${name}"]/ancestor::div[contains(@class,"rounded-xl")][1]`);
  }

  /** Names of the plan cards shown, in order */
  async cardNames(): Promise<string[]> {
    return (await this.main.locator('h3').allInnerTexts()).map((t) => t.trim());
  }

  /** "4 predefined plans" next to the Available plans heading */
  readonly predefinedCount = () => this.main.getByText(/^\d+ predefined plans?$/);

  /** Usage / benefit lines of a card */
  cardFeatures(name: PlanName): Locator {
    return this.planCard(name).locator('li');
  }

  price(name: PlanName): Locator {
    return this.planCard(name).locator('span.text-4xl');
  }

  /** "Everything in Starter, plus:" / "Free Trial:" */
  inherits(name: PlanName): Locator {
    return this.planCard(name).locator('p.text-xs.font-semibold');
  }

  editButton(name: PlanName): Locator {
    return this.planCard(name).getByRole('button', { name: 'Edit plan', exact: true });
  }

  archiveButton(name: PlanName): Locator {
    return this.main.getByRole('button', { name: `Archive ${name}`, exact: true });
  }

  /** "N active organizations" of a card */
  orgCount(name: PlanName): Locator {
    return this.planCard(name).getByText(/^\d+ active organizations?$/);
  }

  /** "Updated 11/26/2026" / "Not edited yet" of a card */
  updated(name: PlanName): Locator {
    return this.planCard(name).getByText(/^(Updated \S+|Not edited yet)$/);
  }

  /** Text lines of a card */
  async cardLines(name: PlanName): Promise<string[]> {
    return (await this.planCard(name).innerText()).split('\n').map((l) => l.trim()).filter(Boolean);
  }

  // ---------------------------------------------------------------- Archive

  archiveDialog(): Locator {
    return this.page.getByRole('alertdialog').or(this.page.getByRole('dialog')).filter({ hasText: /^Archive / }).last();
  }

  /**
   * Archive <plan> > Archive plan. In QA the archivePlan request (POST, also used to unarchive) can stay unanswered
   * for minutes while the dialog stays open, although the plan is archived on the server. So: wait up to
   * `answerMs` for the answer; without one, confirm the result from another tab (listAllPlans).
   */
  async archive(name: PlanName, answerMs = 60_000): Promise<ArchiveOutcome> {
    await this.archiveButton(name).click();
    const dialog = this.archiveDialog();
    await expect(dialog).toContainText(`Archive ${name}?`);
    const started = Date.now();
    const answer = this.page.waitForResponse(isArchiveCall, { timeout: answerMs }).catch(() => undefined);
    await dialog.getByRole('button', { name: 'Archive plan', exact: true }).click();
    return this.settle(name, true, await answer, started, dialog);
  }

  /** Waits for the archived state of a plan from another tab of the same session */
  async waitForArchived(name: PlanName, archived: boolean, timeoutMs = 5 * 60_000): Promise<void> {
    const probe = await this.page.context().newPage();
    try {
      await expect
        .poll(async () => !!(await new PlanManagementPage(probe).open()).find((p) => p.name === name)?.archived, {
          message: `${name} ${archived ? 'archived' : 'unarchived'} on the server`,
          timeout: timeoutMs,
          intervals: [5_000, 10_000, 15_000],
        })
        .toBe(archived);
    } finally {
      await probe.close();
    }
  }

  private async settle(name: PlanName, archived: boolean, answer: Response | undefined, started: number, dialog?: Locator): Promise<ArchiveOutcome> {
    if (answer) {
      expect(answer.status(), `${archived ? 'archive' : 'unarchive'} ${name}`).toBeLessThan(300);
      if (dialog) await expect(dialog).toBeHidden();
      return { answered: true, seconds: Math.round((Date.now() - started) / 1000) };
    }
    const dialogOpen = dialog ? await dialog.isVisible().catch(() => false) : false;
    await this.waitForArchived(name, archived);
    return { answered: false, seconds: Math.round((Date.now() - started) / 1000), dialogOpen };
  }

  /** Archived Plans view (from "Archived plans (N)") */
  async openArchived(): Promise<void> {
    await this.archivedPlansButton.click();
    await expect(this.main.getByRole('heading', { name: 'Archived Plans' }).or(this.main.getByText('Archived Plans', { exact: true })).first()).toBeVisible();
  }

  readonly backToAvailableButton = () => this.main.getByRole('button', { name: 'Back to available plans', exact: true });
  /** "2 archived plans" on the Archived Plans view */
  readonly archivedTotal = () => this.main.getByText(/^\d+ archived plans?$/);
  readonly noArchivedMessage = () => this.main.getByText('No archived plans.', { exact: true });

  unarchiveButton(name: PlanName): Locator {
    return this.planCard(name).getByRole('button', { name: /^Unarchive/ });
  }

  /** Unarchive on the Archived Plans view (with its confirmation, when there is one) */
  async unarchive(name: PlanName, answerMs = 60_000): Promise<ArchiveOutcome> {
    const started = Date.now();
    const answer = this.page.waitForResponse(isArchiveCall, { timeout: answerMs }).catch(() => undefined);
    await this.unarchiveButton(name).click();
    const confirm = this.page.getByRole('alertdialog').or(this.page.getByRole('dialog')).last();
    if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.getByRole('button', { name: /^Unarchive/ }).last().click();
    return this.settle(name, false, await answer, started);
  }
}

/** How an archive / unarchive went: answered by the API (and how fast), or confirmed on the server without an answer */
export interface ArchiveOutcome {
  answered: boolean;
  seconds: number;
  dialogOpen?: boolean;
}

const isArchiveCall = (r: Response) => !['GET', 'OPTIONS'].includes(r.request().method()) && /\/api\/\w*archivePlan\b/i.test(r.url());

/** Text for the report */
export const describeArchive = (what: string, o: ArchiveOutcome) =>
  o.answered
    ? `${what}: the API answered in ${o.seconds}s`
    : `${what}: no API answer after ${o.seconds}s${o.dialogOpen ? ' (the confirmation dialog was still open, without a loading state)' : ''}; the server shows the change`;

/** Edit plan page (/settings/plans/<planId>) */
export class EditPlanPage extends BasePage {
  readonly main: Locator;
  readonly backButton: Locator;
  readonly resetButton: Locator;
  readonly saveButton: Locator;
  readonly notice: Locator;
  readonly maxUsers: Locator;
  readonly documents: Locator;
  readonly retention: Locator;
  readonly grace: Locator;
  readonly addBenefitButton: Locator;
  readonly benefitInputs: Locator;
  readonly preview: Locator;

  constructor(page: Page) {
    super(page);
    this.main = page.locator('main').last();
    this.backButton = this.main.getByRole('button', { name: 'Back to Plan Management', exact: true });
    this.resetButton = this.main.getByRole('button', { name: 'Reset', exact: true });
    this.saveButton = this.main.getByRole('button', { name: /^(Save changes|Saving\.*)$/ });
    this.notice = this.main.getByText(/organization\(s\) (are|is) on this plan/).locator('xpath=..');
    this.maxUsers = this.main.getByLabel('Maximum users');
    // Free Trial: "Total documents (whole trial)"; the paid plans: "Documents per month"
    this.documents = this.main.getByLabel(/^(Documents per month|Total documents \(whole trial\))$/);
    this.retention = this.main.getByLabel('Document history retention');
    this.grace = this.main.getByLabel('Grace period before permanent deletion');
    this.addBenefitButton = this.main.getByRole('button', { name: 'Add benefit', exact: true });
    this.benefitInputs = this.main.getByRole('textbox', { name: /^Benefit \d+$/ });
    // "Live preview" (upper-cased by CSS) and the card below it
    this.preview = this.main.getByText(/^live preview$/i).locator('xpath=following-sibling::div[1]');
  }

  /** Generated usage labels (chips) of the Plan benefits section */
  usageChips(): Locator {
    return this.section('Plan benefits').locator('ul li');
  }

  /** A section of the form by its heading (Plan details, Usage limits, Retention policy, Plan benefits) */
  section(title: 'Plan details' | 'Usage limits' | 'Retention policy' | 'Plan benefits'): Locator {
    return this.main.locator('section').filter({ has: this.page.getByRole('heading', { name: title, exact: true }) });
  }

  previewFeatures(): Locator {
    return this.preview.locator('li');
  }

  heading(name: PlanName): Locator {
    return this.main.getByRole('heading', { name: `Edit ${name}`, exact: true });
  }

  /** Fixed detail value next to its label ("Plan name" -> "Growth") */
  detail(label: 'Plan name' | 'Plan ID' | 'Price' | 'Billing period' | 'Description'): Locator {
    return this.section('Plan details').locator(`xpath=.//dt[normalize-space()="${label}"]/following-sibling::dd[1]`);
  }

  /** Opens the Edit plan page from the card of `name` on the list */
  async openFrom(list: PlanManagementPage, name: PlanName): Promise<void> {
    await list.editButton(name).click();
    await this.page.waitForURL(/\/settings\/plans\/\w+$/);
    await expect(this.heading(name)).toBeVisible({ timeout: 30_000 });
    await expect(this.maxUsers).toBeVisible();
  }

  async values(): Promise<{ users: string; documents: string; retention: string; grace: string; benefits: string[] }> {
    return {
      users: await this.maxUsers.inputValue(),
      documents: await this.documents.inputValue(),
      retention: await this.retention.inputValue(),
      grace: await this.grace.inputValue(),
      benefits: await this.benefitInputs.evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value)),
    };
  }

  /** "Save changes to <plan>?" confirmation (Cancel / Confirm) */
  saveDialog(): Locator {
    return this.page.getByRole('alertdialog').or(this.page.getByRole('dialog')).filter({ hasText: /^Save changes to / }).last();
  }

  /** Save changes > Confirm; resolves with the API exchange */
  async save(): Promise<Response> {
    await this.saveButton.click();
    const dialog = this.saveDialog();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Do you confirm you want to save these changes to the .+ plan\?/);
    const saved = this.page.waitForResponse((r) => !['GET', 'OPTIONS'].includes(r.request().method()) && /\/api\/\w*plan/i.test(r.url()), { timeout: 120_000 });
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    const response = await saved;
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    return response;
  }

  /** Back to Plan Management; accepts the browser's "unsaved changes" prompt when there is one and returns its text */
  async leave(): Promise<string | undefined> {
    let prompt: string | undefined;
    const onDialog = (d: import('@playwright/test').Dialog) => {
      prompt = d.message();
      void d.accept();
    };
    this.page.once('dialog', onDialog);
    await this.backButton.click();
    await this.page.waitForURL(/\/settings\/plans$/, { timeout: 30_000 });
    this.page.off('dialog', onDialog);
    return prompt;
  }

  async addBenefit(text: string): Promise<void> {
    const before = await this.benefitInputs.count();
    await this.addBenefitButton.click();
    await expect(this.benefitInputs).toHaveCount(before + 1);
    await this.benefitInputs.last().fill(text);
  }

  /** "Remove <benefit text>" (or "Remove benefit" while the text is empty) next to each benefit input */
  removeBenefitButtons(): Locator {
    return this.section('Plan benefits').getByRole('button', { name: /^Remove / });
  }

  removeBenefitButton(text: string): Locator {
    return this.section('Plan benefits').getByRole('button', { name: `Remove ${text}`, exact: true });
  }

  /** Removes every added benefit (the generated usage labels stay) */
  async removeAllBenefits(): Promise<void> {
    while ((await this.removeBenefitButtons().count()) > 0) {
      const n = await this.removeBenefitButtons().count();
      await this.removeBenefitButtons().last().click();
      await expect(this.removeBenefitButtons()).toHaveCount(n - 1);
    }
  }
}

/** Usage labels the app generates from the limits */
export const usageLabels = (p: { maxUsers: number; monthlyDocCount: number; retentionDays: number; isTrial?: boolean }) => [
  `${p.maxUsers} ${p.maxUsers === 1 ? 'User' : 'Users'}`,
  `${p.monthlyDocCount.toLocaleString('en-US')} Documents${p.isTrial ? '' : ' /month'}`,
  ...(p.isTrial ? [] : [`${p.retentionDays} Days Document History Retention`]),
];
