import { Page, Locator, FrameLocator, expect } from '@playwright/test';
import { BasePage } from './base.page';

export type BillingPlan = 'Starter' | 'Growth' | 'Pro';
export type BillingPeriod = 'Monthly' | 'Yearly';
export type BillingTab = 'Overview' | 'Payment Methods' | 'Billing History';

export interface TestCard {
  number: string;
  /** MM/YY as typed by a user, e.g. "12/26" */
  expiry: string;
  cvc: string;
}

/**
 * Plan picker (Starter / Growth / Pro cards with a Monthly / Yearly period). The same component is used on the
 * admin's Settings > Billing page and in the Super Admin's "Pay Now" panel on the organization details page.
 */
export class PlanPicker {
  readonly page: Page;
  readonly root: Locator;
  readonly periodLabel: Locator;
  /** Message shown when another plan is chosen while a subscription renews automatically */
  readonly switchBlockedMessage: Locator;

  constructor(page: Page, root: Locator) {
    this.page = page;
    this.root = root;
    // "Subscription period *" (mandatory marker inside the label)
    this.periodLabel = root.getByText(/^Subscription period\s*\*?$/);
    this.switchBlockedMessage = root.getByText(
      'This organization already has a subscription that renews automatically. Cancel it first to switch plans.',
      { exact: true },
    );
  }

  periodRadio(period: BillingPeriod): Locator {
    return this.root.getByRole('radio').and(this.root.locator(`[value="${period.toLowerCase()}"]`));
  }

  /** Label next to a period radio ("Monthly" / "Yearly (save 9%)") */
  periodOption(period: BillingPeriod): Locator {
    return this.root.locator('label').filter({ hasText: period === 'Monthly' ? /^Monthly$/ : /^Yearly/ });
  }

  async selectPeriod(period: BillingPeriod): Promise<void> {
    await this.periodRadio(period).click();
    await expect(this.periodRadio(period)).toHaveAttribute('aria-checked', 'true');
  }

  /** The plan card (a role=button tile whose aria-pressed reflects the selection) */
  card(plan: BillingPlan): Locator {
    return this.root.locator('[role="button"][aria-pressed]').filter({ has: this.page.getByRole('heading', { name: plan, exact: true }) });
  }

  /** Card call-to-action: "Get Started" / "Current Plan" / "Contact Sales" */
  cta(plan: BillingPlan): Locator {
    return this.card(plan).locator('button[type="button"]').last();
  }

  /** Green "Current Plan" ribbon on top of the subscribed plan */
  currentPlanBadge(plan: BillingPlan): Locator {
    return this.card(plan).locator('span').filter({ hasText: /^Current Plan$/ }).first();
  }

  price(plan: BillingPlan): Locator {
    return this.card(plan).locator('span').filter({ hasText: /^\$[\d,]+$/ }).first();
  }

  features(plan: BillingPlan): Locator {
    return this.card(plan).locator('li');
  }

  async selectPlan(plan: BillingPlan): Promise<void> {
    await this.card(plan).click();
    await expect(this.card(plan)).toHaveAttribute('aria-pressed', 'true');
  }
}

/** Stripe Payment Element (an iframe) used on the Billing page and on Stripe's hosted invoice page */
export class StripePaymentElement {
  readonly page: Page;
  readonly frame: FrameLocator;
  readonly cardTab: Locator;
  readonly cardNumber: Locator;
  readonly expiry: Locator;
  readonly cvc: Locator;
  readonly country: Locator;
  readonly postalCode: Locator;
  /**
   * Stripe Link ("save my information for faster checkout"). Stripe shows it only in some countries, by the
   * browser's IP address: not from India (local runs), but from the US (GitHub's runners). When its opt-in is
   * ticked, Stripe asks for a mobile number ("Your phone number is incomplete.") and the payment cannot be sent.
   */
  readonly linkOptIn: Locator;
  readonly linkPhone: Locator;

  constructor(page: Page, iframeSelector = 'iframe[src*="elements-inner-payment"]') {
    this.page = page;
    this.frame = page.frameLocator(iframeSelector).first();
    this.cardTab = this.frame.getByRole('button', { name: 'Card', exact: true });
    this.cardNumber = this.frame.locator('input[name="number"]');
    this.expiry = this.frame.locator('input[name="expiry"]');
    this.cvc = this.frame.locator('input[name="cvc"]');
    this.country = this.frame.locator('select[name="country"]');
    this.postalCode = this.frame.locator('input[name="postalCode"]');
    this.linkOptIn = this.frame
      .getByRole('checkbox', { name: /save my (information|info)|faster checkout|1-click checkout|link/i })
      .or(this.frame.locator('input[type="checkbox"][name*="link" i], input[type="checkbox"][id*="link" i]'))
      .first();
    this.linkPhone = this.frame.locator('input[type="tel"], input[name="phoneNumber"], input[autocomplete="tel"], input[autocomplete="tel-national"]').first();
  }

