import { Page, Locator, Response, expect } from '@playwright/test';
import { BasePage } from './base.page';

/*
 * Analytics page (/analytics), Super Admin, Nov 2026 UI. One page, two views chosen with the third filter:
 *   Manufacturer -> "Performance Analytics": KPI cards (Avg Processing Time, AI Confidence, Processing Rate) from
 *                   GET /api/dashboard, charts (Processing Volume, Accuracy After Review, Processing Time Distribution,
 *                   Document Types) from POST /api/analytics {days | startDate+endDate, organizationName}
 *   Dealer       -> "PO-ACK Analytics": KPI cards, Value at Risk, Reconciliation Funnel, Discrepancy Types, Processing
 *                   Volume, Awaiting ACK - Aging, all from POST /api/getReconAnalytics {from, to, organizationName}
 * Filters: Organization (searchable popover), period (Custom Range / Last 7 / 30 / 90 Days; Custom Range adds From / To
 * date inputs) and the view. The charts are Recharts; the chart grid is aria-busy while its data loads (the analytics
 * API takes up to ~10 s), and shows the previous data faded until then.
 */

export type AnalyticsView = 'Manufacturer' | 'Dealer';
export type AnalyticsPeriod = 'Custom Range' | 'Last 7 Days' | 'Last 30 Days' | 'Last 90 Days';

export interface DashboardData {
  processing: number;
  extracted: number;
  reviewed: number;
  failed: number;
  total: number;
  avgConfidence: number;
  avgProcessingTime: number;
}

export interface PerformanceData {
  processingVolume: { label: string; value: number }[];
  aiAccuracy: { label: string; value: number | null }[];
  processingTime: { range: string; count: number }[];
  documentTypes: { name: string; value: number }[];
  trends: { volume: string; accuracy: string };
}

export interface ReconData {
  range: { from: string; to: string };
  funnel: { poReceived: number; ackReceived: number; matched: number; reviewed: number; discrepancyFound: number; resolved: number };
  discrepancyTypes: { type: string; poCount: number }[];
  ackAging: { total: number; buckets: { label: string; minDays: number; maxDays: number | null; count: number }[] };
  volume: { granularity: 'day' | 'week' | string; series: { period: string; pos: number; acks: number }[] };
  valueAtRisk: { total: number; reviewed: number; unreviewed: number; overcharged: number; undercharged: number; poCount: number };
  totalProjects: number;
}

/** What the Manufacturer view loaded: the two API exchanges */
export interface ManufacturerLoad {
  dashboard: DashboardData;
  dashboardUrl: URL;
  analytics: PerformanceData;
  analyticsRequest: Record<string, unknown>;
}

/** What the Dealer view loaded */
export interface DealerLoad {
  recon: ReconData;
  reconRequest: Record<string, unknown>;
}

const isPost = (r: Response, path: RegExp) => r.request().method() === 'POST' && path.test(new URL(r.url()).pathname);
const isGet = (r: Response, path: RegExp) => r.request().method() === 'GET' && path.test(new URL(r.url()).pathname);

export class AnalyticsPage extends BasePage {
  readonly main: Locator;
  readonly heading: Locator;
  readonly subtitle: Locator;
  readonly orgPicker: Locator;
  readonly orgSearch: Locator;
  readonly periodSelect: Locator;
  readonly viewSelect: Locator;
  readonly fromDate: Locator;
  readonly toDate: Locator;
  /** The chart grid / sections that are aria-busy while their data loads */
  readonly busy: Locator;
  readonly navButton: Locator;

  constructor(page: Page) {
    super(page);
    // the app shell has its own <main>; the page content is the inner one
    this.main = page.locator('main main');
    this.heading = this.main.getByRole('heading', { level: 1 });
    this.subtitle = this.heading.locator('xpath=following-sibling::p[1]');
    this.orgPicker = this.main.locator('[data-slot="popover-trigger"][role="combobox"]');
    this.orgSearch = page.getByPlaceholder('Search organizations...');
    this.periodSelect = this.main.locator('[data-slot="select-trigger"]').filter({ hasText: /Custom Range|Last \d+ Days/ });
    this.viewSelect = this.main.getByRole('combobox', { name: 'Analytics view' });
    this.fromDate = this.main.locator('input[type="date"]').nth(0);
    this.toDate = this.main.locator('input[type="date"]').nth(1);
    this.busy = this.main.locator('[aria-busy="true"]');
    this.navButton = page.locator('aside').getByRole('button', { name: 'Analytics', exact: true });
  }

  async navigate(): Promise<void> {
    await this.navigateTo('/analytics');
    await this.waitForLoaded();
  }

  // =========================================================================
  // Data loading: every filter change is awaited through its API responses
  // =========================================================================

  /** Runs `action` and returns the Manufacturer view's data it loaded (dashboard + analytics) */
  async loadManufacturer(action: () => Promise<unknown>): Promise<ManufacturerLoad> {
    const dash = this.page.waitForResponse((r) => isGet(r, /\/api\/dashboard$/) && new URL(r.url()).search.includes('createdFrom'), { timeout: 90_000 });
    const analytics = this.page.waitForResponse((r) => isPost(r, /\/api\/analytics$/), { timeout: 90_000 });
    await action();
    const [d, a] = await Promise.all([dash, analytics]);
    expect(d.status(), 'dashboard API status').toBe(200);
    expect(a.status(), 'analytics API status').toBe(200);
    const load: ManufacturerLoad = {
      dashboard: (await d.json()) as DashboardData,
      dashboardUrl: new URL(d.url()),
      analytics: (await a.json()) as PerformanceData,
      analyticsRequest: JSON.parse(a.request().postData() || '{}'),
    };
    await this.waitForCharts();
    return load;
  }

