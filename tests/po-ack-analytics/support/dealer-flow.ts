import fs from 'fs';
import os from 'os';
import path from 'path';
import { Locator, Page, TestInfo, expect as plainExpect } from '@playwright/test';
import { test, expect } from '../../../src/fixtures/test.fixture';
import { AnalyticsPage, DealerLoad } from '../../../src/pages/analytics.page';
import { PoAckReconPage, ReconDocument } from '../../../src/pages/po-ack-recon.page';
import { UsersPage } from '../../../src/pages/settings/users.page';
import { OrganizationDetailsPage, OrgDocType } from '../../../src/pages/settings/organization-details.page';
import { Config } from '../../../src/config/environment';
import { signInAsPlanAdmin } from '../../plan-management/support/plan-data';
import { CRI_DIR } from '../../po-ack-recon/support/recon-suite';

/*
 * Helpers of the PO-ACK Analytics cases that use the Admin user (TC_POACK_ANALYTICS_024 - 033): the Admin user's
 * organization (PLAN_ADMIN_EMAIL in .env), its document types (changed by the Super Admin and restored after the run),
 * the sidebar, the Dashboard's Manufacturer / Dealer view, a recon project with web-uploaded PO + ACK files, the review
 * page totals and the Value at Risk of the Analytics Dealer view.
 */

const runId = (process.env.RS_RUN_ID ?? String(Date.now())).slice(-8);

// ---------------------------------------------------------------------------------------------
// Run state (a file: a worker restarted after a failed case starts with fresh modules)
// ---------------------------------------------------------------------------------------------

export interface PairTotals {
  poFile: string;
  /** "Total on document" of the PO and of the ACK (the last value of each side of the review page) */
  po: number;
  ack: number;
  /** ACK - PO */
  difference: number;
}

interface DealerState {
  orgId?: string;
  orgName?: string;
  /** Document types of the organization before the run (restored after it) */
  originalTypes?: OrgDocType[];
  sifConversion?: boolean;
  projectId?: string;
  projectName?: string;
  /** Value at Risk (Analytics, Dealer view, Last 30 Days) before the uploads: the Admin's and the Super Admin's */
  adminVarBefore?: number;
  superAdminVarBefore?: number;
  first?: PairTotals;
  adminVarAfterFirst?: number;
  second?: PairTotals;
  adminVarAfterSecond?: number;
}

const STATE_FILE = path.join(os.tmpdir(), `riverstream-poack-analytics-dealer-${runId}.json`);
const readState = (): Record<string, unknown> => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
};
export const ds = new Proxy({} as DealerState, {
  get: (_t, key: string) => readState()[key],
  set: (_t, key: string, value) => {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), [key]: value }, null, 2));
    return true;
  },
});

export function requires(value: unknown, what: string): void {
  test.skip(value === undefined || value === null || value === false, `Not run: needs ${what}, which did not complete in this run.`);
}

export const note = (description: string) => test.info().annotations.push({ type: 'note', description });

