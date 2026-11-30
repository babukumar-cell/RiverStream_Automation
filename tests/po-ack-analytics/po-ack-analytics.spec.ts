import { Page, Response } from '@playwright/test';
import { test, expect } from '../../src/fixtures/test.fixture';
import { AnalyticsPage, DealerLoad, ManufacturerLoad } from '../../src/pages/analytics.page';
import { PoAckReconPage, RECON_CARDS } from '../../src/pages/po-ack-recon.page';
import * as df from './support/dealer-flow';
import {
  DISCREPANCY_LABELS,
  EMPTY_RANGE,
  TEXT,
  addDays,
  chronological,
  daysAgo,
  money,
  orgKey,
  pct,
  processingRate,
  shortLabel,
  trendText,
  ymd,
} from './support/analytics-data';

/*
 * Source: Test Cases/Module_Wise_Test_Cases/12_PO_ACK_Analytics.xlsx (TC_POACK_ANALYTICS_001 - 023).
 * The Analytics page as the Super Admin (Settings org filter over all organizations), both views:
 *   Manufacturer - Performance Analytics (KPI cards + 4 charts)
 *   Dealer       - PO-ACK Analytics (KPI cards, Value at Risk, Reconciliation Funnel, Discrepancy Types,
 *                  Processing Volume, Awaiting ACK - Aging)
 * QA data changes every day, so each value on the page is compared with the API response the page loaded.
 * The suite only reads.
 */

/** Cases whose execution video is attached to the report */
const VIDEO = { annotation: { type: 'video', description: 'Execution video attached to the report' } };

const note = (description: string) => test.info().annotations.push({ type: 'note', description });

/** Opens Analytics from the sidebar, as the user does */
async function open(page: Page): Promise<{ analytics: AnalyticsPage; load: ManufacturerLoad }> {
  const analytics = new AnalyticsPage(page);
  await page.goto('/dashboard');
  await expect(analytics.navButton).toBeVisible({ timeout: 30_000 });
  return { analytics, load: await analytics.openFromSidebar() };
}

/** Opens the Dealer view (PO-ACK Analytics), by default over the last 90 days (the QA period with recon data) */
async function openDealer(page: Page, period: 'Last 7 Days' | 'Last 30 Days' | 'Last 90 Days' = 'Last 90 Days'): Promise<{ analytics: AnalyticsPage; load: DealerLoad }> {
  const { analytics } = await open(page);
  let load = await analytics.loadDealer(() => analytics.pickView('Dealer'));
  // the Dealer view starts on Last 30 Days: choosing the selected period again loads nothing
  if ((await analytics.periodSelect.innerText()).trim() !== period) load = await analytics.loadDealer(() => analytics.pickPeriod(period));
  return { analytics, load };
}

const lines = async (card: import('@playwright/test').Locator) =>
  (await card.innerText()).split('\n').map((l) => l.trim()).filter(Boolean);

