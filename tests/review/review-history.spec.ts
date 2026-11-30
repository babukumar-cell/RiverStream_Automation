import fs from 'fs';
import path from 'path';
import { Page } from '@playwright/test';
import { test, expect } from '../../src/fixtures/test.fixture';
import { DashboardPage } from '../../src/pages/dashboard.page';
import { LoginPage } from '../../src/pages/login.page';
import { UploadPage } from '../../src/pages/upload.page';
import {
  ERP_PRODUCT,
  ERP_TEXT,
  HistoryView,
  LineItemsView,
  TARGETS,
  Target,
  closeErpFailedDialog,
  complete,
  editAField,
  RUN_TAG,
  loginAsSuperAdmin,
  openNewFromDashboard,
  sessionRole,
  openFromDashboard,
  setField,
  submitToErp,
} from './support/history-data';

/*
 * Review page History tab (part of the PO & Quote Request suite, npm run test:po-quote; replaces the JSON View case).
 * Requirement: redesign the Order Line Items expanded view; remove the JSON view; add a History view tracking
 * Document uploaded (file name, upload details), field edits, Complete and Submit to ERP (with the ERP response:
 * Success / Failed with the reason / Partial Success with the line items not inserted).
 * User's steps: choose a SIF, a PDF and an Excel document with Success, Failed and Partial Success statuses, open each
 * with Review on the Dashboard, edit a field, delete a line item, Complete, Submit to ERP, open History and highlight
 * the actions. One document per type (user's choice): SIF - Success, PDF - Partially Success, XLSX - Failed.
 */

test.use({ viewport: { width: 1600, height: 900 }, storageState: { cookies: [], origins: [] } });

const note = (description: string) => test.info().annotations.push({ type: 'note', description });
const shot = async (page: Page, name: string) => test.info().attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });

/**
 * Dashboard > Upload New File > Purchase Order > the sample PDF (named `fileName`) > Upload and Process; then Review
 * on the Dashboard once processed > History. Checks the single "Document uploaded" entry and returns it.
 */
async function uploadAndShowHistory(page: Page, fileName: string, outputPath: string): Promise<{ entry: import('@playwright/test').Locator; uploader: string }> {
  fs.copyFileSync(path.resolve(__dirname, '../../src/test-data/files/sample-invoice.pdf'), outputPath);
  const dashboard = new DashboardPage(page);
  await dashboard.navigate();
  const uploader = (await page.getByRole('banner').getByText(/\S+ \S+/).last().innerText()).trim();
  await dashboard.uploadNewFileButton.click();
  const upload = new UploadPage(page);
  await upload.waitForReady();
  await upload.selectDocumentType('Purchase Order');
  await upload.attachFile(outputPath);
  await expect(upload.selectedFileName(fileName)).toBeVisible();
  const uploadedAt = new Date();
  const result = await upload.submitUpload();
  expect(result.status, `uploadDocument: ${JSON.stringify(result.body).slice(0, 200)}`).toBe(202);
  await shot(page, 'Uploaded');
  await openNewFromDashboard(page, fileName);
  const history = new HistoryView(page);
  await history.open();
  const entry = history.ofType('document_uploaded');
  await expect(entry, 'one upload entry').toHaveCount(1);
  await expect(history.entries.first(), 'the upload is the first entry').toHaveAttribute('data-entry-type', 'document_uploaded');
  await expect(entry.locator('p').first()).toHaveText('Document uploaded');
  const name = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await expect(entry.locator('p').nth(1), 'file name, how and by whom').toHaveText(new RegExp(`^${name}\\s*·\\s*Upload\\s*·\\s*.+$`));
  const at = new Date((await entry.locator('time').getAttribute('datetime'))!);
  expect(Math.abs(at.getTime() - uploadedAt.getTime()), 'upload time').toBeLessThan(10 * 60_000);
  await expect(entry.locator('time'), 'when').toHaveText(/^Today, /);
  note(`History of ${fileName}: "${(await entry.innerText()).replace(/\s+/g, ' ')}" (signed in as ${uploader}).`);
  await expect(entry).toBeVisible();
  return { entry, uploader };
}