  /** Runs `action` and returns the Dealer view's data it loaded */
  async loadDealer(action: () => Promise<unknown>): Promise<DealerLoad> {
    const recon = this.page.waitForResponse((r) => isPost(r, /\/api\/getReconAnalytics$/), { timeout: 90_000 });
    await action();
    const r = await recon;
    expect(r.status(), 'getReconAnalytics API status').toBe(200);
    const load: DealerLoad = { recon: ((await r.json()) as { analytics: ReconData }).analytics, reconRequest: JSON.parse(r.request().postData() || '{}') };
    await this.waitForCharts();
    return load;
  }

  /** Opens Analytics from the sidebar (Manufacturer view, All Organizations, Last 7 Days) */
  async openFromSidebar(): Promise<ManufacturerLoad> {
    const load = await this.loadManufacturer(() => this.navButton.click());
    await expect(this.page).toHaveURL(/\/analytics(\?|$)/);
    return load;
  }

  async waitForCharts(): Promise<void> {
    await expect(this.heading).toBeVisible({ timeout: 30_000 });
    await expect(this.busy, 'analytics data loaded').toHaveCount(0, { timeout: 60_000 });
    // Recharts animates new data in
    await this.page.waitForTimeout(1200);
  }

  // =========================================================================
  // Filters
  // =========================================================================

  /** Option of the open organization popover / period / view select */
  option(name: string | RegExp): Locator {
    return this.page.getByRole('option', { name, exact: typeof name === 'string' });
  }

  async openOrgPicker(): Promise<Locator> {
    await this.orgPicker.click();
    await expect(this.orgSearch).toBeVisible();
    return this.page.locator('[data-slot="popover-content"] [role="option"]');
  }

  /** Picks an organization (case-insensitive name, e.g. "riverstonetech" -> "Riverstonetech") */
  async pickOrg(name: string): Promise<void> {
    await this.openOrgPicker();
    await this.orgSearch.fill(name.trim());
    await this.page.getByRole('option', { name: new RegExp(`^\\s*${name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i') }).first().click();
    await expect(this.orgPicker).toHaveText(new RegExp(`^\\s*${name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'));
  }

  async pickPeriod(period: AnalyticsPeriod): Promise<void> {
    await this.periodSelect.click();
    await this.option(period).click();
    await expect(this.periodSelect).toHaveText(period);
  }

  async pickView(view: AnalyticsView): Promise<void> {
    await this.viewSelect.click();
    await this.option(view).click();
    await expect(this.viewSelect).toHaveText(view);
  }

  /** Custom Range dates (yyyy-mm-dd); the data reloads once both are set */
  async setRange(from: string, to: string): Promise<void> {
    await this.fromDate.fill(from);
    await this.toDate.fill(to);
  }

  // =========================================================================
  // Cards
  // =========================================================================

  /** KPI card: the rounded box holding a <p> title (both views) */
  kpiCard(title: string): Locator {
    return this.main.locator(`xpath=.//p[normalize-space()="${title}"]/ancestor::div[contains(@class,"rounded")][1]`).first();
  }

  /** Big number of a KPI card */
  kpiValue(title: string): Locator {
    return this.kpiCard(title).locator('p[class*="font-bold"]').first();
  }

  /** Chart / section card with an <h2> title */
  card(title: string): Locator {
    return this.main.locator('div.rounded-2xl, section.rounded-2xl').filter({ has: this.page.getByRole('heading', { name: title, exact: true }) });
  }

  /** "↓ 81%" trend badge of a Manufacturer chart */
  trendBadge(title: string): Locator {
    return this.card(title).locator('span.rounded-full').filter({ hasText: /^[↑↓]\s*-?\d+%$/ });
  }

  progressBar(name: string): Locator {
    return this.main.getByRole('progressbar', { name });
  }

  // =========================================================================
  // Recharts
  // =========================================================================

  tooltip(card: Locator): Locator {
    return card.locator('.recharts-tooltip-wrapper');
  }

  /**
   * Hovers each point (line chart dots, or bars) of a chart card, left to right / top to bottom, and returns the
   * tooltip of each: label (first line) and the number after ":".
   */
  async hoverValues(card: Locator, points: 'dots' | 'bars'): Promise<{ label: string; value: number }[]> {
    const marks = card.locator(points === 'dots' ? '.recharts-dot:not(.recharts-active-dot *)' : '.recharts-bar-rectangle');
    const boxes = [];
    for (let i = 0; i < (await marks.count()); i++) {
      const b = await marks.nth(i).boundingBox();
      if (b && b.width > 0 && b.height > 0) boxes.push(b);
    }
    boxes.sort((a, b) => (points === 'dots' ? a.x - b.x : a.y - b.y));
    const out: { label: string; value: number }[] = [];
    for (const b of boxes) {
      await this.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      const tip = this.tooltip(card);
      await expect(tip).toHaveText(/:\s*-?[\d,.]+/, { timeout: 5000 });
      const lines = (await tip.innerText()).split('\n').map((l) => l.trim()).filter(Boolean);
      out.push({ label: lines[0], value: Number((lines.join(' ').match(/:\s*(-?[\d,.]+)/)?.[1] ?? 'NaN').replace(/,/g, '')) });
    }
    await this.page.mouse.move(0, 0);
    return out;
  }
}
