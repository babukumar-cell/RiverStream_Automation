import fs from 'fs';
import os from 'os';
import path from 'path';
import { Locator, Page, Response } from '@playwright/test';
import { test, expect } from '../../../src/fixtures/test.fixture';
import { Config } from '../../../src/config/environment';
import { LoginPage } from '../../../src/pages/login.page';
import { DashboardPage } from '../../../src/pages/dashboard.page';
import { ReviewPage } from '../../../src/pages/review.page';

/*
 * Review page History cases (tests/review/review-history.spec.ts, PO & Quote Request suite): the review page's History tab (replaces the JSON view) and the redesigned Order Line Items
 * expanded view. Each flow signs in as the Super Admin and opens an existing document from the Dashboard (Review
 * button), one per file type, chosen by its ERP status:
 *   SIF  - Success
 *   PDF  - Partially Success
 *   XLSX - Failed
 * On each: edit a field, delete a line item, Complete, Submit to ERP, then check the History entries.
 * These are real QA documents (the user's choice): the field edit and the deleted line item stay.
 *
 * History tab (QA, 2026-11-26): <ol aria-label="Document history"> of <li data-testid="history-entry"
 * data-entry-type="document_uploaded | fields_edited | review_completed | erp_submitted">, oldest first, each with a
 * title, a <time datetime>, and details ("<file> · Upload · <user>", "<field> <old> -> <new>", "Line item N deleted:
 * <code>, quantity N", "Partial Success in Frappe · 1 of 2 lines added · Order SAL-QTN-... · Not added: ...").
 */

export type TargetKey = 'sif' | 'pdf' | 'xlsx';
export type ErpOutcome = 'Success' | 'Partial' | 'Failed';

export interface Target {
  key: TargetKey;
  format: 'SIF' | 'PDF' | 'XLSX';
  ext: RegExp;
  /** Status of the document chosen on the Dashboard */
  status: RegExp;
  /** ERP result the flow produces */
  outcome: ErpOutcome;
  /** Customer set before submitting (one that exists in the QA ERP); none: the field is only edited */
  customer?: string;
  /** Line items needed: one is deleted (Partial: one more is made valid and one loses its quantity) */
  minLines: number;
}

/** Product code that exists in the QA ERP (tests/review/support/review-data.ts LINES) */
export const ERP_PRODUCT = 'CD-P22FF-G';

/*
 * Documents already in ERP (Success / Partially Success) cannot be submitted again, so every flow starts from a
 * Failed document (user's choice, 2026-11-26) and fixes it to the outcome wanted:
 *   SIF  - customer set to Corp Design -> Success
 *   PDF  - customer set to the ERP customer, line 1 -> an ERP product, line 2 without quantity -> Partial Success
 *   XLSX - stays Failed (customer not in ERP) -> Failed with the reason
 */
export const TARGETS: Record<TargetKey, Target> = {
  sif: { key: 'sif', format: 'SIF', ext: /\.sif$/i, status: /^Failed$/i, outcome: 'Success', customer: 'Corp Design', minLines: 2 },
  pdf: { key: 'pdf', format: 'PDF', ext: /\.pdf$/i, status: /^Failed$/i, outcome: 'Partial', customer: 'Office Furniture Solutions of Miami, LLC', minLines: 3 },
  xlsx: { key: 'xlsx', format: 'XLSX', ext: /\.xlsx?$/i, status: /^Failed$/i, outcome: 'Failed', minLines: 2 },
};

/** ERP outcome as written in the History entry */
export const ERP_TEXT: Record<ErpOutcome, RegExp> = {
  Success: /^Success in Frappe$/i,
  Partial: /^Partial(ly)? Success in Frappe$/i,
  Failed: /^Failed in Frappe$|^Failed$/i,
};

const runId = process.env.RS_RUN_ID ?? String(process.ppid);
export const RUN_TAG = `HIST${runId.slice(-6)}`;

// ---------------------------------------------------------------------------------------------
// Session and document
// ---------------------------------------------------------------------------------------------

export async function loginAsSuperAdmin(page: Page): Promise<void> {
  await page.context().clearCookies();
  const login = new LoginPage(page);
  await login.navigate();
  await login.loginAndWaitForDashboard(Config.adminEmail, Config.adminPassword);
}