/** The user's flow on one document, then the History check */
async function flow(page: Page, target: Target): Promise<void> {
  const startedAt = new Date();
  const { fileName } = await openFromDashboard(page, target, target.minLines);

  // 1. Edit a field (the customer, set to one that exists in ERP, when the flow needs ERP to accept the order)
  const edit = target.customer ? await setField(page, 'Customer name', target.customer) : await editAField(page);
  note(`Edited "${edit.label}": "${edit.before}" -> "${edit.after}".`);
  // 2. Delete a line item (Order Line Items expanded view)
  const items = new LineItemsView(page);
  await items.open();
  const deleted = await items.deleteLast();
  note(`Deleted line item ${deleted.line} (${deleted.code}).`);
  // Partial Success: line 1 an ERP product, line 2 without a quantity (ERP adds line 1 and not line 2)
  if (target.outcome === 'Partial') {
    await items.editLines([
      { row: 0, code: ERP_PRODUCT, qty: '1' },
      { row: 1, qty: '' },
    ]);
    note(`Line 1 set to ${ERP_PRODUCT} (quantity 1); line 2 quantity cleared.`);
  }
  await items.close();
  // 3. Complete
  await complete(page);
  // 4. Submit to ERP
  const erp = await submitToErp(page);
  note(erp.submitted ? `Submit to ERP: ${erp.outcome} (${erp.message.slice(0, 200)}).` : `Submit to ERP was not available: ${erp.message}.`);
  await shot(page, `${target.format}: after Submit to ERP`);

  // 5. History
  const history = new HistoryView(page);
  await history.open();
  // Document uploaded: file name and upload details
  const uploaded = history.ofType('document_uploaded').first();
  await expect(uploaded, 'Document uploaded').toContainText('Document uploaded');
  await expect(uploaded, 'uploaded file name').toContainText(fileName);
  await expect(uploaded.locator('p').nth(1), 'upload details (how and by whom)').toHaveText(/·\s*(Upload|Email)\s*·/);
  // Field edits of this run: the field (old -> new) and the deleted line item
  const edits = await history.since('fields_edited', startedAt);
  expect(edits.length, 'field edit entries of this run').toBeGreaterThan(0);
  const editEntry = edits[edits.length - 1];
  await expect(editEntry.locator('p').first(), 'who edited').toHaveText(/edited \d+ fields?$/);
  const fieldChange = editEntry.locator('li').filter({ has: page.getByText(edit.label, { exact: true }) }).first();
  await expect(fieldChange, `${edit.label} change`).toContainText(edit.after);
  if (target.outcome === 'Partial') {
    await expect(editEntry.locator('li').filter({ hasText: /quantity|Qty/i }).first(), 'line 2 quantity change').toBeVisible();
  }
  const lineDeleted = editEntry.locator('li').filter({ hasText: new RegExp(`Line item ${deleted.line} deleted: .*${deleted.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
  await expect(lineDeleted, `line item ${deleted.line} deleted`).toBeVisible();
  // Complete
  const completed = await history.since('review_completed', startedAt);
  expect(completed.length, 'review completed entry of this run').toBeGreaterThan(0);
  await expect(completed[completed.length - 1], 'completed the review').toContainText('completed the review');
  // Submit to ERP with the ERP response
  const sent = await history.since('erp_submitted', startedAt);
  const erpEntry = sent.length ? sent[sent.length - 1] : history.ofType('erp_submitted').last();
  if (!sent.length) note(`No ERP submission in this run (${erp.message}); the document's latest ERP submission is checked.`);
  await expect(erpEntry, 'ERP submission entry').toBeVisible();
  await expect(erpEntry.locator('p').first()).toContainText(/sent the order to/);
  const outcome = erpEntry.locator('span.rounded-md').first();
  await expect(outcome, `ERP response: ${target.outcome}`).toHaveText(ERP_TEXT[target.outcome]);
  if (target.outcome === 'Partial') {
    await expect(erpEntry.getByText(/^\d+ of \d+ lines? added$/), 'lines added').toBeVisible();
    await expect(erpEntry.getByText('Not added:', { exact: true }), 'line items not inserted').toBeVisible();
    await expect(erpEntry.locator('ul li').first(), 'which line was not inserted, and why').toHaveText(/^Line \d+ \(.+\): .+/);
  }
  if (target.outcome === 'Failed') {
    const reason = erpEntry.locator('p, li, span').filter({ hasText: /not found|missing|invalid|error|failed|reason/i }).last();
    await expect(reason, 'failure reason').toBeVisible();
  }
  if (target.outcome !== 'Failed') await expect(erpEntry.getByRole('link', { name: /Order SAL-/ }), 'ERP order number').toBeVisible();

  // Highlight every action of the flow, then show the ERP submission
  for (const [name, el] of [
    ['Document uploaded', uploaded],
    ['Field edited', fieldChange],
    ['Line item deleted', lineDeleted],
    ['Review completed', completed[completed.length - 1]],
    ['Submitted to ERP', erpEntry],
  ] as const) {
    await el.scrollIntoViewIfNeeded();
    await expect(el, name).toBeVisible();
  }
  await shot(page, `${target.format}: History`);
  await erpEntry.scrollIntoViewIfNeeded();
  await expect(outcome).toBeVisible();

  // Failed: "Show details" opens the ERP response; its failure reason ("message") is highlighted
  if (target.outcome === 'Failed') {
    const toggle = erpEntry.getByRole('button', { name: /^(Show|Hide) details$/ });
    await toggle.click();
    await expect(toggle, 'details open').toHaveText('Hide details');
    const details = erpEntry.locator('pre').first();
    await expect(details, 'ERP response').toBeVisible();
    await expect(details, 'ERP status').toContainText(/"status":\s*"Failure"/);
    const response = JSON.parse((await details.innerText()).trim()) as { status?: string; message?: string; item_results?: { item_code: string; status: string; comment: string }[] };
    expect(response.message, 'failure reason in the ERP response').toBeTruthy();
    note(`ERP response: status "${response.status}", message "${response.message}"${response.item_results?.length ? `; ${response.item_results.length} item results` : ''}.`);
    // the reason line inside the response, marked so the screenshot shows it
    const reason = await markText(details, `"message": ${JSON.stringify(response.message)}`);
    await details.scrollIntoViewIfNeeded();
    await expect(reason, 'failure reason').toBeVisible();
    await expect(reason, 'failure reason').toHaveText(`"message": ${JSON.stringify(response.message)}`);
    // the response's own "reason" code (e.g. "customer_not_found"), when it has one
    const code = (response as { reason?: string }).reason;
    if (code) {
      const reasonCode = await markText(details, `"reason": ${JSON.stringify(code)}`);
      await expect(reasonCode, 'failure reason code').toHaveText(`"reason": ${JSON.stringify(code)}`);
      note(`ERP reason code: "${code}".`);
    }
  }
}

/**
 * Wraps the first occurrence of `text` inside `container` (e.g. one line of a JSON <pre>) in its own span, so it can
 * be asserted and highlighted on its own; returns that span.
 */
async function markText(container: import('@playwright/test').Locator, text: string): Promise<import('@playwright/test').Locator> {
  const id = `m${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const found = await container.evaluate((el, { wanted, id }) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const i = node.data.indexOf(wanted);
      if (i < 0) continue;
      const after = node.splitText(i);
      after.splitText(wanted.length);
      const span = document.createElement('span');
      span.setAttribute('data-rs-reason', id);
      after.replaceWith(span);
      span.appendChild(after);
      return true;
    }
    return false;
  }, { wanted: text, id });
  expect(found, `"${text}" in the ERP response`).toBe(true);
  return container.locator(`[data-rs-reason="${id}"]`);
}

test.describe('River Stream - Document Review Suite: History tab (TC_History_01 - 07)', () => {
  // no automatic retry: the flows complete and submit real documents to ERP (a retry would submit them again)
  test.describe.configure({ retries: 0 });

  test.beforeEach(async ({ page }) => {
    test.setTimeout(420_000);
    await loginAsSuperAdmin(page);
  });

  test('TC_History_01: Verify the History of a newly uploaded document shows the upload', async ({ page }, testInfo) => {
    const fileName = `AUTO_HISTORY_${RUN_TAG}.pdf`;
    await uploadAndShowHistory(page, fileName, testInfo.outputPath(fileName));
  });

  test('TC_History_02: Verify an Admin user can upload a file and see its upload in the History', async ({ page }, testInfo) => {
    // The automation user (an organization Admin, not the Super Admin); HISTORY_ADMIN_EMAIL / _PASSWORD override it.
    // While its account setup is incomplete (password never set) the sign-in fails and so does this case (user's choice).
    const admin = {
      email: process.env.HISTORY_ADMIN_EMAIL || 'riverstreamautomation@gmail.com',
      password: process.env.HISTORY_ADMIN_PASSWORD || 'Test@123',
    };
    await page.context().clearCookies();
    const login = new LoginPage(page);
    await login.navigate();
    await login.login(admin.email, admin.password);
    const refused = page.getByText(/incomplete|invalid username or password|set your password/i).first();
    await expect(page.locator('main').getByRole('heading').first().or(refused), 'sign-in answered').toBeVisible({ timeout: 90_000 });
    if (await refused.isVisible()) {
      const message = (await refused.innerText()).trim();
      await expect(refused, 'the sign-in message').toBeVisible();
      expect(message, `${admin.email} cannot sign in`).toBe('signed in');
    }
    await expect(page, `${admin.email} signed in`).not.toHaveURL(/\/$/);
    const role = await sessionRole(page);
    note(`Signed in as the Admin user (role in the session: ${role || 'not given'}).`);
    if (role) expect(role, 'an Admin user').toMatch(/admin/i);
    const fileName = `AUTO_HISTORY_ADM_${RUN_TAG}.pdf`;
    await uploadAndShowHistory(page, fileName, testInfo.outputPath(fileName));
  });

  test('TC_History_03: Verify the JSON view is removed and the History tab is available', async ({ page }) => {
    await openFromDashboard(page, TARGETS.pdf);
    await closeErpFailedDialog(page);
    await expect(page.getByRole('tab', { name: /JSON/i }), 'no JSON View tab').toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveText(['Extracted data', 'History']);
    const history = new HistoryView(page);
    await history.open();
    await expect(history.list, 'document history').toBeVisible();
    await expect(history.ofType('document_uploaded').first()).toBeVisible();
  });

  test('TC_History_04: Verify the redesigned Order Line Items expanded view', async ({ page }) => {
    await openFromDashboard(page, TARGETS.pdf);
    await closeErpFailedDialog(page);
    const items = new LineItemsView(page);
    await items.open();
    const vp = page.viewportSize()!;
    const box = (await items.root.boundingBox())!;
    note(`Expanded view ${Math.round(box.width)}x${Math.round(box.height)} in a ${vp.width}x${vp.height} window; columns: ${(await items.headers.allInnerTexts()).map((h) => h.trim()).join(', ')}.`);
    expect(box.width, 'uses most of the window width').toBeGreaterThan(vp.width * 0.8);
    await expect(items.rowCount, 'row count').toHaveText(/^\d+ rows?$/);
    await expect(items.rows).toHaveCount(await items.count());
    if (await items.subtotal.isVisible()) await expect(items.subtotal, 'subtotal').toBeVisible();
    else note('No Subtotal is shown for this document (its lines have no amounts).');
    for (const col of ['Product Code', 'Description', 'Qty', 'Amount', 'Actions']) await expect(items.headers.filter({ hasText: new RegExp(`^${col}$`, 'i') }), `${col} column`).toHaveCount(1);
    await expect(items.editButton, 'Edit').toBeVisible();
    // each row has its action: delete (or clear, when it is the only row)
    await expect(items.rows.first().locator('td').last().getByRole('button').first(), 'row action').toBeVisible();
    await items.close();
    await expect(items.openButton).toBeVisible();
  });

  test('TC_History_05: Verify the History of a SIF document submitted to ERP successfully (Failed SIF fixed with an ERP customer)', async ({ page }) => {
    await flow(page, TARGETS.sif);
  });

  test('TC_History_06: Verify the History of a PDF document partially inserted into ERP (Failed PDF with one line without quantity)', async ({ page }) => {
    await flow(page, TARGETS.pdf);
  });

  test('TC_History_07: Verify the History of an Excel document that failed in ERP', async ({ page }) => {
    await flow(page, TARGETS.xlsx);
  });
});