  async selectCard(): Promise<void> {
    await this.cardTab.click();
    await expect(this.cardNumber).toBeVisible({ timeout: 30000 });
  }

  /** Types the card like a user (Stripe formats the value while typing) */
  async fillCard(card: TestCard): Promise<void> {
    await this.cardNumber.click();
    await this.cardNumber.pressSequentially(card.number.replace(/\s+/g, ''), { delay: 30 });
    await this.expiry.pressSequentially(card.expiry.replace(/\D/g, ''), { delay: 30 });
    await this.cvc.pressSequentially(card.cvc, { delay: 30 });
    // A ZIP code is only asked for some countries (e.g. United States)
    if (await this.postalCode.isVisible().catch(() => false)) await this.postalCode.fill('10001');
    await expect(this.cardNumber).toHaveValue(card.number.replace(/\s+/g, '').replace(/(\d{4})(?=\d)/g, '$1 '));
    await this.skipLink();
  }

  /**
   * Stripe Link (shown when the browser is in the US, e.g. on GitHub's runners): the "save my information" opt-in is
   * unticked so no phone number is needed; if Stripe still asks for the mobile number, Stripe's sample US number
   * (the field's own placeholder) completes the form. Nothing happens where Link is not shown (local runs from India).
   */
  async skipLink(): Promise<void> {
    // the Link section opens once the card is complete
    await this.page.waitForTimeout(1000);
    if ((await this.linkOptIn.isVisible().catch(() => false)) && (await this.linkOptIn.isChecked().catch(() => false))) {
      await this.linkOptIn.uncheck({ force: true }).catch(() => this.linkOptIn.click({ force: true }));
      await this.page.waitForTimeout(500);
    }
    if (await this.linkPhone.isVisible().catch(() => false)) {
      if (!(await this.linkPhone.inputValue().catch(() => ''))) await this.linkPhone.pressSequentially('2015550123', { delay: 30 });
    }
  }
}

/**
 * Clicks a button below a Stripe Payment Element. Once the card is complete, Stripe expands the optional
 * "Save my information" (Link) fields and the iframe grows, which moves the button: clicking while it moves
 * lands on the iframe instead. Wait until the button stays at the same position, then click.
 */
export async function clickWhenSettled(button: Locator): Promise<void> {
  let previous = '';
  for (let i = 0; i < 30; i++) {
    await button.scrollIntoViewIfNeeded();
    const box = JSON.stringify(await button.boundingBox());
    if (box === previous) break;
    previous = box;
    await button.page().waitForTimeout(400);
  }
  await button.click();
}

/**
 * "Upgrade your plan" pop-up (mid-term upgrade of an active paid plan), opened by "Upgrade plan" on the Billing
 * Overview, from General settings (which redirects to Billing and opens it) or by the Super Admin on the organization
 * details page. QA, Nov 2026:
 *   "Upgrade your plan" / "Choose a higher plan" / "Currently on Starter"
 *   plan cards (higher plans only): "Growth  Selected  $449 / month  5 users · 399 documents / month", "Pro  Choose ..."
 *   "01 · PAY TODAY  $200  One-time upgrade charge  Growth · monthly plan $449  Less Starter · current plan - $249"
 *   "02 · AVAILABLE IMMEDIATELY  Starter → Growth  399 Growth limit - 0 Already used = 399 Remaining  Usage carries over"
 *   "03 · AUTOMATIC RENEWAL  Renewal date Dec 27, 2026  Plan renewing Growth · monthly  Renewal amount $449 / month"
 *   "Note: The above benefits will apply on payment. ... contact support."  "Cancel"  "Continue to pay $200 & upgrade to Growth"
 * Without a saved card it shows Stripe's card form.
 */