/** Document chosen for each target in this run (the flow changes its status, so it is chosen once) */
const STATE_FILE = path.join(os.tmpdir(), `riverstream-review-history-${runId}.json`);
const chosen = (): Partial<Record<TargetKey, string>> => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
};
const remember = (key: TargetKey, fileName: string) => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...chosen(), [key]: fileName }, null, 2));

async function dashboardFiltered(page: Page, target: Target): Promise<DashboardPage> {
  const dashboard = new DashboardPage(page);
  await dashboard.navigate();
  await dashboard.selectKpi('Total Documents');
  await dashboard.selectDateRange('All time');
  await dashboard.selectFileFormats(target.format);
  await expect(dashboard.tableRows.first().or(dashboard.endOfList)).toBeVisible({ timeout: 30_000 });
  return dashboard;
}

const cellName = (cell: string) => cell.split('\n')[0].trim();

/** Scrolls the Dashboard list (up to `maxPages` more pages) until `done` says enough rows are loaded */
async function scrollList(dashboard: DashboardPage, done: () => Promise<boolean>, maxPages = 30): Promise<void> {
  for (let i = 0; !(await done()) && i < maxPages && !(await dashboard.endOfList.isVisible()); i++) {
    const before = await dashboard.tableRows.count();
    await dashboard.tableRows.last().scrollIntoViewIfNeeded();
    const more = await expect
      .poll(async () => (await dashboard.endOfList.isVisible()) || (await dashboard.tableRows.count()) > before, { timeout: 15_000 })
      .toBe(true)
      .then(() => true, () => false);
    if (!more) break; // a short list: every row is already shown
  }
}

/** Number of line items of the open review page ("Order Line Items  63 rows") */
export async function lineItemCount(page: Page): Promise<number> {
  const chip = page.getByText('Order Line Items', { exact: true }).first().locator('xpath=..').getByText(/^\d+ rows?$/).first();
  return Number(((await chip.innerText().catch(() => '0')).match(/\d+/) ?? ['0'])[0]);
}

/**
 * Dashboard > Total Documents (All time, the target's file format) > a document with the target's status > Review.
 * With `minLines`, documents with fewer line items are skipped (the next one with that status is tried). The document
 * chosen is remembered for the run. Returns the review page and the file name.
 */
export async function openFromDashboard(page: Page, target: Target, minLines = 0): Promise<{ review: ReviewPage; fileName: string }> {
  const review = new ReviewPage(page);
  // only the flows (minLines > 0) keep their document for the run: their changes move it to another status
  const useMemory = minLines > 0;
  const remembered = useMemory ? chosen()[target.key] : undefined;
  let dashboard = await dashboardFiltered(page, target);
  // candidates: the remembered document, or every document of the target's type and status (first 10)
  let candidates: { fileName: string; status: string }[] = [];
  const read = async () => {
    const names = await dashboard.columnValues('Document Name');
    const statuses = await dashboard.columnValues('Status');
    candidates = names
      .map((n, i) => ({ fileName: cellName(n), status: cellName(statuses[i]) }))
      .filter((c) => (remembered ? c.fileName === remembered : target.ext.test(c.fileName) && target.status.test(c.status)))
      // the automation's own documents first, so users' documents are only used when there is none
      .sort((a, b) => Number(/^AUTO_/i.test(b.fileName)) - Number(/^AUTO_/i.test(a.fileName)));
    return candidates.length >= (remembered ? 1 : 10);
  };
  await scrollList(dashboard, read);
  test.skip(!candidates.length, `No ${target.format} document with the status ${target.status} on the Dashboard.`);

  const tried: string[] = [];
  for (const c of candidates) {
    if (tried.length) dashboard = await dashboardFiltered(page, target);
    const row = () => dashboard.tableRows.filter({ has: page.getByText(c.fileName, { exact: true }) }).first();
    await scrollList(dashboard, async () => (await row().count()) > 0);
    await row().scrollIntoViewIfNeeded();
    await row().getByRole('button', { name: 'Review', exact: true }).click();
    await page.waitForURL(/\/review\/\w+/, { timeout: 30_000 });
    // a document that failed in ERP opens with the "ERP Insertion Failed" dialog over the page: close it first
    const failed = page.getByRole('dialog').filter({ hasText: 'ERP Insertion Failed' });
    await expect(failed.or(review.extractedDataTab).first()).toBeVisible({ timeout: 60_000 });
    const reason = await closeErpFailedDialog(page);
    if (reason) test.info().annotations.push({ type: 'note', description: `${c.fileName} opened with "ERP Insertion Failed": ${reason}` });
    await review.waitForReviewLoaded();
    const lines = await lineItemCount(page);
    if (lines < minLines) {
      tried.push(`${c.fileName} (${lines} line item${lines === 1 ? '' : 's'})`);
      continue;
    }
    if (useMemory && !remembered) remember(target.key, c.fileName);
    test.info().annotations.push({
      type: 'note',
      description: `${target.format} document (${c.status} on the Dashboard, ${lines} line items): ${c.fileName}.${tried.length ? ` Skipped (fewer than ${minLines} line items): ${tried.join(', ')}.` : ''}`,
    });
    return { review, fileName: c.fileName };
  }
  throw new Error(`No ${target.format} document with the status ${target.status} has ${minLines} or more line items: ${tried.join(', ')}`);
}