test.describe('River Stream - PO-ACK Analytics: Analytics page (Super Admin)', () => {
  test.beforeEach(async () => {
    test.setTimeout(240_000);
  });

  // =========================================================================================
  // Page and filters
  // =========================================================================================

  test('TC_POACK_ANALYTICS_001: Verify the Analytics page opens from the sidebar with its default filters', async ({ page }) => {
    const { analytics, load } = await open(page);
    expect(load.analyticsRequest, 'default request: last 7 days, all organizations').toEqual({ days: 7, organizationName: null });
    await expect(analytics.heading).toHaveText(TEXT.manufacturer.heading);
    await expect(analytics.subtitle).toHaveText(TEXT.manufacturer.subtitle);
    await expect(analytics.orgPicker).toHaveText('All Organizations');
    await expect(analytics.periodSelect).toHaveText('Last 7 Days');
    await expect(analytics.viewSelect).toHaveText('Manufacturer');
    for (const kpi of TEXT.manufacturer.kpis) await expect(analytics.kpiCard(kpi), `${kpi} card`).toBeVisible();
    for (const chart of TEXT.manufacturer.charts) await expect(analytics.card(chart), `${chart} chart`).toBeVisible();
  });

  test('TC_POACK_ANALYTICS_002: Verify the Organization filter lists every organization and can be searched', async ({ page }) => {
    const listed = page.waitForResponse((r: Response) => /\/api\/superAdminListOrganizations$/.test(r.url()), { timeout: 60_000 });
    const { analytics } = await open(page);
    const orgs = ((await (await listed).json()) as { organizations: { name: string }[] }).organizations.map((o) => o.name);
    const options = await analytics.openOrgPicker();
    const shown = (await options.allInnerTexts()).map((t) => t.trim());
    note(`${orgs.length} organizations from superAdminListOrganizations; picker: ${shown.join(', ')}.`);
    expect(shown[0], 'first option').toBe('All Organizations');
    expect(shown.slice(1).map(orgKey).sort(), 'every organization is listed').toEqual(orgs.map(orgKey).sort());
    // Search narrows the list
    await analytics.orgSearch.fill('river');
    const filtered = (await options.allInnerTexts()).map((t) => t.trim());
    expect(filtered.length, 'organizations matching "river"').toBeGreaterThan(0);
    for (const name of filtered) expect(name.toLowerCase(), 'search result').toContain('river');
    await expect(options.first()).toBeVisible();
  });

  test('TC_POACK_ANALYTICS_003: Verify the period filter offers Custom Range and the last 7, 30 and 90 days', async ({ page }) => {
    const { analytics } = await open(page);
    await analytics.periodSelect.click();
    await expect(page.getByRole('option')).toHaveText(TEXT.periods);
    await expect(analytics.option('Last 7 Days')).toHaveAttribute('aria-selected', 'true');
  });

  test('TC_POACK_ANALYTICS_004: Verify the view filter switches between Performance Analytics (Manufacturer) and PO-ACK Analytics (Dealer)', async ({ page }) => {
    const { analytics } = await open(page);
    await analytics.viewSelect.click();
    await expect(page.getByRole('option')).toHaveText(TEXT.views);
    await page.keyboard.press('Escape');
    // Dealer
    const dealer = await analytics.loadDealer(() => analytics.pickView('Dealer'));
    note(`Dealer request: ${JSON.stringify(dealer.reconRequest)}.`);
    // the Dealer view has its own default period: the last 30 days, up to today
    await expect(analytics.periodSelect, 'Dealer default period').toHaveText('Last 30 Days');
    expect(dealer.reconRequest, 'Dealer request: last 30 days').toEqual({ from: ymd(daysAgo(29)), to: ymd(new Date()), organizationName: null });
    await expect(analytics.heading).toHaveText(TEXT.dealer.heading);
    await expect(analytics.subtitle).toHaveText(TEXT.dealer.subtitle);
    for (const kpi of TEXT.dealer.kpis) await expect(analytics.kpiCard(kpi), `${kpi} card`).toBeVisible();
    for (const s of TEXT.dealer.sections) await expect(analytics.card(s), `${s} section`).toBeVisible();
    // Back to Manufacturer
    const back = await analytics.loadManufacturer(() => analytics.pickView('Manufacturer'));
    await expect(analytics.heading).toHaveText(TEXT.manufacturer.heading);
    expect(back.analyticsRequest, 'Manufacturer is back on its default period').toEqual({ days: 7, organizationName: null });
    await expect(analytics.periodSelect).toHaveText('Last 7 Days');
    await expect(analytics.card('Document Types')).toBeVisible();
  });

  // =========================================================================================
  // Manufacturer view (Performance Analytics)
  // =========================================================================================

  test('TC_POACK_ANALYTICS_005: Verify the KPI cards show the average processing time, AI confidence and processing rate', async ({ page }) => {
    const { analytics, load } = await open(page);
    const d = load.dashboard;
    note(`dashboard: ${JSON.stringify(d)}.`);
    await expect(analytics.kpiValue('Avg Processing Time')).toHaveText(`${d.avgProcessingTime}s`);
    await expect(analytics.kpiCard('Avg Processing Time')).toContainText('Average time per document');
    await expect(analytics.kpiValue('AI Confidence')).toHaveText(`${d.avgConfidence}%`);
    await expect(analytics.progressBar('AI confidence')).toHaveAttribute('aria-valuenow', String(d.avgConfidence));
    await expect(analytics.kpiCard('AI Confidence')).toContainText(`Target: ${TEXT.manufacturer.aiTarget}%`);
    const onTarget = analytics.kpiCard('AI Confidence').getByText('On target', { exact: true });
    if (d.avgConfidence >= TEXT.manufacturer.aiTarget) await expect(onTarget, 'at or above the 95% target').toBeVisible();
    else await expect(onTarget, 'below the 95% target').toHaveCount(0);
    const rate = processingRate(d);
    await expect(analytics.kpiValue('Processing Rate')).toHaveText(`${rate.toFixed(1)}%`);
    expect(Number(await analytics.progressBar('Processing rate').getAttribute('aria-valuenow')), 'Processing rate bar').toBeCloseTo(rate, 0);
  });

  test('TC_POACK_ANALYTICS_006: Verify the Processing Volume chart shows the documents processed per day with its trend', async ({ page }) => {
    const { analytics, load } = await open(page);
    const card = analytics.card('Processing Volume');
    const expected = chronological(load.analytics.processingVolume);
    const points = await analytics.hoverValues(card, 'dots');
    note(`Processing Volume: ${points.map((p) => `${p.label} ${p.value}`).join(', ')}.`);
    expect(points.map((p) => p.label), 'days in order').toEqual(expected.map((p) => p.label));
    expect(points.map((p) => p.value), 'documents per day').toEqual(expected.map((p) => p.value));
    expect(points[points.length - 1].label, 'the last day is today').toBe(new Date().toLocaleDateString('en-US', { weekday: 'short' }));
    await expect(analytics.trendBadge('Processing Volume')).toHaveText(trendText(load.analytics.trends.volume));
    if (load.analytics.trends.volume.startsWith('-')) await expect(analytics.trendBadge('Processing Volume')).toHaveClass(/red/);
  });

  test('TC_POACK_ANALYTICS_007: Verify the Accuracy After Review chart shows the weekly accuracy with its trend', async ({ page }) => {
    const { analytics, load } = await open(page);
    const card = analytics.card('Accuracy After Review');
    const expected = chronological(load.analytics.aiAccuracy).filter((p) => p.value !== null);
    const points = await analytics.hoverValues(card, 'dots');
    note(`Accuracy: API ${JSON.stringify(load.analytics.aiAccuracy)}; chart ${points.map((p) => `${p.label} ${p.value}%`).join(', ')}.`);
    expect(points.map((p) => p.label), 'weeks with reviewed documents').toEqual(expected.map((p) => p.label));
    expect(points.map((p) => p.value), 'accuracy (%)').toEqual(expected.map((p) => p.value));
    for (const w of ['Week 1', 'Week 2', 'Week 3', 'Week 4']) await expect(card.getByText(w, { exact: true }), `${w} on the axis`).toBeVisible();
    await expect(analytics.trendBadge('Accuracy After Review')).toHaveText(trendText(load.analytics.trends.accuracy));
  });

  test('TC_POACK_ANALYTICS_008: Verify the Processing Time Distribution chart shows the documents by processing time', async ({ page }) => {
    const { analytics, load } = await open(page);
    const card = analytics.card('Processing Time Distribution');
    for (const range of TEXT.manufacturer.distribution) await expect(card.getByText(range, { exact: true }), `${range} band`).toBeVisible();
    const bars = await analytics.hoverValues(card, 'bars');
    const expected = load.analytics.processingTime.filter((b) => b.count > 0);
    note(`Distribution: ${bars.map((b) => `${b.label} ${b.value}`).join(', ')}.`);
    expect(bars.map((b) => b.label), 'bands with documents').toEqual(expected.map((b) => b.range));
    expect(bars.map((b) => b.value), 'documents per band').toEqual(expected.map((b) => b.count));
    await expect(card).toBeVisible();
  });

  test('TC_POACK_ANALYTICS_009: Verify the Document Types chart shows each document type of the period', async ({ page }) => {
    const { analytics, load } = await open(page);
    const card = analytics.card('Document Types');
    const types = load.analytics.documentTypes;
    note(`Document types: ${types.map((t) => `${t.name} ${t.value}`).join(', ')}; documents in the period: ${load.dashboard.total}.`);
    await expect(card.locator('.recharts-legend-item-text'), 'legend').toHaveText(types.map((t) => t.name));
    expect(types.reduce((s, t) => s + t.value, 0), 'every document of the period has a type').toBe(load.dashboard.total);
    await expect(card.locator('.recharts-pie, .recharts-pie-sector, .recharts-sector').first(), 'donut').toBeVisible();
  });

  test('TC_POACK_ANALYTICS_010: Verify the Last 30 Days period shows weekly data', async ({ page }) => {
    const { analytics } = await open(page);
    const load = await analytics.loadManufacturer(() => analytics.pickPeriod('Last 30 Days'));
    expect(load.analyticsRequest).toEqual({ days: 30, organizationName: null });
    const from = new Date(load.dashboardUrl.searchParams.get('createdFrom')!);
    expect(Math.abs(from.getTime() - daysAgo(30).getTime()), 'KPIs over the last 30 days').toBeLessThan(86_400_000);
    expect(load.analytics.processingVolume.map((p) => p.label)).toEqual(['Week 1', 'Week 2', 'Week 3', 'Week 4']);
    const points = await analytics.hoverValues(analytics.card('Processing Volume'), 'dots');
    expect(points.map((p) => p.value), 'documents per week').toEqual(load.analytics.processingVolume.map((p) => p.value));
    await expect(analytics.kpiValue('Avg Processing Time')).toHaveText(`${load.dashboard.avgProcessingTime}s`);
    await expect(analytics.kpiValue('Processing Rate')).toHaveText(`${processingRate(load.dashboard).toFixed(1)}%`);
    await expect(analytics.periodSelect, 'period filter').toHaveText('Last 30 Days');
  });

  test('TC_POACK_ANALYTICS_011: Verify the Last 90 Days period shows monthly data in time order', async ({ page }) => {
    const { analytics } = await open(page);
    const load = await analytics.loadManufacturer(() => analytics.pickPeriod('Last 90 Days'));
    expect(load.analyticsRequest).toEqual({ days: 90, organizationName: null });
    const expected = chronological(load.analytics.processingVolume);
    note(`90 days (API order): ${load.analytics.processingVolume.map((p) => `${p.label} ${p.value}`).join(', ')}.`);
    expect(expected.length, 'three 30-day periods').toBe(3);
    const points = await analytics.hoverValues(analytics.card('Processing Volume'), 'dots');
    expect(points.map((p) => p.label), 'oldest period first').toEqual(expected.map((p) => p.label));
    expect(points.map((p) => p.value), 'documents per period').toEqual(expected.map((p) => p.value));
    await expect(analytics.kpiValue('Avg Processing Time')).toHaveText(`${load.dashboard.avgProcessingTime}s`);
    await expect(analytics.periodSelect, 'period filter').toHaveText('Last 90 Days');
  });

  test('TC_POACK_ANALYTICS_012: Verify the Custom Range period shows the data between the From and To dates', async ({ page }) => {
    const { analytics } = await open(page);
    await analytics.pickPeriod('Custom Range');
    await expect(analytics.fromDate).toBeVisible();
    await expect(analytics.toDate).toBeVisible();
    const today = ymd(new Date());
    await expect(analytics.fromDate, 'no future dates').toHaveAttribute('max', today);
    await expect(analytics.toDate, 'no future dates').toHaveAttribute('max', today);
    const from = ymd(daysAgo(25));
    const to = ymd(daysAgo(5));
    const load = await analytics.loadManufacturer(() => analytics.setRange(from, to));
    expect(load.analyticsRequest).toEqual({ startDate: from, endDate: to, organizationName: null });
    expect(load.dashboardUrl.searchParams.get('createdFrom'), 'KPIs from the From date').toMatch(new RegExp(`^${from}T00:00:00`));
    expect(load.dashboardUrl.searchParams.get('createdBefore'), 'KPIs up to the To date (inclusive)').toMatch(new RegExp(`^${addDays(to, 1)}T00:00:00`));
    expect(load.analytics.processingVolume[0]?.label, 'the chart starts at the From date').toBe(shortLabel(from));
    const points = await analytics.hoverValues(analytics.card('Processing Volume'), 'dots');
    expect(points.map((p) => p.value), 'documents per week').toEqual(chronological(load.analytics.processingVolume).map((p) => p.value));
    await expect(analytics.fromDate).toHaveValue(from);
    await expect(analytics.toDate).toHaveValue(to);
  });

  test('TC_POACK_ANALYTICS_013: Verify the Organization filter shows the data of the selected organization only', async ({ page }) => {
    const { analytics } = await open(page);
    const org = 'Riverstonetech';
    const load = await analytics.loadManufacturer(() => analytics.pickOrg(org));
    expect(orgKey(String(load.analyticsRequest.organizationName)), 'charts of the organization').toBe(orgKey(org));
    expect(orgKey(load.dashboardUrl.searchParams.get('organizationName') ?? ''), 'KPIs of the organization').toBe(orgKey(org));
    note(`${org}: ${JSON.stringify(load.dashboard)}.`);
    await expect(analytics.kpiValue('Avg Processing Time')).toHaveText(`${load.dashboard.avgProcessingTime}s`);
    await expect(analytics.kpiValue('AI Confidence')).toHaveText(`${load.dashboard.avgConfidence}%`);
    await expect(analytics.kpiValue('Processing Rate')).toHaveText(`${processingRate(load.dashboard).toFixed(1)}%`);
    await expect(analytics.card('Document Types').locator('.recharts-legend-item-text')).toHaveText(load.analytics.documentTypes.map((t) => t.name));
    await expect(analytics.orgPicker).toHaveText(org);
  });

  test('TC_POACK_ANALYTICS_014: Verify the Performance Analytics view when there are no documents in the period', async ({ page }) => {
    const { analytics } = await open(page);
    await analytics.pickPeriod('Custom Range');
    const load = await analytics.loadManufacturer(() => analytics.setRange(EMPTY_RANGE.from, EMPTY_RANGE.to));
    expect(load.dashboard.total, `no documents between ${EMPTY_RANGE.from} and ${EMPTY_RANGE.to}`).toBe(0);
    await expect(analytics.kpiValue('Avg Processing Time')).toHaveText('0s');
    await expect(analytics.kpiValue('AI Confidence')).toHaveText('0%');
    await expect(analytics.kpiCard('AI Confidence').getByText('On target', { exact: true })).toHaveCount(0);
    await expect(analytics.kpiValue('Processing Rate')).toHaveText('0.0%');
    await expect(analytics.card('Processing Time Distribution').locator('.recharts-bar-rectangle path, .recharts-bar-rectangle rect')).toHaveCount(0);
    await expect(analytics.card('Document Types').getByText(TEXT.manufacturer.noDocuments, { exact: true })).toBeVisible();
  });

  // =========================================================================================
  // Dealer view (PO-ACK Analytics)
  // =========================================================================================

  test('TC_POACK_ANALYTICS_015: Verify the PO-ACK Analytics KPI cards', async ({ page }) => {
    const { analytics, load } = await openDealer(page);
    const r = load.recon;
    const over20 = r.ackAging.buckets.find((b) => b.minDays === 21)?.count ?? 0;
    note(`funnel ${JSON.stringify(r.funnel)}; value at risk ${JSON.stringify(r.valueAtRisk)}; awaiting ${r.ackAging.total}; projects ${r.totalProjects}.`);
    await expect(analytics.kpiValue('Value at Risk')).toHaveText(money(r.valueAtRisk.total));
    await expect(analytics.kpiCard('Value at Risk')).toContainText(`${money(r.valueAtRisk.unreviewed)} unreviewed · ${money(r.valueAtRisk.reviewed)} reviewed`);
    await expect(analytics.kpiValue('Open Discrepancies')).toHaveText(String(r.funnel.discrepancyFound));
    await expect(analytics.kpiCard('Open Discrepancies')).toContainText('POs whose latest ACK differs');
    await expect(analytics.kpiValue('Awaiting ACK')).toHaveText(String(r.ackAging.total));
    if (over20) await expect(analytics.kpiCard('Awaiting ACK')).toContainText(`${over20} waiting over 20 days`);
    await expect(analytics.kpiValue('POs Received')).toHaveText(String(r.funnel.poReceived));
    await expect(analytics.kpiCard('POs Received')).toContainText(`Across ${r.totalProjects} projects`);
  });

  test('TC_POACK_ANALYTICS_016: Verify the Value at Risk section splits the variance into over-charged and under-charged', async ({ page }) => {
    const { analytics, load } = await openDealer(page);
    const v = load.recon.valueAtRisk;
    const card = analytics.card('Value at Risk');
    expect(Math.abs(v.overcharged + v.undercharged - v.total), 'over-charged + under-charged = total').toBeLessThan(1);
    expect(Math.abs(v.reviewed + v.unreviewed - v.total), 'reviewed + unreviewed = total').toBeLessThan(1);
    await expect(card.getByText('ACK vs PO price and quantity variance on POs with open discrepancies', { exact: true })).toBeVisible();
    await expect(card.getByText(money(v.total), { exact: true }).first()).toBeVisible();
    await expect(card.getByText(`Across ${v.poCount} POs`, { exact: true })).toBeVisible();
    await expect(card.getByRole('img')).toHaveAttribute('aria-label', `Over-charged ${money(v.overcharged)}, Under-charged ${money(v.undercharged)}`);
    await expect(card.locator('li').filter({ hasText: 'Over-charged' })).toContainText(money(v.overcharged));
    await expect(card.locator('li').filter({ hasText: 'Under-charged' })).toContainText(money(v.undercharged));
  });

  test('TC_POACK_ANALYTICS_017: Verify the Reconciliation Funnel shows PO Received, ACK Received, Matched and Reviewed with their share of POs received', async ({ page }) => {
    const { analytics, load } = await openDealer(page);
    const f = load.recon.funnel;
    const card = analytics.card('Reconciliation Funnel');
    await expect(card.getByText('How far POs received in this period have progressed', { exact: true })).toBeVisible();
    await expect(card.locator('li > div:first-child > span:first-child'), 'stages in order').toHaveText(TEXT.dealer.funnel.map((s) => s.label));
    for (const [i, s] of TEXT.dealer.funnel.entries()) {
      const count = f[s.key];
      const share = pct(count, f.poReceived);
      const row = card.locator('li').nth(i);
      await expect(row.locator('span.tabular-nums').first(), `${s.label} count`).toHaveText(String(count));
      if (i > 0) await expect(row.locator('span.tabular-nums').nth(1), `${s.label} share of POs received`).toHaveText(`${share}%`);
      await expect(row).toHaveAttribute('title', new RegExp(`^${s.label}: ${count} \\(${i ? share : 100}% of POs received\\)`));
      if (i > 0) expect(count, `${s.label} <= the previous stage`).toBeLessThanOrEqual(f[TEXT.dealer.funnel[i - 1].key]);
    }
  });

  test('TC_POACK_ANALYTICS_018: Verify Discrepancy Types shows the POs per type of difference, largest first', async ({ page }) => {
    const { analytics, load } = await openDealer(page);
    const card = analytics.card('Discrepancy Types');
    const expected = load.recon.discrepancyTypes
      .filter((t) => t.poCount > 0)
      .map((t) => ({ label: DISCREPANCY_LABELS[t.type] ?? t.type, count: t.poCount }))
      .sort((a, b) => b.count - a.count); // stable: ties keep the API order
    note(`Discrepancy types: ${expected.map((t) => `${t.label} ${t.count}`).join(', ')}.`);
    for (const t of load.recon.discrepancyTypes) expect(DISCREPANCY_LABELS[t.type], `label for "${t.type}"`).toBeTruthy();
    const ticks = (await card.locator('.recharts-cartesian-axis-tick-value').allTextContents()).map((t) => t.trim()).filter((t) => !/^\d+$/.test(t));
    expect(ticks, 'types, largest first').toEqual(expected.map((t) => t.label));
    await expect(card.locator('.recharts-label-list text, .recharts-label-list .recharts-label'), 'POs per type').toHaveText(expected.map((t) => String(t.count)));
    for (const t of expected) expect(t.count, `${t.label} <= POs received`).toBeLessThanOrEqual(load.recon.funnel.poReceived);
  });

  test('TC_POACK_ANALYTICS_019: Verify Processing Volume shows the POs and ACKs received per day or per week', async ({ page }) => {
    const { analytics, load } = await openDealer(page, 'Last 90 Days');
    const card = analytics.card('Processing Volume');
    expect(load.recon.volume.granularity, '90 days: weekly').toBe('week');
    await expect(card.getByText('Documents received per week', { exact: true })).toBeVisible();
    await expect(card.locator('.recharts-legend-item-text')).toHaveText(['ACKs', 'POs']);
    const totals = load.recon.volume.series.reduce((s, p) => ({ pos: s.pos + p.pos, acks: s.acks + p.acks }), { pos: 0, acks: 0 });
    note(`90 days: ${load.recon.volume.series.length} weeks, ${totals.pos} POs and ${totals.acks} ACKs received.`);
    // 30 days: daily
    const month = await analytics.loadDealer(() => analytics.pickPeriod('Last 30 Days'));
    expect(month.recon.volume.granularity, '30 days: daily').toBe('day');
    expect(month.recon.volume.series.length, 'one point per day').toBe(30);
    expect(month.recon.volume.series[month.recon.volume.series.length - 1].period, 'up to today').toBe(ymd(new Date()));
    // The section is below the fold: scroll to it so the screenshot shows what was checked
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByText('Documents received per day', { exact: true })).toBeVisible();
    await expect(card.locator('.recharts-legend-item-text')).toHaveText(['ACKs', 'POs']);
    await expect(card.locator('.recharts-surface').first(), 'POs and ACKs per day').toBeVisible();
  });

  test('TC_POACK_ANALYTICS_020: Verify Awaiting ACK – Aging groups the POs without an ACK by days waiting, as of today', async ({ page }) => {
    const { analytics, load } = await openDealer(page);
    const aging = load.recon.ackAging;
    const card = analytics.card('Awaiting ACK – Aging');
    await expect(card.getByText('POs without an ACK yet, by days waiting (as of today)', { exact: true })).toBeVisible();
    expect(aging.buckets.map((b) => b.label), 'buckets').toEqual(TEXT.dealer.aging);
    expect(aging.buckets.reduce((s, b) => s + b.count, 0), 'buckets add up to the POs awaiting an ACK').toBe(aging.total);
    const ticks = (await card.locator('.recharts-cartesian-axis-tick-value').allTextContents()).map((t) => t.trim()).filter((t) => !/^\d+$/.test(t));
    expect(ticks, 'buckets on the axis').toEqual(TEXT.dealer.aging);
    await expect(card.locator('.recharts-label-list text, .recharts-label-list .recharts-label'), 'POs per bucket (non-zero)').toHaveText(
      aging.buckets.filter((b) => b.count > 0).map((b) => String(b.count)),
    );
    await expect(analytics.kpiValue('Awaiting ACK'), 'same total as the Awaiting ACK card').toHaveText(String(aging.total));
    // "as of today": the period filter does not change the aging
    const week = await analytics.loadDealer(() => analytics.pickPeriod('Last 7 Days'));
    expect(week.recon.ackAging, 'aging is independent of the period').toEqual(aging);
    // The section is below the fold: scroll to it so the screenshot shows what was checked
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByText('POs without an ACK yet, by days waiting (as of today)', { exact: true })).toBeVisible();
    await expect(card.locator('.recharts-cartesian-axis-tick-value').filter({ hasText: /days$/ }), 'buckets on the axis').toHaveText(TEXT.dealer.aging);
    await expect(card.locator('.recharts-label-list text, .recharts-label-list .recharts-label')).toHaveText(aging.buckets.filter((b) => b.count > 0).map((b) => String(b.count)));
  });

  test('TC_POACK_ANALYTICS_021: Verify the Organization filter of PO-ACK Analytics lists the organizations with recon projects', async ({ page }) => {
    const { analytics } = await open(page);
    const listed = page.waitForResponse((r: Response) => /\/api\/listReconProjectOrganizations$/.test(r.url()), { timeout: 60_000 });
    await analytics.loadDealer(() => analytics.pickView('Dealer'));
    const reconOrgs = ((await (await listed).json()) as { organizations: { name: string }[] }).organizations.map((o) => o.name);
    const options = await analytics.openOrgPicker();
    const shown = (await options.allInnerTexts()).map((t) => t.trim());
    note(`Organizations with recon projects: ${reconOrgs.join(', ')}; picker: ${shown.join(', ')}.`);
    expect(shown[0]).toBe('All Organizations');
    expect(shown.slice(1).map(orgKey).sort(), 'only organizations with recon projects').toEqual(reconOrgs.map(orgKey).sort());
    await page.keyboard.press('Escape');
    const all = await analytics.loadDealer(() => analytics.pickPeriod('Last 90 Days'));
    const org = reconOrgs.find((o) => /riverstone/i.test(o)) ?? reconOrgs[0];
    const one = await analytics.loadDealer(() => analytics.pickOrg(org));
    expect(orgKey(String(one.reconRequest.organizationName)), 'data of the selected organization').toBe(orgKey(org));
    note(`All organizations: ${all.recon.totalProjects} projects, ${all.recon.funnel.poReceived} POs; ${org}: ${one.recon.totalProjects} projects, ${one.recon.funnel.poReceived} POs.`);
    expect(one.recon.totalProjects, 'projects of one organization <= all').toBeLessThanOrEqual(all.recon.totalProjects);
    await expect(analytics.kpiCard('POs Received')).toContainText(`Across ${one.recon.totalProjects} projects`);
    await expect(analytics.kpiValue('POs Received')).toHaveText(String(one.recon.funnel.poReceived));
  });

  test('TC_POACK_ANALYTICS_022: Verify the Custom Range period of PO-ACK Analytics', async ({ page }) => {
    const { analytics } = await openDealer(page, 'Last 30 Days');
    await analytics.pickPeriod('Custom Range');
    const from = ymd(daysAgo(40));
    const to = ymd(daysAgo(10));
    const load = await analytics.loadDealer(() => analytics.setRange(from, to));
    expect(load.reconRequest, 'request').toMatchObject({ from, to });
    expect(load.recon.range, 'period of the data').toEqual({ from, to });
    expect(load.recon.volume.series[0].period, 'first day').toBe(from);
    expect(load.recon.volume.series[load.recon.volume.series.length - 1].period, 'last day').toBe(to);
    await expect(analytics.kpiValue('POs Received')).toHaveText(String(load.recon.funnel.poReceived));
    await expect(analytics.fromDate).toHaveValue(from);
    await expect(analytics.toDate).toHaveValue(to);
  });

  test('TC_POACK_ANALYTICS_023: Verify the PO-ACK Analytics empty states when there is no data in the period', async ({ page }) => {
    const { analytics } = await openDealer(page, 'Last 30 Days');
    await analytics.pickPeriod('Custom Range');
    const load = await analytics.loadDealer(() => analytics.setRange(EMPTY_RANGE.from, EMPTY_RANGE.to));
    expect(load.recon.funnel.poReceived, `no POs between ${EMPTY_RANGE.from} and ${EMPTY_RANGE.to}`).toBe(0);
    await expect(analytics.kpiValue('Value at Risk')).toHaveText('$0');
    await expect(analytics.kpiValue('Open Discrepancies')).toHaveText('0');
    await expect(analytics.kpiValue('POs Received')).toHaveText('0');
    await expect(analytics.card('Value at Risk').getByText(TEXT.dealer.empty.valueAtRisk, { exact: true })).toBeVisible();
    await expect(analytics.card('Reconciliation Funnel').getByText(TEXT.dealer.empty.funnel, { exact: true })).toBeVisible();
    await expect(analytics.card('Discrepancy Types').getByText(TEXT.dealer.empty.discrepancies, { exact: true })).toBeVisible();
    await expect(analytics.card('Processing Volume').getByText(TEXT.dealer.empty.volume, { exact: true })).toBeVisible();
    // Awaiting ACK is "as of today", not limited to the period
    await expect(analytics.kpiValue('Awaiting ACK')).toHaveText(String(load.recon.ackAging.total));
  });
});

