import { Page, Locator, expect } from '@playwright/test';
import { BasePage } from '../base.page';

/**
 * Settings > General (organization admin): organization profile and the Subscription card (plan, limits, "Pay Now" /
 * "Upgrade Plan"). "Upgrade Plan" redirects to Settings > Billing (Overview) and opens the Upgrade Plan pop-up.
 * Written before the plan upgrade reached QA: the route and labels follow the requirement and may need adjusting.
 */
export class GeneralSettingsPage extends BasePage {
  readonly subscriptionCard: Locator;
  readonly upgradePlanButton: Locator;
  readonly payNowButton: Locator;
  /** "Upgraded from Starter on 11/24/2026" */
  readonly upgradedNote: Locator;

  constructor(page: Page) {
    super(page);
    this.subscriptionCard = page
      .locator('main [data-slot="card"], main div.rounded-xl')
      .filter({ has: page.getByText(/^Subscription$/) })
      .last();
    this.upgradePlanButton = this.subscriptionCard.getByRole('button', { name: /^Upgrade plan$/i });
    this.payNowButton = this.subscriptionCard.getByRole('button', { name: 'Pay Now', exact: true });
    this.upgradedNote = this.subscriptionCard.getByText(/Upgraded from \w+ on /i).first();
  }

  /** Opens Settings > General from the sidebar (the Settings group expands on click) */
  async openFromSidebar(): Promise<void> {
    const sidebar = this.page.locator('aside');
    const general = sidebar.getByRole('button', { name: 'General', exact: true }).or(sidebar.getByRole('link', { name: 'General', exact: true }));
    if (!(await general.first().isVisible().catch(() => false))) {
      await sidebar.getByRole('button', { name: 'Settings', exact: true }).or(sidebar.getByText('Settings', { exact: true })).first().click();
    }
    await general.first().click();
    await this.page.waitForURL(/\/settings(\/general)?(\?|$)/);
    await this.waitForGeneralLoaded();
  }

  async goto(): Promise<void> {
    await this.navigateTo('/settings/general');
    await this.waitForGeneralLoaded();
  }

  async waitForGeneralLoaded(): Promise<void> {
    await expect(this.page.getByText(/^Loading\.\.\.$/)).toHaveCount(0, { timeout: 30000 });
    await expect(this.subscriptionCard).toBeVisible({ timeout: 30000 });
  }
}
