import fs from 'fs';
import os from 'os';
import path from 'path';
import { Page } from '@playwright/test';
import { test, expect } from '../../../src/fixtures/test.fixture';
import { Config } from '../../../src/config/environment';
import { LoginPage } from '../../../src/pages/login.page';
import { DocumentsPage, LibraryDocument } from '../../../src/pages/documents.page';
import { FloatingDocument, ReviewPage } from '../../../src/pages/review.page';

/*
 * Review page pop-out cases (tests/review/review-popout.spec.ts, PO & Quote Request suite): each test signs in as the Super Admin, opens Documents and clicks
 * Review on an existing processed document, as the user does. Nothing is uploaded.
 *   pdf  - a processed purchase order PDF with 2+ pages (most cases)
 *   sif / xlsx - a processed SIF / spreadsheet document (TC_Popout_17)
 * The documents chosen are remembered for the run, so every test opens the same ones. They are real QA documents:
 * field edits are put back to their original values.
 */

export type DocKind = 'pdf' | 'sif' | 'xlsx';

export interface ChosenDoc {
  id: string;
  fileName: string;
  /** PDF page count */
  pages: number;
}

const runId = process.env.RS_RUN_ID ?? String(process.ppid);
const STATE_FILE = path.join(os.tmpdir(), `riverstream-popout-${runId}.json`);
const readState = (): Partial<Record<DocKind, ChosenDoc>> => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
};
const remember = (kind: DocKind, doc: ChosenDoc) => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), [kind]: doc }, null, 2));

const EXT: Record<DocKind, RegExp> = { pdf: /\.pdf$/i, sif: /\.sif$/i, xlsx: /\.xlsx?$/i };
const isReady = (d: LibraryDocument) => !/processing|fail|error|queued/i.test(d.status);

/** Signs in on the Sign-In page as the Super Admin */
export async function loginAsSuperAdmin(page: Page): Promise<void> {
  await page.context().clearCookies();
  const login = new LoginPage(page);
  await login.navigate();
  await login.loginAndWaitForDashboard(Config.adminEmail, Config.adminPassword);
}

/** Documents > search the file > Review: opens its review page and waits until it has loaded */
export async function openReviewFromDocuments(page: Page, fileName: string): Promise<ReviewPage> {
  const documents = new DocumentsPage(page);
  const review = new ReviewPage(page);
  // Searched like a user and waited for on screen: the list API answer is not read here (the browser sometimes
  // discards it when the search sends the request twice: "No resource with given identifier found")
  await page.goto('/documents');
  await documents.waitForTableLoaded();
  await documents.searchInput.fill(fileName);
  const row = documents.rowByName(fileName).first();
  await expect(row, `${fileName} in the Documents list`).toBeVisible({ timeout: 30_000 });
  await documents.openReview(row);
  await page.waitForURL(/\/review\/\w+/, { timeout: 30_000 });
  await review.waitForReviewLoaded();
  return review;
}

const pageCount = async (review: ReviewPage) => {
  const text = (await review.pageIndicator.innerText().catch(() => '')).trim();
  return Number(text.match(/\/\s*(\d+)$/)?.[1] ?? 1);
};

/**
 * Opens (from Documents > Review) the run's document of this kind; the first time, picks one from the Documents
 * list: a processed file of that type (for PDF: a purchase order with 2+ pages when one is available).
 */