// =============================================================================================
// TC_POACK_ANALYTICS_024 - 033: the Admin user's organization (PLAN_ADMIN_EMAIL), sidebar per document types,
// Dashboard Dealer view, a recon project with web-uploaded PO + ACK files and the Value at Risk that follows.
// The Super Admin changes the organization's document types; they are restored after the run (the project is kept).
// =============================================================================================

test.describe('River Stream - PO-ACK Analytics: Admin user, sidebar and Value at Risk', () => {
  test.describe.configure({ retries: 0 });
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async () => {
    test.setTimeout(900_000);
  });

  test.afterAll(async ({ browser }) => {
    const original = df.ds.originalTypes;
    if (!df.ds.orgId || !original?.length) return;
    const context = await browser.newContext({ baseURL: process.env.BASE_URL || 'https://riverstream-qa.azurewebsites.net', viewport: { width: 1600, height: 900 } });
    try {
      const page = await context.newPage();
      await df.setDocTypes(page, original);
      console.log(`[po-ack-analytics] document types of ${df.ds.orgName} restored: ${original.join(', ')}`);
      // the Admin user back in Manufacturer mode (the mode is kept per user)
      await df.asAdmin(page);
      await page.goto('/dashboard');
      if (await df.hasModeMenu(page)) await df.switchMode(page, 'Manufacturer');
    } catch (err) {
      console.warn(`[po-ack-analytics] restoring the document types of ${df.ds.orgName} failed: ${(err as Error).message}`);
    } finally {
      await context.close();
    }
  });

  test('TC_POACK_ANALYTICS_024: Verify the Dealer view opens on Last 7 Days for the Super Admin and the Admin user', VIDEO, async ({ page }) => {
    await df.findAdminOrg(page);
    // Super Admin
    await df.asSuperAdmin(page);
    let analytics = await df.openDealerDefault(page);
    const saPeriod = (await analytics.periodSelect.innerText()).trim();
    // The Admin user's organization needs PO-ACK Recon (and Purchase Order for the Dashboard Dealer view)
    await df.setDocTypes(page, ['Purchase Order', 'PO-ACK Recon']);
    await df.asAdmin(page);
    analytics = await df.openDealerDefault(page);
    const adminPeriod = (await analytics.periodSelect.innerText()).trim();
    df.note(`Dealer view default period: Super Admin "${saPeriod}", Admin user "${adminPeriod}" (expected Last 7 Days).`);
    if (saPeriod !== 'Last 7 Days' || adminPeriod !== 'Last 7 Days') {
      test.info().annotations.push({ type: 'issue', description: 'Known bug: the Dealer view opens on Last 30 Days; it should open on Last 7 Days.' });
    }
    expect.soft(saPeriod, 'Super Admin: Dealer view default period').toBe('Last 7 Days');
    await expect(analytics.periodSelect, 'Admin user: Dealer view default period').toHaveText('Last 7 Days');
  });

  test('TC_POACK_ANALYTICS_025: Verify the Super Admin sidebar', async ({ page }) => {
    // SIF Conversion is shown when the Super Admin's own organization has it ON
    const sif = await df.superAdminOrgSif(page);
    df.note(`SIF Conversion of the Super Admin's organization ${sif.org}: ${sif.on ? 'ON' : 'OFF'}.`);
    await page.goto('/dashboard');
    await df.expectSidebar(
      page,
      ['Dashboard', 'Documents', ...(sif.on ? ['SIF Conversion'] : []), 'PO-ACK Recon', 'Clients', 'Analytics', 'Audit Logs', 'Settings'],
      ['Users', 'Organizations', 'Plan Management'],
    );
  });

  test('TC_POACK_ANALYTICS_026: Verify the Admin user sidebar when the organization has only PO-ACK Recon', VIDEO, async ({ page }) => {
    await df.findAdminOrg(page);
    await df.setDocTypes(page, ['PO-ACK Recon']);
    await df.asAdmin(page);
    await df.expectSidebar(page, ['PO-ACK Recon', 'Analytics', 'Users', 'Settings'], ['General', 'Billing']);
  });

  test('TC_POACK_ANALYTICS_027: Verify the Admin user sidebar when the organization has PO-ACK Recon and Purchase Order', VIDEO, async ({ page }) => {
    await df.findAdminOrg(page);
    await df.setDocTypes(page, ['Purchase Order', 'PO-ACK Recon']);
    await df.asAdmin(page);
    const main = ['Dashboard', 'Documents', ...(df.ds.sifConversion ? ['SIF Conversion'] : []), 'Clients', 'Analytics', 'Users', 'Settings'];
    df.note(`SIF Conversion of the organization: ${df.ds.sifConversion ? 'ON' : 'OFF'}.`);
    await df.expectSidebar(page, main, ['General', 'Billing']);
  });

  test('TC_POACK_ANALYTICS_028: Verify the Dealer view of the Dashboard shows the PO-ACK Recon cards', VIDEO, async ({ page }) => {
    df.requires(df.ds.orgId, "the Admin user's organization (TC_POACK_ANALYTICS_024)");
    await df.setDocTypes(page, ['Purchase Order', 'PO-ACK Recon']);
    await df.asAdmin(page);
    const recon = await df.openDealerDashboard(page);
    for (const key of RECON_CARDS) await expect(recon.cardCount(key), `${key} card`).toHaveText(/^\d[\d,]*$/, { timeout: 60000 });
    df.note(`Dealer cards: ${JSON.stringify(await recon.cardCounts())}`);
    await expect(df.dashboardViewSelect(page)).toHaveText(/Dealer/);
  });

  test('TC_POACK_ANALYTICS_029: Verify the Admin user can create a project and web-upload a PO and its ACK', VIDEO, async ({ page }, testInfo) => {
    df.requires(df.ds.orgId, "the Admin user's organization (TC_POACK_ANALYTICS_024)");
    await df.setDocTypes(page, ['Purchase Order', 'PO-ACK Recon']);
    // Value at Risk before the uploads (Analytics, Dealer, Last 30 Days): the Super Admin's and the Admin user's
    await df.asSuperAdmin(page);
    const sa = (await df.openAnalyticsDealer(page)).load.recon.valueAtRisk.total;
    df.ds.superAdminVarBefore = sa;
    await df.asAdmin(page);
    df.ds.adminVarBefore = (await df.openAnalyticsDealer(page)).load.recon.valueAtRisk.total;
    df.note(`Value at Risk before the uploads (Last 30 Days): Super Admin ${df.cents(sa)}, Admin user ${df.cents(df.ds.adminVarBefore!)}.`);

    const recon = await df.openDealerDashboard(page);
    const name = `AUTO_AnalyticsVaR_${Date.now().toString().slice(-8)}`;
    const id = await recon.createProject(name, 'Miami, FL', 'Created by the automated PO-ACK Analytics suite');
    df.ds.projectId = id;
    df.ds.projectName = name;
    const files = df.pairCopies('first', testInfo);
    await recon.openProjectById(id);
    await recon.openUploadModal();
    await recon.attachFiles(files.po, [files.ack]);
    expect((await recon.submitUpload()).status(), 'recon upload accepted').toBeLessThan(300);
    const poFile = files.po.split(/[\\/]/).pop()!;
    df.ds.first = { poFile, po: 0, ack: 0, difference: 0 };
    const { row } = await df.waitForProcessed(recon, id, poFile);
    df.note(`Project ${name}: ${poFile} uploaded and processed.`);
    await expect(row.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
  });

  test('TC_POACK_ANALYTICS_030: Verify the review page shows the PO and ACK totals (Total on document)', VIDEO, async ({ page }) => {
    df.requires(df.ds.first?.poFile, 'the first upload (TC_POACK_ANALYTICS_029)');
    await df.asAdmin(page);
    const recon = new PoAckReconPage(page);
    const { row } = await df.waitForProcessed(recon, df.ds.projectId!, df.ds.first!.poFile);
    await recon.openReview(row);
    const t = await df.reviewTotals(page);
    df.ds.first = { ...df.ds.first!, po: t.po, ack: t.ack, difference: t.ack - t.po };
    df.note(`PO ${df.cents(t.po)}, ACK ${df.cents(t.ack)}: difference ${df.cents(t.ack - t.po)}.`);
    expect(Number.isFinite(t.po) && Number.isFinite(t.ack), 'both totals read').toBe(true);
  });

  test('TC_POACK_ANALYTICS_031: Verify Value at Risk goes up by the ACK - PO difference of the upload', VIDEO, async ({ page }) => {
    df.requires(df.ds.first?.difference, 'the review totals (TC_POACK_ANALYTICS_030)');
    await df.asAdmin(page);
    const before = df.ds.adminVarBefore!;
    const diff = Math.abs(df.ds.first!.difference);
    const { analytics, total } = await df.waitForValueAtRisk(page, before + diff, `${df.cents(before)} + ${df.cents(diff)}`);
    df.ds.adminVarAfterFirst = total;
    df.note(`Value at Risk: ${df.cents(before)} + ${df.cents(diff)} = ${df.cents(total)}.`);
    await expect(analytics.kpiValue('Value at Risk')).toHaveText(df.usd(total));
  });

  test('TC_POACK_ANALYTICS_032: Verify Value at Risk goes up again with a second PO and ACK upload', VIDEO, async ({ page }, testInfo) => {
    df.requires(df.ds.adminVarAfterFirst, 'the first Value at Risk check (TC_POACK_ANALYTICS_031)');
    await df.asAdmin(page);
    const recon = new PoAckReconPage(page);
    await recon.openProjectById(df.ds.projectId!);
    const files = df.pairCopies('second', testInfo);
    await recon.openUploadModal();
    await recon.attachFiles(files.po, [files.ack]);
    expect((await recon.submitUpload()).status(), 'recon upload accepted').toBeLessThan(300);
    const poFile = files.po.split(/[\\/]/).pop()!;
    const { row } = await df.waitForProcessed(recon, df.ds.projectId!, poFile);
    await recon.openReview(row);
    const t = await df.reviewTotals(page);
    df.ds.second = { poFile, po: t.po, ack: t.ack, difference: t.ack - t.po };
    df.note(`Second upload: PO ${df.cents(t.po)}, ACK ${df.cents(t.ack)}: difference ${df.cents(t.ack - t.po)}.`);
    await df.shot(page, 'Second upload: review totals');

    const before = df.ds.adminVarAfterFirst!;
    const diff = Math.abs(t.ack - t.po);
    const { analytics, total } = await df.waitForValueAtRisk(page, before + diff, `${df.cents(before)} + ${df.cents(diff)}`);
    df.ds.adminVarAfterSecond = total;
    df.note(`Value at Risk: ${df.cents(before)} + ${df.cents(diff)} = ${df.cents(total)}.`);
    await expect(analytics.kpiValue('Value at Risk')).toHaveText(df.usd(total));
  });

  test("TC_POACK_ANALYTICS_033: Verify the Super Admin's Value at Risk includes the Admin user's new Value at Risk", VIDEO, async ({ page }) => {
    df.requires(df.ds.adminVarAfterSecond, 'the second Value at Risk check (TC_POACK_ANALYTICS_032)');
    const added = df.ds.adminVarAfterSecond! - df.ds.adminVarBefore!;
    const before = df.ds.superAdminVarBefore!;
    await df.asSuperAdmin(page);
    const { analytics, total } = await df.waitForValueAtRisk(page, before + added, `${df.cents(before)} + ${df.cents(added)} (Admin user)`);
    df.note(`Super Admin Value at Risk: ${df.cents(before)} (before) + ${df.cents(added)} (Admin user) = ${df.cents(total)}.`);
    await expect(analytics.kpiValue('Value at Risk')).toHaveText(df.usd(total));
  });
});