/** Signs in on the Sign-In page with the given account */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.context().clearCookies();
  const login = new LoginPage(page);
  await login.navigate();
  await login.loginAndWaitForDashboard(email, password);
}

/** Role of the signed-in user, from the session (userInfo cookie); '' when the session does not say */
export async function sessionRole(page: Page): Promise<string> {
  const cookie = (await page.context().cookies()).find((c) => c.name === 'userInfo');
  try {
    return String(JSON.parse(decodeURIComponent(cookie?.value ?? '{}')).role ?? '');
  } catch {
    return '';
  }
}

/**
 * Opens a newly uploaded document from the Dashboard (Total Documents, newest first): reloads until it has finished
 * processing and its Review button can be used, then clicks Review.
 */
export async function openNewFromDashboard(page: Page, fileName: string): Promise<ReviewPage> {
  const dashboard = new DashboardPage(page);
  const row = dashboard.tableRows.filter({ has: page.getByText(fileName, { exact: true }) }).first();
  const review = row.getByRole('button', { name: 'Review', exact: true });
  await expect(async () => {
    await dashboard.navigate();
    await dashboard.selectKpi('Total Documents');
    await expect(row, `${fileName} on the Dashboard`).toBeVisible({ timeout: 15_000 });
    await expect(row, `${fileName} processed`).not.toContainText(/Processing/i, { timeout: 5000 });
    await expect(review).toBeEnabled({ timeout: 5000 });
  }).toPass({ timeout: 300_000, intervals: [10_000, 15_000, 20_000] });
  await row.scrollIntoViewIfNeeded();
  await review.click();
  await page.waitForURL(/\/review\/\w+/, { timeout: 30_000 });
  const reviewPage = new ReviewPage(page);
  await reviewPage.waitForReviewLoaded();
  return reviewPage;
}

/** A failed document opens with the "ERP Insertion Failed" dialog: returns its reason and closes it */
export async function closeErpFailedDialog(page: Page): Promise<string | undefined> {
  const dialog = page.getByRole('dialog').filter({ hasText: 'ERP Insertion Failed' });
  if (!(await dialog.isVisible({ timeout: 3000 }).catch(() => false))) return undefined;
  const reason = (await dialog.innerText()).replace(/ERP Insertion Failed|Close/g, '').replace(/\s+/g, ' ').trim();
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(dialog).toBeHidden();
  return reason;
}

// ---------------------------------------------------------------------------------------------
// Extracted data: edit a field
// ---------------------------------------------------------------------------------------------

export const fieldCards = (page: Page) => page.locator('div[class*="group/card"]');

/** Edits the first field that has a value (appends the run tag) and saves it with ✓ */
export async function editAField(page: Page): Promise<{ label: string; before: string; after: string }> {
  const cards = fieldCards(page);
  for (let i = 0; i < (await cards.count()); i++) {
    const card = cards.nth(i);
    const text = await card.innerText();
    if (/Not provided/i.test(text) || !(await card.locator('button[title="Edit"]').count())) continue;
    const label = (await card.locator('p').first().innerText()).trim();
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await card.locator('button[title="Edit"]').click();
    const input = card.locator('input, textarea').first();
    await expect(input, `${label} input`).toBeVisible();
    const before = (await input.inputValue()).trim();
    const after = `${before} ${RUN_TAG}`;
    await input.fill(after);
    await card.locator('button:has(svg.lucide-check)').click();
    await expect(card.locator('input, textarea')).toHaveCount(0);
    await expect(card, `${label} shows the new value`).toContainText(after);
    return { label, before, after };
  }
  throw new Error('No extracted field with a value to edit');
}