export class UpgradePlanDialog {
  readonly page: Page;
  readonly root: Locator;
  readonly heading: Locator;
  /** "Currently on Starter" */
  readonly currentlyOn: Locator;
  /** "= 399" Remaining (step 02) */
  readonly remaining: Locator;
  readonly payTodayStep: Locator;
  readonly availableStep: Locator;
  readonly renewalStep: Locator;
  readonly benefitsNote: Locator;
  readonly supportNote: Locator;
  /** "Auto-renewal ... turned back on" (shown when auto-renewal was cancelled) */
  readonly autoRenewalOnNote: Locator;
  readonly savedCard: Locator;
  readonly paymentElement: StripePaymentElement;
  readonly cancelButton: Locator;
  readonly payButton: Locator;
  readonly error: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole('dialog').filter({ hasText: /Upgrade your plan/i });
    this.heading = this.root.getByText('Upgrade your plan', { exact: true }).first();
    this.currentlyOn = this.root.getByText(/^Currently on \w+$/).first();
    this.remaining = this.root.getByText('Remaining', { exact: true }).locator('xpath=preceding-sibling::*[1]');
    this.payTodayStep = this.root.getByText(/Pay today/i).first();
    this.availableStep = this.root.getByText(/Available immediately/i).first();
    this.renewalStep = this.root.getByText(/Automatic renewal/i).first();
    this.benefitsNote = this.root.getByText(/benefits .*(apply|available|start).*payment|on payment/i).first();
    this.supportNote = this.root.getByText(/contact (our )?support/i).first();
    this.autoRenewalOnNote = this.root.getByText(/auto-?renewal.*(turned|switched|back) on|turn(s|ed)? auto-?renewal (back )?on|re-?enable/i).first();
    this.savedCard = this.root.getByText(/(visa|card|ending|•+)\s*.*4242/i).first();
    this.paymentElement = new StripePaymentElement(page, '[role="dialog"] iframe[title*="Secure payment input"]');
    this.cancelButton = this.root.getByRole('button', { name: 'Cancel', exact: true });
    this.payButton = this.root.getByRole('button', { name: /^((Continue to pay|Pay) \$[\d,.]+ & upgrade to \w+|Processing\.*|Upgrading\.*)$/i });
    this.error = this.root.locator('.text-red-600, [role="alert"]').first();
  }

  /** Plan selection card of the pop-up (the plan name with its "Selected" / "Choose" marker) */
  card(plan: BillingPlan): Locator {
    return this.root
      .getByText(plan, { exact: true })
      .locator('xpath=ancestor::*[.//*[normalize-space()="Selected" or normalize-space()="Choose"]][1]')
      .first();
  }

  /** Names of the plans offered in the pop-up */
  async offeredPlans(): Promise<BillingPlan[]> {
    const out: BillingPlan[] = [];
    for (const plan of ['Starter', 'Growth', 'Pro'] as const) {
      if (await this.card(plan).count()) out.push(plan);
    }
    return out;
  }

  async selectPlan(plan: BillingPlan): Promise<void> {
    await this.card(plan).click();
    await expect(this.card(plan), `${plan} card`).toContainText('Selected');
    await expect(this.payButton, `pay button for ${plan}`).toHaveText(new RegExp(`upgrade to ${plan}$`, 'i'));
  }

  /** Amount of the pay button ("Pay $200.00 & upgrade to Growth" -> "$200.00") */
  async payAmount(): Promise<string> {
    return ((await this.payButton.innerText()).match(/\$[\d,]+(\.\d{2})?/) ?? [''])[0];
  }

  async waitForOpen(): Promise<void> {
    await expect(this.root).toBeVisible({ timeout: 30000 });
    await expect(this.payButton.or(this.root.getByText(/no higher plan|highest plan/i)).first()).toBeVisible({ timeout: 30000 });
  }
}

/** Settings > Billing (organization admin) */
export class BillingPage extends BasePage {
  readonly heading: Locator;
  readonly subtitle: Locator;
  readonly plans: PlanPicker;

  // Overview: current subscription card
  readonly subscriptionCard: Locator;
  readonly subscriptionPlan: Locator;
  readonly subscriptionBadge: Locator;
  readonly subscriptionStatusText: Locator;
  readonly cancelSubscriptionButton: Locator;
  readonly cancelPrompt: Locator;
  readonly confirmCancelButton: Locator;
  readonly keepSubscriptionButton: Locator;
  readonly switchPlansNote: Locator;
  readonly selectedPlanValue: Locator;
  /** Plan upgrade (replaces "Pay Now" while a paid plan is active) */
  readonly upgradePlanButton: Locator;
  readonly payNowButton: Locator;
  /** "Upgraded from Starter on 11/24/2026" */
  readonly upgradedNote: Locator;
  readonly upgradeDialog: UpgradePlanDialog;
  /** "You are already on the highest plan (Pro). There is no higher plan to upgrade to." (Billing Overview on Pro) */
  readonly highestPlanMessage: Locator;