export async function openDocument(page: Page, kind: DocKind = 'pdf'): Promise<{ review: ReviewPage; fd: FloatingDocument; doc: ChosenDoc }> {
  const fd = new FloatingDocument(page);
  const saved = readState()[kind];
  if (saved) return { review: await openReviewFromDocuments(page, saved.fileName), fd, doc: saved };

  const documents = new DocumentsPage(page);
  const first = await documents.navigate();
  let candidates = first.documents.filter((d) => EXT[kind].test(d.fileName) && isReady(d));
  if (!candidates.length) {
    const found = await documents.searchDocument(kind === 'xlsx' ? '.xls' : `.${kind}`);
    candidates = found.documents.filter((d) => EXT[kind].test(d.fileName) && isReady(d));
  }
  if (kind === 'pdf') candidates.sort((a, b) => Number(b.selectedDocType === 'PURCHASE_ORDER') - Number(a.selectedDocType === 'PURCHASE_ORDER'));
  test.skip(!candidates.length, `No processed ${kind.toUpperCase()} document in the Documents list.`);

  let chosen: { review: ReviewPage; doc: ChosenDoc } | undefined;
  for (const c of candidates.slice(0, 6)) {
    const review = await openReviewFromDocuments(page, c.fileName);
    const doc: ChosenDoc = { id: page.url().match(/\/review\/(\w+)/)![1], fileName: c.fileName, pages: kind === 'pdf' ? await pageCount(review) : 1 };
    chosen = { review, doc };
    if (kind !== 'pdf' || doc.pages >= 2) break;
  }
  remember(kind, chosen!.doc);
  test.info().annotations.push({ type: 'note', description: `Document used (${kind.toUpperCase()}): ${chosen!.doc.fileName}${kind === 'pdf' ? `, ${chosen!.doc.pages} pages` : ''}.` });
  return { ...chosen!, fd };
}

// ---------------------------------------------------------------------------------------------
// Extracted data fields (Copy / Edit shown on hover; Edit -> input with ✓ / ✗)
// ---------------------------------------------------------------------------------------------

export const FIELD_LABELS = ['Purchase order', 'Customer name', 'Invoice date', 'Total amount'];

export const fieldCard = (page: Page, label: string) =>
  page.locator('div[class*="group/card"]').filter({ has: page.getByText(label, { exact: true }) }).first();

async function setField(page: Page, label: string, value: string): Promise<string> {
  const card = fieldCard(page, label);
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  await card.locator('button[title="Edit"]').click();
  const input = card.locator('input, textarea').first();
  await expect(input, `${label} input`).toBeVisible();
  expect(await FloatingDocument.isOnTop(input), `${label} input is not covered by the floating window`).toBe(true);
  const original = await input.inputValue();
  await input.fill(value);
  await card.locator('button:has(svg.lucide-check)').click();
  await expect(card.locator('input, textarea'), `${label} saved`).toHaveCount(0);
  return original;
}

/**
 * Edits a field and saves it (✓), checks the new value is shown, and returns a function that puts the original value
 * back (these are real QA documents).
 */
export async function editField(page: Page, label: string, suffix: string): Promise<() => Promise<void>> {
  const card = fieldCard(page, label);
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  await card.locator('button[title="Edit"]').click();
  const current = await card.locator('input, textarea').first().inputValue();
  await card.locator('button:has(svg.lucide-x)').click();
  const value = `${current} ${suffix}`.trim();
  await setField(page, label, value);
  await expect(card, `${label} shows the new value`).toContainText(value);
  return async () => {
    await setField(page, label, current);
  };
}

/**
 * The first `n` field labels that have a value (fields shown as "Not provided" are skipped) and that the floating
 * window does not cover: with the document popped out, the Extracted data panel spreads over the whole page width.
 */
export async function editableFields(page: Page, n = 2): Promise<string[]> {
  const fd = new FloatingDocument(page);
  const win = (await fd.root.count()) ? await fd.root.boundingBox() : null;
  const out: string[] = [];
  for (const label of FIELD_LABELS) {
    const card = fieldCard(page, label);
    if (!(await card.count())) continue;
    if (/Not provided/i.test(await card.innerText())) continue;
    const b = await card.boundingBox();
    if (win && b && b.x < win.x + win.width && b.x + b.width > win.x && b.y < win.y + win.height && b.y + b.height > win.y) continue;
    out.push(label);
    if (out.length === n) break;
  }
  expect(out.length, 'fields with a value to edit').toBe(n);
  return out;
}