/** Sets a field (by its label) to `value` and saves it with ✓ */
export async function setField(page: Page, label: string, value: string): Promise<{ label: string; before: string; after: string }> {
  const card = fieldCards(page).filter({ has: page.getByText(label, { exact: true }) }).first();
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  await card.locator('button[title="Edit"]').click();
  const input = card.locator('input, textarea').first();
  await expect(input, `${label} input`).toBeVisible();
  const before = (await input.inputValue()).trim();
  await input.fill(value);
  await card.locator('button:has(svg.lucide-check)').click();
  await expect(card.locator('input, textarea')).toHaveCount(0);
  await expect(card, `${label} shows the new value`).toContainText(value);
  return { label, before, after: value };
}

// ---------------------------------------------------------------------------------------------
// Order Line Items expanded view
// ---------------------------------------------------------------------------------------------

export class LineItemsView {
  readonly page: Page;
  readonly openButton: Locator;
  readonly root: Locator;
  readonly heading: Locator;
  readonly rowCount: Locator;
  readonly subtotal: Locator;
  readonly editButton: Locator;
  readonly closeButton: Locator;
  readonly headers: Locator;
  readonly rows: Locator;

  constructor(page: Page) {
    this.page = page;
    this.openButton = page.getByRole('button', { name: 'Open fullscreen' });
    // the expanded view: the innermost box holding the "Order Line Items" heading and the table
    this.heading = page.getByRole('heading', { name: 'Order Line Items' }).last();
    this.root = this.heading.locator('xpath=ancestor::div[.//table][1]');
    this.rowCount = this.root.getByText(/^\d+ rows?$/).first();
    this.subtotal = this.root.getByText(/^Subtotal/).first();
    this.editButton = this.root.getByRole('button', { name: 'Edit', exact: true });
    this.closeButton = this.root.locator('button:has(svg.lucide-x)').last();
    this.headers = this.root.locator('thead th');
    this.rows = this.root.locator('tbody tr');
  }

  deleteButton(row: Locator): Locator {
    return row.locator('button[title*="Delete" i], button[aria-label*="Delete" i], button:has(svg.lucide-trash-2), button:has(svg.lucide-trash)').first();
  }

  async open(): Promise<void> {
    await this.openButton.scrollIntoViewIfNeeded();
    await this.openButton.click();
    await expect(this.heading).toBeVisible();
    await expect(this.rows.first()).toBeVisible();
  }

  async close(): Promise<void> {
    await this.closeButton.click();
    await expect(this.heading).toBeHidden();
  }

  async count(): Promise<number> {
    return Number((await this.rowCount.innerText()).match(/\d+/)![0]);
  }

  /**
   * Edit mode (Edit > cells become inputs: Product Code, Description, Qty, Unit Price, Amount > Save all): sets the
   * given cells of the given rows (0-based) and saves.
   */
  async editLines(changes: { row: number; code?: string; qty?: string }[]): Promise<void> {
    await this.editButton.click();
    const saveAll = this.root.getByRole('button', { name: /^Save all$/i });
    await expect(saveAll, 'Edit mode').toBeVisible();
    for (const c of changes) {
      const inputs = this.rows.nth(c.row).locator('input, textarea');
      if (c.code !== undefined) await inputs.nth(0).fill(c.code);
      if (c.qty !== undefined) await inputs.nth(2).fill(c.qty);
    }
    await saveAll.click();
    await expect(saveAll, 'saved').toBeHidden({ timeout: 15_000 });
  }