  // Payment Methods tab
  readonly subscribingTo: Locator;
  readonly subscribingAmount: Locator;
  readonly chargeNote: Locator;
  readonly paymentElement: StripePaymentElement;
  readonly subscribeButton: Locator;
  readonly paymentError: Locator;

  // Billing History tab
  readonly historyTable: Locator;
  readonly historyHeaders: Locator;
  readonly historyRows: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: 'Billing', level: 1, exact: true });
    this.subtitle = page.getByText('Manage your plan, payment methods, and billing history', { exact: true });
    this.plans = new PlanPicker(page, page.locator('main'));

    this.subscriptionCard = page.locator('main div.rounded-xl').filter({ has: page.getByText('Current Subscription', { exact: true }) });
    this.subscriptionPlan = this.subscriptionCard.locator('p.text-lg');
    this.subscriptionBadge = this.subscriptionCard.locator('span.rounded-full');
    this.subscriptionStatusText = this.subscriptionCard.getByText(/^(Renews automatically on|Auto-renewal is off\.|This subscription has ended)/);
    this.cancelSubscriptionButton = this.subscriptionCard.getByRole('button', { name: 'Cancel subscription', exact: true });
    this.cancelPrompt = this.subscriptionCard.getByText('Cancel auto-renewal? Your plan stays active until the end of this period.', { exact: true });
    this.confirmCancelButton = this.subscriptionCard.getByRole('button', { name: /^(Yes, cancel|Cancelling\.\.\.)$/ });
    this.keepSubscriptionButton = this.subscriptionCard.getByRole('button', { name: 'Keep subscription', exact: true });
    this.switchPlansNote = page.getByText(
      'Your plan renews automatically. To switch plans, cancel this subscription and choose a new plan once it ends.',
      { exact: true },
    );
    this.selectedPlanValue = page.getByText('Selected Plan', { exact: true }).locator('xpath=following-sibling::p[1]');
    this.upgradePlanButton = page.locator('main').getByRole('button', { name: /^Upgrade plan$/i });
    this.payNowButton = page.locator('main').getByRole('button', { name: 'Pay Now', exact: true });
    this.upgradedNote = page.locator('main').getByText(/Upgraded from \w+ on /i).first();
    this.upgradeDialog = new UpgradePlanDialog(page);
    this.highestPlanMessage = page.getByText(/^You are already on the highest plan \(\w+\)\. There is no higher plan to upgrade to\.$/).first();

    this.subscribingTo = page.getByText(/^Subscribing to /);
    this.subscribingAmount = this.subscribingTo.locator('xpath=following-sibling::span[1]');
    this.chargeNote = page.getByText(/^Your card will be charged automatically every (month|year) until you cancel\.$/);
    this.paymentElement = new StripePaymentElement(page, 'main iframe[title*="Secure payment input"]');
    this.subscribeButton = page.getByRole('button', { name: /^(Subscribe for \$[\d,.]+|Processing\.\.\.)$/ });
    this.paymentError = this.subscribeButton.locator('xpath=preceding-sibling::p[contains(@class,"text-red-600")][1]');

    this.historyTable = page.locator('main table');
    this.historyHeaders = this.historyTable.locator('thead th');
    this.historyRows = this.historyTable.locator('tbody tr');
  }

  tab(name: BillingTab): Locator {
    return this.page.getByRole('tab', { name, exact: true });
  }

  /** Opens Settings > Billing from the sidebar (the Settings group expands on click) */
  async openFromSidebar(): Promise<void> {
    const sidebar = this.page.locator('aside');
    const billing = sidebar.getByRole('button', { name: 'Billing', exact: true }).or(sidebar.getByRole('link', { name: 'Billing', exact: true }));
    if (!(await billing.isVisible().catch(() => false))) {
      await sidebar.getByRole('button', { name: 'Settings', exact: true }).or(sidebar.getByText('Settings', { exact: true })).first().click();
    }
    await billing.first().click();
    await this.page.waitForURL(/\/settings\/billing$/);
    await this.waitForBillingLoaded();
  }

  async goto(): Promise<void> {
    await this.navigateTo('/settings/billing');
    await this.waitForBillingLoaded();
  }

  /** Billing data (organization + plans) is loaded once the plan cards are rendered */
  async waitForBillingLoaded(): Promise<void> {
    await expect(this.heading).toBeVisible({ timeout: 30000 });
    await expect(this.page.getByText(/^Loading\.\.\.$/)).toHaveCount(0, { timeout: 30000 });
    await expect(this.plans.card('Growth')).toBeVisible({ timeout: 30000 });
  }

  async openTab(name: BillingTab): Promise<void> {
    await this.tab(name).click();
    await expect(this.tab(name)).toHaveAttribute('aria-selected', 'true');
    if (name === 'Billing History') {
      await expect(this.historyRows.first().or(this.page.getByText('No payments yet.', { exact: true }))).toBeVisible({ timeout: 30000 });
    }
  }

  /** Get Started on a plan: the app creates the subscription and opens the Payment Methods tab with Stripe's form */
  async startCheckout(plan: BillingPlan, period: BillingPeriod = 'Monthly'): Promise<void> {
    await this.plans.selectPeriod(period);
    await this.plans.selectPlan(plan);
    const created = this.page.waitForResponse((r) => /\/api\/createSubscription\b/.test(r.url()) && r.request().method() === 'POST', { timeout: 60000 });
    await this.plans.cta(plan).click();
    expect((await created).status(), 'createSubscription API status').toBe(200);
    await expect(this.tab('Payment Methods')).toHaveAttribute('aria-selected', 'true');
    await expect(this.paymentElement.cardTab).toBeVisible({ timeout: 60000 });
  }

  /** Reloads until the subscription card shows the expected badge (payments are applied by Stripe webhooks) */
  async waitForSubscriptionBadge(badge: RegExp, timeout = 120000): Promise<void> {
    await expect(async () => {
      await this.goto();
      await expect(this.subscriptionBadge).toHaveText(badge, { timeout: 5000 });
    }).toPass({ timeout, intervals: [3000, 5000, 10000] });
  }

  historyCell(row: Locator, column: string): Locator {
    return row.locator('td').nth(
      ['Invoice', 'Paid on', 'Plan', 'Type', 'Service period', 'Card', 'Amount', 'Invoice PDF'].indexOf(column),
    );
  }

  downloadButton(row: Locator): Locator {
    return row.getByRole('button', { name: /^(Download|Preparing\.\.\.)$/ });
  }
}