/** Full-page screenshot saved as a file and attached to the report */
export async function shot(page: Page, name: string): Promise<void> {
  const file = test.info().outputPath(`${name.replace(/[^\w.-]+/g, '_').slice(0, 80)}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

const SA_STATE = '.auth/admin.json';

export async function asSuperAdmin(page: Page): Promise<void> {
  const saved = JSON.parse(fs.readFileSync(SA_STATE, 'utf8')) as { cookies: Parameters<ReturnType<Page['context']>['addCookies']>[0] };
  await page.context().clearCookies();
  await page.context().addCookies(saved.cookies);
}

/** Signs in as the Admin user (a fresh login: the sidebar is built at login) */
export async function asAdmin(page: Page): Promise<void> {
  await signInAsPlanAdmin(page);
}

// ---------------------------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------------------------

/** Main menu items of the sidebar, and the items of Settings once it is expanded */
export async function sidebarItems(page: Page): Promise<{ main: string[]; settings: string[] }> {
  const aside = page.locator('aside');
  await plainExpect(aside.getByRole('button', { name: 'Settings', exact: true })).toBeVisible({ timeout: 30000 });
  const texts = async () => (await aside.getByRole('button').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  // the menu items follow the organization's settings, loaded after the page: wait until the list is complete and stable
  let previous = '';
  await plainExpect
    .poll(
      async () => {
        const now = (await texts()).join('|');
        const stable = now === previous && now.split('|').length > 1;
        previous = now;
        return stable;
      },
      { timeout: 30000, intervals: [1500] },
    )
    .toBe(true);
  const main = await texts();
  await aside.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForTimeout(800);
  const expanded = await texts();
  const settings = expanded.filter((t) => !main.includes(t));
  return { main, settings };
}

/** Each expected item is highlighted in the sidebar, and no other item is shown */
export async function expectSidebar(page: Page, main: string[], settings: string[]): Promise<void> {
  const shown = await sidebarItems(page);
  note(`Sidebar: ${shown.main.join(', ')}; Settings: ${shown.settings.join(', ') || '-'}`);
  expect(shown.main, 'sidebar menu').toEqual(main);
  expect(shown.settings, 'Settings menu').toEqual(settings);
  const aside = page.locator('aside');
  for (const item of [...main, ...settings]) await expect(aside.getByRole('button', { name: item, exact: true }), item).toBeVisible();
}

// ---------------------------------------------------------------------------------------------
// The Admin user's organization and its document types (Super Admin)
// ---------------------------------------------------------------------------------------------

/** Settings > Users > the Admin user > Organization ID; the organization's name, document types and SIF Conversion */
export async function findAdminOrg(page: Page): Promise<void> {
  if (ds.orgId) return;
  const email = process.env.PLAN_ADMIN_EMAIL;
  test.skip(!email || !process.env.PLAN_ADMIN_PASSWORD, 'Not run: PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD are not set (.env locally; repository secrets on GitHub Actions).');
  await asSuperAdmin(page);
  const users = new UsersPage(page);
  await users.goto();
  await users.search(email!);
  await users.userCard(email!).first().getByRole('button').filter({ has: page.locator('svg.lucide-eye') }).click();
  await page.waitForURL(/\/users\/[^/]+$/);
  const orgIdField = page.locator('main').getByText('Organization ID', { exact: true }).locator('xpath=following::input[1]');
  await plainExpect(orgIdField).toHaveValue(/^ORG\d+$/, { timeout: 30000 });
  ds.orgId = await orgIdField.inputValue();
  const details = new OrganizationDetailsPage(page);
  await details.goto(ds.orgId!);
  ds.orgName = (await details.nameHeading.innerText()).trim();
  ds.originalTypes = await readDocTypes(details);
  ds.sifConversion = (await sifSwitch(page).getAttribute('aria-checked')) === 'true';
  note(`${ds.orgName} (${ds.orgId}): document types ${ds.originalTypes!.join(', ')}; SIF Conversion ${ds.sifConversion ? 'ON' : 'OFF'}.`);
}

/** SIF Conversion setting of the Super Admin's own organization (it decides "SIF Conversion" in the Super Admin's sidebar) */
export async function superAdminOrgSif(page: Page): Promise<{ org: string; on: boolean }> {
  await asSuperAdmin(page);
  const users = new UsersPage(page);
  await users.goto();
  const email = Config.adminEmail;
  await users.search(email);
  await users.userCard(email).first().getByRole('button').filter({ has: page.locator('svg.lucide-eye') }).click();
  await page.waitForURL(/\/users\/[^/]+$/);
  const orgIdField = page.locator('main').getByText('Organization ID', { exact: true }).locator('xpath=following::input[1]');
  await plainExpect(orgIdField).toHaveValue(/^ORG\d+$/, { timeout: 30000 });
  const orgId = await orgIdField.inputValue();
  const details = new OrganizationDetailsPage(page);
  await details.goto(orgId);
  return { org: `${(await details.nameHeading.innerText()).trim()} (${orgId})`, on: (await sifSwitch(page).getAttribute('aria-checked')) === 'true' };
}

const sifSwitch = (page: Page) => page.locator('main').getByText('SIF Conversion', { exact: true }).locator('xpath=ancestor::*[.//*[@role="switch"]][1]').getByRole('switch');

const ALL_TYPES: OrgDocType[] = ['Purchase Order', 'Quote Request', 'PO-ACK Recon'];

export async function readDocTypes(details: OrganizationDetailsPage): Promise<OrgDocType[]> {
  await plainExpect(details.enabledDocTypesTrigger).toBeVisible({ timeout: 30000 });
  const text = (await details.enabledDocTypesTrigger.innerText()).replace(/\s+/g, ' ');
  return ALL_TYPES.filter((t) => text.includes(t));
}

/** Organization page > Edit > Enabled Document Types: exactly `types` > Save (as the Super Admin) */
export async function setDocTypes(page: Page, types: OrgDocType[]): Promise<void> {
  requires(ds.orgId, "the Admin user's organization");
  await asSuperAdmin(page);
  const details = new OrganizationDetailsPage(page);
  await details.goto(ds.orgId!);
  if (JSON.stringify(await readDocTypes(details)) === JSON.stringify(ALL_TYPES.filter((t) => types.includes(t)))) return;
  await details.startEdit();
  await details.enabledDocTypesTrigger.click();
  // select the wanted types first, so at least one type stays selected
  for (const t of types) {
    const box = details.docTypeCheckbox(t);
    if (!(await box.isChecked())) await box.click();
  }
  for (const t of ALL_TYPES.filter((x) => !types.includes(x))) {
    const box = details.docTypeCheckbox(t);
    if (await box.isChecked()) await box.click();
  }
  await page.keyboard.press('Escape');
  await details.save();
  await details.goto(ds.orgId!);
  await expect(details.enabledDocTypesTrigger).toContainText(types[0]);
  note(`Document types of ${ds.orgName} set to: ${types.join(', ')}.`);
}

// ---------------------------------------------------------------------------------------------
// Manufacturer / Dealer mode: the user menu at the top right ("Divya / Manufacturer", above "Upload New File"),
// "Switch to: Manufacturer / Dealer". Dealer mode shows the PO-ACK pages (projects, PO-ACK Analytics).
// ---------------------------------------------------------------------------------------------

/** The top-right user menu that shows the current mode ("Manufacturer" / "Dealer") */
export const dashboardViewSelect = (page: Page): Locator =>
  page.locator('header').getByRole('button').filter({ has: page.getByText(/^(Manufacturer|Dealer)$/) }).first();

/** Whether the signed-in user has the Manufacturer / Dealer menu (Admin users; waits for the header to load) */
export async function hasModeMenu(page: Page): Promise<boolean> {
  return dashboardViewSelect(page)
    .waitFor({ state: 'visible', timeout: 20000 })
    .then(() => true)
    .catch(() => false);
}

/** Switches the user to `mode` through the top-right menu (nothing to do when already in it) */
export async function switchMode(page: Page, mode: 'Manufacturer' | 'Dealer'): Promise<void> {
  const trigger = dashboardViewSelect(page);
  await plainExpect(trigger).toBeVisible({ timeout: 30000 });
  if (!(await trigger.getByText(mode, { exact: true }).count())) {
    await trigger.click();
    await page.getByRole('menuitemradio', { name: mode, exact: true }).click();
  }
  await expect(trigger.getByText(mode, { exact: true })).toBeVisible({ timeout: 30000 });
}

/** Dashboard in Dealer mode: the PO-ACK Recon cards and projects */
export async function openDealerDashboard(page: Page): Promise<PoAckReconPage> {
  await page.goto('/dashboard');
  await switchMode(page, 'Dealer');
  const recon = new PoAckReconPage(page);
  await plainExpect(recon.newProjectButton).toBeVisible({ timeout: 30000 });
  return recon;
}

// ---------------------------------------------------------------------------------------------
// Uploads and review totals
// ---------------------------------------------------------------------------------------------

export const PAIRS = {
  // PO and ACK totals differ (as extracted in QA): $13,422.29 vs $14,382.79, and $47,585.13 vs $51,320.48
  first: { po: 'SPATAB-57226-116400-DIRO.pdf', ack: '57226-116400-SPATAB-ACKS.pdf', poNumber: '57226-116400' },
  second: { po: 'SPATAB-53758-113546-DIRO.pdf', ack: '53758-113546-SPATAB-ACKS.pdf', poNumber: '53758-113546' },
} as const;

/** Unique copies (RiverStream rejects a file name it has already received) */
export function pairCopies(key: keyof typeof PAIRS, testInfo: TestInfo): { po: string; ack: string } {
  const stamp = `${runId}${Math.floor(Math.random() * 1000)}`;
  const copy = (file: string, label: string) => {
    const target = testInfo.outputPath(`AUTO_${label}_${stamp}_${file}`);
    fs.copyFileSync(path.join(CRI_DIR, file), target);
    return target;
  };
  return { po: copy(PAIRS[key].po, 'PO'), ack: copy(PAIRS[key].ack, 'ACK') };
}

const PROCESSING_TIMEOUT_MS = 10 * 60_000;

/** Reloads the project until the uploaded PO has finished processing; returns its row */
export async function waitForProcessed(recon: PoAckReconPage, projectId: string, poFile: string): Promise<{ row: Locator; doc: ReconDocument }> {
  let row!: Locator;
  let doc!: ReconDocument;
  await plainExpect(async () => {
    // the session can end during the wait (e.g. the same user signs in elsewhere): sign in again
    let list;
    try {
      list = await recon.openProjectById(projectId);
    } catch (err) {
      if (await recon.page.locator('#email').isVisible().catch(() => false)) {
        note('The session ended during the wait; the Admin user signed in again.');
        await asAdmin(recon.page);
      }
      throw err;
    }
    const index = list.documents.findIndex((d) => d.fileName === poFile);
    plainExpect(index, `${poFile} is listed`).toBeGreaterThanOrEqual(0);
    doc = list.documents[index];
    row = recon.rows.nth(index);
    const status = (await recon.statusCell(row).innerText()).trim();
    plainExpect(status && !/^(Processing|Awaiting ACK)$/i.test(status), `${poFile} processed (status "${status}")`).toBeTruthy();
  }).toPass({ timeout: PROCESSING_TIMEOUT_MS, intervals: [10_000, 15_000, 20_000] });
  return { row, doc };
}

const amount = (s: string) => Number(s.replace(/[^\d.-]/g, ''));

/**
 * Review page: the totals at the end of the PO side and of the ACK side ("Calculated total" / "Total on document").
 * Returns the "Total on document" of each side (the last value), highlighted; "Calculated total" when the document
 * shows no total.
 */
export async function reviewTotals(page: Page): Promise<{ po: number; ack: number }> {
  const labels = page.getByText('Total on document', { exact: true });
  await plainExpect(labels).toHaveCount(2, { timeout: 60000 });
  const out: number[] = [];
  for (const i of [0, 1]) {
    const values = labels.nth(i).locator('xpath=ancestor::td[1]/following-sibling::td[1]').locator('span');
    await labels.nth(i).scrollIntoViewIfNeeded();
    const onDocument = values.nth(1);
    const text = (await onDocument.innerText()).trim();
    const calc = (await values.nth(0).innerText()).trim();
    const value = /\d/.test(text) ? amount(text) : amount(calc);
    if (!/\d/.test(text)) note(`${i ? 'ACK' : 'PO'}: no total on the document ("${text}"); the calculated total ${calc} is used.`);
    await expect(/\d/.test(text) ? onDocument : values.nth(0), `${i ? 'ACK' : 'PO'} total`).toBeVisible();
    out.push(value);
  }
  return { po: out[0], ack: out[1] };
}

// ---------------------------------------------------------------------------------------------
// Value at Risk (Analytics, Dealer view)
// ---------------------------------------------------------------------------------------------

/**
 * Analytics in the Dealer view (PO-ACK Analytics): the Super Admin picks Dealer in the page's view filter; an Admin
 * user (no view filter) switches to Dealer mode in the top-right menu and opens Analytics
 */
async function analyticsInDealer(page: Page): Promise<{ analytics: AnalyticsPage; load: DealerLoad }> {
  const analytics = new AnalyticsPage(page);
  await page.goto('/dashboard');
  const adminMode = await hasModeMenu(page);
  if (adminMode) {
    await switchMode(page, 'Dealer');
    const load = await analytics.loadDealer(() => page.goto('/analytics'));
    return { analytics, load };
  }
  await page.goto('/analytics');
  await plainExpect(analytics.viewSelect).toBeVisible({ timeout: 30000 });
  const load = await analytics.loadDealer(() => analytics.pickView('Dealer'));
  await expect(analytics.viewSelect).toHaveText('Dealer');
  return { analytics, load };
}

/** Analytics > Dealer view over the last 30 days; returns the data the page loaded */
export async function openAnalyticsDealer(page: Page): Promise<{ analytics: AnalyticsPage; load: DealerLoad }> {
  let { analytics, load } = await analyticsInDealer(page);
  if ((await analytics.periodSelect.innerText()).trim() !== 'Last 30 Days') load = await analytics.loadDealer(() => analytics.pickPeriod('Last 30 Days'));
  return { analytics, load };
}

/** Analytics > Dealer view as it opens (its default period is not changed) */
export async function openDealerDefault(page: Page): Promise<AnalyticsPage> {
  return (await analyticsInDealer(page)).analytics;
}

/** Reloads the Dealer view (Last 30 Days) until Value at Risk equals `expected` (to the cent); highlights the card */
export async function waitForValueAtRisk(page: Page, expected: number, how: string): Promise<{ analytics: AnalyticsPage; total: number }> {
  let analytics!: AnalyticsPage;
  let total = 0;
  await plainExpect(async () => {
    const r = await openAnalyticsDealer(page);
    analytics = r.analytics;
    total = r.load.recon.valueAtRisk.total;
    plainExpect(Math.abs(total - expected), `Value at Risk ${cents(total)} = ${how} = ${cents(expected)}`).toBeLessThan(0.01);
  }).toPass({ timeout: 180_000, intervals: [10_000, 20_000] });
  await expect(analytics.kpiCard('Value at Risk')).toBeVisible();
  return { analytics, total };
}

/** "$1,234" (the KPI card rounds to whole dollars) */
export const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
export const cents = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