  /** Deletes the last line item; returns its position (1-based) and product code */
  async deleteLast(): Promise<{ line: number; code: string }> {
    const before = await this.count();
    expect(before, 'line items to delete one of').toBeGreaterThan(1);
    const row = this.rows.nth(before - 1);
    const code = (await row.locator('td').first().innerText()).trim();
    await row.scrollIntoViewIfNeeded();
    await this.deleteButton(row).click();
    const confirm = this.page.getByRole('alertdialog').or(this.page.getByRole('dialog').filter({ hasText: /delete/i }).filter({ hasNotText: 'Order Line Items' }));
    if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.getByRole('button', { name: /^(Delete|Yes|Confirm)/ }).first().click();
    await expect.poll(() => this.count(), { message: 'one row fewer' }).toBe(before - 1);
    return { line: before, code };
  }
}

// ---------------------------------------------------------------------------------------------
// Complete and Submit to ERP
// ---------------------------------------------------------------------------------------------

export async function complete(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Complete', exact: true });
  await expect(button, 'Complete enabled after the changes').toBeEnabled({ timeout: 15_000 });
  const saved = page.waitForResponse((r: Response) => r.request().method() !== 'GET' && /\/api\/(updateDocument|completeReview|complete)\b/i.test(r.url()), { timeout: 60_000 }).catch(() => undefined);
  await button.click();
  const confirm = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /^(Complete|Confirm|Yes)/ }) }).filter({ hasNotText: 'Order Line Items' });
  if (await confirm.isVisible({ timeout: 2000 }).catch(() => false)) await confirm.getByRole('button', { name: /^(Complete|Confirm|Yes)/ }).last().click();
  const r = await saved;
  if (r) expect(r.status(), 'review saved').toBeLessThan(300);
  await expect(button, 'review completed').toHaveAttribute('title', /Review completed/i, { timeout: 30_000 });
}

export interface ErpResult {
  submitted: boolean;
  outcome?: ErpOutcome;
  message: string;
}

/** Submit to ERP when it is enabled; reads the result shown on the page */
export async function submitToErp(page: Page): Promise<ErpResult> {
  const button = new ReviewPage(page).submitToErpButton;
  if (!(await button.isEnabled({ timeout: 10_000 }).catch(() => false))) return { submitted: false, message: 'Submit to ERP is disabled' };
  await button.click();
  const failed = page.getByRole('dialog').filter({ hasText: 'ERP Insertion Failed' });
  const status = page.getByText(/^(Success|Partially Success|Failed)$/).first();
  await expect(failed.or(page.getByText(/submitted in ERP|SAL-(QTN|ORD)-/).first()).first()).toBeVisible({ timeout: 120_000 });
  if (await failed.isVisible().catch(() => false)) {
    const message = (await failed.innerText()).replace(/\s+/g, ' ').trim();
    await failed.getByRole('button', { name: 'Close', exact: true }).first().click();
    return { submitted: true, outcome: 'Failed', message };
  }
  await page.waitForTimeout(1500);
  const shown = (await status.innerText().catch(() => '')).trim();
  return { submitted: true, outcome: /Partial/i.test(shown) ? 'Partial' : 'Success', message: shown };
}

// ---------------------------------------------------------------------------------------------
// History tab
// ---------------------------------------------------------------------------------------------

export class HistoryView {
  readonly page: Page;
  readonly tab: Locator;
  readonly list: Locator;
  readonly entries: Locator;

  constructor(page: Page) {
    this.page = page;
    this.tab = page.getByRole('tab', { name: 'History', exact: true });
    this.list = page.getByRole('list', { name: 'Document history' });
    this.entries = this.list.getByTestId('history-entry');
  }

  async open(): Promise<void> {
    await this.tab.click();
    await expect(this.tab).toHaveAttribute('aria-selected', 'true');
    await expect(this.entries.first()).toBeVisible({ timeout: 30_000 });
  }

  ofType(type: 'document_uploaded' | 'fields_edited' | 'review_completed' | 'erp_submitted'): Locator {
    return this.entries.and(this.page.locator(`[data-entry-type="${type}"]`));
  }

  /** Entries of a type logged at or after `since` (by their <time datetime>) */
  async since(type: Parameters<HistoryView['ofType']>[0], since: Date): Promise<Locator[]> {
    const all = this.ofType(type);
    const out: Locator[] = [];
    for (let i = 0; i < (await all.count()); i++) {
      const at = await all.nth(i).locator('time').getAttribute('datetime');
      if (at && new Date(at).getTime() >= since.getTime() - 120_000) out.push(all.nth(i));
    }
    return out;
  }
}