/** Stripe-hosted invoice page opened from the "Pay Now" button of the Payment Failed email */
export class StripeInvoicePage {
  readonly page: Page;
  readonly amount: Locator;
  readonly invoiceTo: Locator;
  readonly invoiceNumber: Locator;
  readonly usdCurrency: Locator;
  readonly paymentElement: StripePaymentElement;
  readonly payButton: Locator;
  readonly paidHeading: Locator;
  readonly paidAmount: Locator;
  readonly paymentMethod: Locator;

  constructor(page: Page) {
    this.page = page;
    this.amount = page.getByText(/^\$[\d,]+\.\d{2}$/).first();
    // Label and value are in two cells of a table row: <td><span>To</span></td><td>…</td>
    this.invoiceTo = StripeInvoicePage.valueOf(page, 'To');
    this.invoiceNumber = StripeInvoicePage.valueOf(page, 'Invoice');
    // The page offers the customer's local currency next to USD (geolocation): pay in USD
    this.usdCurrency = page.frameLocator('iframe[src*="elements-inner-currency-selector"]').first().getByText(/^\$[\d,]+\.\d{2}$/);
    this.paymentElement = new StripePaymentElement(page);
    this.payButton = page.getByRole('button', { name: /^Pay/ }).last();
    this.paidHeading = page.getByText('Invoice paid', { exact: true });
    this.paidAmount = this.paidHeading.locator('xpath=following::*[normalize-space()][1]');
    this.paymentMethod = StripeInvoicePage.valueOf(page, 'Payment method');
  }

  static valueOf(page: Page, label: string): Locator {
    return page.getByText(label, { exact: true }).locator('xpath=ancestor::td[1]/following-sibling::td[1]');
  }

  async waitForLoaded(): Promise<void> {
    await expect(this.amount).toBeVisible({ timeout: 60000 });
    await expect(this.paymentElement.cardTab.or(this.paidHeading)).toBeVisible({ timeout: 60000 });
  }

  async chooseUsd(): Promise<void> {
    if (await this.usdCurrency.isVisible().catch(() => false)) await this.usdCurrency.click();
  }
}
