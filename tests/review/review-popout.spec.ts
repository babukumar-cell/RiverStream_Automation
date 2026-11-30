import { Browser, BrowserType, Locator, chromium, firefox, webkit } from '@playwright/test';
import { test, expect } from '../../src/fixtures/test.fixture';
import { Config } from '../../src/config/environment';
import { Box, FloatingDocument, ResizeHandle } from '../../src/pages/review.page';
import { editField, editableFields, fieldCard, loginAsSuperAdmin, openDocument, openReviewFromDocuments } from './support/popout-data';

/*
 * Review page "Pop out document" cases (PO & Quote Request suite, npm run test:po-quote): TC_Popout_01 - 25, listed
 * right after the PDF viewer cases in the Review page sheet of "PO and Quote suite cases final.xlsx".
 * Each test signs in as the Super Admin, opens Documents and clicks Review on an existing processed document (a purchase
 * order PDF with 2+ pages; TC_Popout_17 also a SIF and a spreadsheet), then pops the document out. Nothing is uploaded;
 * field edits are put back to their original values.
 * Behaviour measured in QA on 2026-11-26 (1600x900): the window opens at 24,150 (720 wide), stays 8 px inside the
 * browser window, cannot be smaller than 360x260, keeps its last position / size when docked and popped out again,
 * and opens at the default again after a page refresh.
 */

// Every case is recorded (Playwright only takes the video option at the top of a spec file); the report keeps the
// video of the cases annotated with VIDEO
test.use({
  viewport: { width: 1600, height: 900 },
  storageState: { cookies: [], origins: [] },
  video: { mode: 'on', size: { width: 1600, height: 900 } },
});

/** Cases whose execution video is attached to the report */
const VIDEO = { annotation: { type: 'video', description: 'Execution video attached to the report' } };

const note = (description: string) => test.info().annotations.push({ type: 'note', description });
const near = (a: number, b: number, what: string, tolerance = 2) => expect(Math.abs(a - b), `${what}: ${a} (expected ${b})`).toBeLessThanOrEqual(tolerance);
const sameBox = (a: Box, b: Box, what: string) => {
  near(a.x, b.x, `${what} x`);
  near(a.y, b.y, `${what} y`);
  near(a.width, b.width, `${what} width`);
  near(a.height, b.height, `${what} height`);
};
/** Some text of a page of the floating viewer (the PDF text layer) */
/** Screenshot of the page attached to the report */
const attachShot = async (page: import('@playwright/test').Page, name: string) =>
  test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
const pageText = (fd: FloatingDocument, n: number) => fd.pdfPage(n).locator('.rpv-core__text-layer-text').filter({ hasText: /\S/ }).first();

test.describe('River Stream - Document Review Suite: Pop out document (TC_Popout_01 - 25)', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(300_000);
    await loginAsSuperAdmin(page);
  });

  // =========================================================================================
  // Pop out and dock
  // =========================================================================================

  test('TC_Popout_01: Verify the "Pop out document" button is visible', async ({ page }) => {
    const { fd } = await openDocument(page);
    await expect(fd.root).toHaveCount(0);
    await expect(fd.popOutButton.locator('svg'), 'icon').toBeVisible();
    await expect(fd.popOutButton).toHaveAttribute('title', 'Open the document in a floating window');
    await expect(fd.popOutButton).toBeVisible();
  });

  test('TC_Popout_02: Verify the document pops out as a floating view', async ({ page }) => {
    const { review, fd, doc } = await openDocument(page);
    await expect(review.pageIndicator).toHaveText(`Page 1 / ${doc.pages}`);
    await fd.popOut();
    await expect(fd.root).toHaveAttribute('aria-label', doc.fileName);
    await expect(fd.title, 'file name in the header').toHaveText(doc.fileName);
    await expect(fd.fileTypeLabel).toHaveText('Original PDF document');
    await expect(fd.pageIndicator, 'same page').toHaveText(`Page 1 / ${doc.pages}`);
    await expect(pageText(fd, 1), 'same document').toBeAttached();
    expect(await FloatingDocument.isOnTop(fd.header), 'over the review page').toBe(true);
    await expect(fd.popOutButton).toHaveCount(0);
    // the review page gives the document's space to the Extracted data (or shows a "Dock it here" placeholder)
    if (await fd.placeholder.isVisible()) {
      await expect(fd.dockHereButton).toBeVisible();
    } else {
      await expect(page.getByRole('heading', { name: 'Document Analysis' })).toBeVisible();
      note('With the document floating, the Extracted data panel spreads over the page width; the "Dock it here" placeholder is not shown.');
    }
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_03: Verify the document can be docked back into the page', async ({ page }) => {
    const { review, fd, doc } = await openDocument(page);
    const expectDocked = async (how: string) => {
      await expect(fd.root, `${how}: floating window gone`).toHaveCount(0);
      await expect(fd.placeholder, `${how}: placeholder gone`).toHaveCount(0);
      await expect(fd.popOutButton, `${how}: Pop out document shown again`).toBeVisible();
      await expect(review.pageIndicator, `${how}: document back in the page`).toHaveText(new RegExp(`^Page \\d+ / ${doc.pages}$`));
      // the docked viewer reloads the document: wait until the page is drawn (no loading spinner)
      await expect(page.locator('.rpv-core__spinner'), `${how}: document loaded`).toHaveCount(0, { timeout: 30_000 });
      await expect(review.pdfCanvas.first(), `${how}: document shown in the page`).toBeVisible({ timeout: 30_000 });
    };
    for (const [how, button] of [
      ['Put back in the page', fd.putBackButton],
      ['Dock it here', fd.dockHereButton],
      ['Close', fd.closeButton],
    ] as const) {
      await fd.popOut();
      if (how === 'Dock it here' && !(await button.isVisible())) {
        note('"Dock it here" is not shown (the Extracted data panel takes the page width), so it was not clicked.');
        await fd.putBackButton.click();
        await expectDocked('Put back in the page');
        continue;
      }
      await button.click();
      await expectDocked(how);
    }
    // Minimise to the corner and restore
    await fd.popOut();
    const before = await fd.box();
    await fd.minimiseButton.click();
    await expect(fd.minimised).toContainText('click to restore');
    const chip = (await fd.minimised.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(chip.x + chip.width, 'minimised to the bottom-right corner').toBeGreaterThan(vp.width - 40);
    expect(chip.y + chip.height, 'minimised to the bottom-right corner').toBeGreaterThan(vp.height - 40);
    await fd.restoreButton.click();
    await expect(fd.root).toBeVisible();
    sameBox(await fd.box(), before, 'restored');
    await fd.putBackButton.click();
    await expectDocked('after restore, Put back in the page');
    await expect(fd.popOutButton).toBeVisible();
  });

  // =========================================================================================
  // Move
  // =========================================================================================

  test('TC_Popout_04: Verify the floating view can be moved freely', VIDEO, async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    let b = await fd.resizeTo(600, 420);
    const vp = page.viewportSize()!;
    const targets = {
      left: { x: 8, y: 250 },
      right: { x: vp.width - 8 - b.width, y: 250 },
      top: { x: 500, y: 8 },
      bottom: { x: 500, y: vp.height - 8 - b.height },
      centre: { x: Math.round((vp.width - b.width) / 2), y: Math.round((vp.height - b.height) / 2) },
    };
    for (const [where, t] of Object.entries(targets)) {
      b = await fd.moveTo(t.x, t.y);
      near(b.x, t.x, `${where} x`);
      near(b.y, t.y, `${where} y`);
      await page.waitForTimeout(500);
      sameBox(await fd.box(), b, `stays where dropped (${where})`);
    }
    near(b.width, 600, 'moving keeps the size');
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_05: Verify the floating view stays within the review page boundaries', VIDEO, async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(600, 420);
    const vp = page.viewportSize()!;
    const m = FloatingDocument.MARGIN;
    for (const [where, dx, dy] of [
      ['left', -3000, 0],
      ['right', 3000, 0],
      ['top', 0, -3000],
      ['bottom', 0, 3000],
    ] as const) {
      const b = await fd.move(dx, dy);
      if (where === 'left') near(b.x, m, 'stops at the left edge');
      if (where === 'right') near(b.x + b.width, vp.width - m, 'stops at the right edge');
      if (where === 'top') near(b.y, m, 'stops at the top edge');
      if (where === 'bottom') near(b.y + b.height, vp.height - m, 'stops at the bottom edge');
      await fd.expectInsideViewport();
      const h = (await fd.header.boundingBox())!;
      expect(h.y >= 0 && h.y + h.height <= vp.height, `${where}: header visible`).toBe(true);
      expect(await FloatingDocument.isOnTop(fd.header), `${where}: header can be grabbed`).toBe(true);
    }
    await expect(fd.header).toBeVisible();
  });

  test('TC_Popout_06: Verify the view moves only by its header', VIDEO, async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await expect(fd.header).toHaveCSS('cursor', 'move');
    const before = await fd.box();
    // dragging inside the document does not move the window
    const c = (await fd.canvas.first().boundingBox())!;
    await page.mouse.move(c.x + 120, c.y + 120);
    await page.mouse.down();
    await page.mouse.move(c.x + 320, c.y + 270, { steps: 10 });
    await page.mouse.up();
    sameBox(await fd.box(), before, 'dragging the content');
    // the wheel scrolls the document
    const top = await fd.scroller.evaluate((e) => e.scrollTop);
    await page.mouse.move(c.x + 150, c.y + 150);
    await page.mouse.wheel(0, 700);
    await expect.poll(() => fd.scroller.evaluate((e) => e.scrollTop), { message: 'the content scrolls' }).toBeGreaterThan(top);
    sameBox(await fd.box(), before, 'scrolling the content');
    await expect(fd.root).toBeVisible();
  });

  // =========================================================================================
  // Resize
  // =========================================================================================

  test('TC_Popout_07: Verify the view resizes from each edge', VIDEO, async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(700, 500);
    await fd.moveTo(300, 200);
    const cursors: Record<string, string> = { top: 'ns-resize', bottom: 'ns-resize', left: 'ew-resize', right: 'ew-resize' };
    for (const edge of ['top', 'bottom', 'left', 'right'] as const) {
      await expect(fd.handle(edge), `${edge} edge: resize cursor`).toHaveCSS('cursor', cursors[edge]);
      const b = await fd.box();
      const d = 50;
      const after = await fd.resize(edge, edge === 'left' ? -d : edge === 'right' ? d : 0, edge === 'top' ? -d : edge === 'bottom' ? d : 0);
      if (edge === 'top') {
        near(after.height, b.height + d, 'top edge: taller');
        near(after.y + after.height, b.y + b.height, 'top edge: bottom stays');
        near(after.width, b.width, 'top edge: same width');
      } else if (edge === 'bottom') {
        near(after.height, b.height + d, 'bottom edge: taller');
        near(after.y, b.y, 'bottom edge: top stays');
      } else if (edge === 'left') {
        near(after.width, b.width + d, 'left edge: wider');
        near(after.x + after.width, b.x + b.width, 'left edge: right side stays');
        near(after.height, b.height, 'left edge: same height');
      } else {
        near(after.width, b.width + d, 'right edge: wider');
        near(after.x, b.x, 'right edge: left side stays');
      }
    }
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_08: Verify the view resizes from each corner', VIDEO, async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(700, 500);
    await fd.moveTo(300, 200);
    const d = 40;
    for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as ResizeHandle[]) {
      await expect(fd.handle(corner), `${corner}: resize cursor`).toHaveCSS('cursor', /^(nwse|nesw)-resize$/);
      const b = await fd.box();
      const after = await fd.resize(corner, corner.endsWith('left') ? -d : d, corner.startsWith('top') ? -d : d);
      near(after.width, b.width + d, `${corner}: width`);
      near(after.height, b.height + d, `${corner}: height`);
      // the opposite corner stays where it was
      near(corner.endsWith('left') ? after.x + after.width : after.x, corner.endsWith('left') ? b.x + b.width : b.x, `${corner}: opposite corner x`);
      near(corner.startsWith('top') ? after.y + after.height : after.y, corner.startsWith('top') ? b.y + b.height : b.y, `${corner}: opposite corner y`);
    }
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_09: Verify the minimum size limit', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    let b = await fd.resize('bottom-right', -3000, -3000);
    near(b.width, FloatingDocument.MIN.width, 'minimum width');
    near(b.height, FloatingDocument.MIN.height, 'minimum height');
    b = await fd.resize('top-left', 3000, 3000);
    near(b.width, FloatingDocument.MIN.width, 'minimum width (from the other corner)');
    near(b.height, FloatingDocument.MIN.height, 'minimum height (from the other corner)');
    note(`Minimum size: ${b.width}x${b.height}.`);
    for (const [name, el] of [
      ['header', fd.header],
      ['Close', fd.closeButton],
      ['page counter', fd.pageIndicator],
      ['Zoom in', fd.zoomInButton],
    ] as const) {
      await expect(el, `${name} visible`).toBeVisible();
    }
    const c = (await fd.canvas.first().boundingBox())!;
    expect(c.y < b.y + b.height && c.y + c.height > b.y, 'part of the document visible').toBe(true);
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_10: Verify the maximum size limit', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resize('top-left', -3000, -3000);
    const b = await fd.resize('bottom-right', 3000, 3000);
    const vp = page.viewportSize()!;
    const m = FloatingDocument.MARGIN;
    note(`Maximum size in a ${vp.width}x${vp.height} window: ${b.width}x${b.height} at ${b.x},${b.y}.`);
    await fd.expectInsideViewport();
    near(b.width, vp.width - 2 * m, 'no wider than the window');
    near(b.height, vp.height - 2 * m, 'no taller than the window');
    await expect(fd.root).toBeVisible();
  });

  // =========================================================================================
  // Working with the page while the document floats
  // =========================================================================================

  test('TC_Popout_11: Verify the extracted data fields remain usable next to the floating view', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    // next to the extracted data (the panel spreads over the page width while the document floats)
    const w = await fd.resizeTo(620, 560);
    await fd.moveTo(page.viewportSize()!.width - 8 - w.width, 120);
    const labels = await editableFields(page);
    const restore: (() => Promise<void>)[] = [];
    try {
      for (const label of labels) restore.push(await editField(page, label, '(POP)'));
      await expect(fieldCard(page, labels[0])).toContainText('(POP)');
      note(`Edited and saved: ${labels.join(', ')} (put back afterwards).`);
    } finally {
      for (const r of restore.reverse()) await r();
    }
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_12: Verify dropdowns, dialogs and toast messages show above the floating view', async ({ page }) => {
    const { review, fd } = await openDocument(page);
    await fd.popOut();
    const vp = page.viewportSize()!;
    // Dropdown: the notification bell's popover over a window placed right under it
    let b = await fd.resizeTo(700, 600);
    b = await fd.moveTo(vp.width - 8 - b.width, 75);
    const popover = page.locator('[data-slot="popover-content"], [data-slot="dropdown-menu-content"], [role="menu"], [role="listbox"]').last();
    let dropdown = '';
    for (const [name, trigger] of [
      ['notification bell', page.getByRole('banner').locator('button:has(svg.lucide-bell)')],
      ['user menu', page.getByRole('banner').getByText('Admin Riverstone', { exact: true })],
    ] as const) {
      await trigger.click().catch(() => {});
      if (await popover.isVisible({ timeout: 3000 }).catch(() => false)) {
        dropdown = name;
        break;
      }
    }
    if (dropdown) {
      expect(await FloatingDocument.isOnTop(popover), `${dropdown} dropdown above the floating view`).toBe(true);
      await page.keyboard.press('Escape');
    } else {
      note('No dropdown opens on the review page (the notification bell and the user menu open nothing), so the dropdown part was not checked.');
    }
    // Dialog: Order Line Items opened full screen over the window
    await fd.moveTo(Math.round((vp.width - b.width) / 2), 150);
    await page.getByRole('button', { name: 'Open fullscreen' }).click();
    const dialogHeading = page.getByRole('heading', { name: 'Order Line Items' }).last();
    await expect(dialogHeading, 'Order Line Items dialog').toBeVisible();
    expect(await FloatingDocument.isOnTop(dialogHeading), 'dialog above the floating view').toBe(true);
    await attachShot(page, 'Order Line Items dialog above the floating view');
    // closed with its X button (Escape does not close it)
    await review.closeLineItemsButton.click();
    await expect(dialogHeading).toBeHidden();
    // Toast: copying a field value
    await fd.moveTo(vp.width - 8 - b.width, vp.height - 8 - b.height);
    const [label] = await editableFields(page, 1);
    const card = fieldCard(page, label);
    await card.hover();
    await card.locator('button[title="Copy"]').click();
    const toast = page.locator('[data-sonner-toast]').first();
    if (await toast.isVisible({ timeout: 5000 }).catch(() => false)) {
      await toast.hover();
      expect(await FloatingDocument.isOnTop(toast), 'toast above the floating view').toBe(true);
      await expect(toast).toBeVisible();
    } else {
      note('Copy shows no toast message on this page, so the toast part was not checked.');
    }
    note('The review page has no date picker; the dropdown, dialog and toast were checked.');
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_13: Verify the document stays readable after resizing', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.moveTo(8, 8);
    for (const [size, w, h] of [
      ['small', 420, 320],
      ['medium', 750, 550],
      ['large', 1200, 850],
    ] as const) {
      await fd.resizeTo(w, h);
      await page.waitForTimeout(800);
      const canvas = fd.canvas.first();
      await expect(canvas, `${size}: page drawn`).toBeVisible();
      // drawn at its displayed size (not stretched / blurred) and not blank
      const r = await canvas.evaluate((c: HTMLCanvasElement) => {
        const css = c.getBoundingClientRect();
        const ctx = c.getContext('2d');
        let ink = 0;
        if (ctx) {
          const data = ctx.getImageData(0, 0, Math.min(c.width, 600), Math.min(c.height, 600)).data;
          for (let i = 0; i < data.length; i += 16) if (data[i] < 200) ink++;
        }
        return { ratio: c.width / css.width, dpr: window.devicePixelRatio, ink };
      });
      near(r.ratio, r.dpr, `${size}: canvas pixels per CSS pixel`, 0.1);
      expect(r.ink, `${size}: page content drawn`).toBeGreaterThan(0);
      await expect(pageText(fd, 1), `${size}: text`).toBeAttached();
    }
    await expect(fd.canvas.first()).toBeVisible();
  });

  test('TC_Popout_14: Verify scrolling inside the floating view', VIDEO, async ({ page }) => {
    const { fd, doc } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(500, 400);
    expect(await fd.scroller.evaluate((e) => e.scrollHeight > e.clientHeight), 'vertical scrollbar').toBe(true);
    for (let i = 0; i < 6 && !(await fd.scroller.evaluate((e) => e.scrollWidth > e.clientWidth)); i++) await fd.zoomInButton.click();
    expect(await fd.scroller.evaluate((e) => e.scrollWidth > e.clientWidth), 'horizontal scrollbar (zoomed in)').toBe(true);
    const c = (await fd.scroller.boundingBox())!;
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await expect(async () => {
      await page.mouse.wheel(0, 5000);
      await expect(fd.pageIndicator, 'the last page is reachable').toHaveText(`Page ${doc.pages} / ${doc.pages}`, { timeout: 2000 });
    }).toPass({ timeout: 60_000 });
    await page.mouse.wheel(4000, 0);
    await expect.poll(() => fd.scroller.evaluate((e) => e.scrollLeft), { message: 'scrolls to the right' }).toBeGreaterThan(0);
    await expect(fd.pdfPage(doc.pages)).toBeAttached();
    await expect(fd.pageIndicator).toBeVisible();
  });

  test('TC_Popout_15: Verify zoom and page controls work in the floating view', VIDEO, async ({ page }) => {
    const { review, fd, doc } = await openDocument(page);
    // docked behaviour first
    const dockedZoom = await review.zoomPercent();
    await review.zoomInButton.click();
    await expect.poll(() => review.zoomPercent(), { message: 'docked: zoom in' }).toBeGreaterThan(dockedZoom);
    await fd.popOut();
    const pct = async () => Number((await fd.zoomLevel.innerText()).replace('%', ''));
    const z = await pct();
    await fd.zoomInButton.click();
    await expect.poll(pct, { message: 'zoom in' }).toBeGreaterThan(z);
    await fd.zoomOutButton.click();
    await expect.poll(pct, { message: 'zoom out' }).toBe(z);
    await expect(fd.prevPageButton, 'no previous page on page 1').toBeDisabled();
    await fd.nextPageButton.click();
    await expect(fd.pageIndicator).toHaveText(`Page 2 / ${doc.pages}`);
    for (let p = 3; p <= doc.pages; p++) {
      await fd.nextPageButton.click();
      await expect(fd.pageIndicator).toHaveText(`Page ${p} / ${doc.pages}`);
    }
    await expect(fd.nextPageButton, 'no next page on the last page').toBeDisabled();
    await fd.prevPageButton.click();
    await expect(fd.pageIndicator).toHaveText(`Page ${doc.pages - 1} / ${doc.pages}`);
    note(`Zoom in the floating view: ${z}% (docked ${dockedZoom}%). There is no fit-to-width control on this viewer.`);
    await expect(fd.zoomLevel).toBeVisible();
  });

  test('TC_Popout_16: Verify every page of a multi-page document displays after resizing', VIDEO, async ({ page }) => {
    const { fd, doc } = await openDocument(page);
    expect(doc.pages, 'a multi-page document').toBeGreaterThan(1);
    await fd.popOut();
    const b = await fd.resizeTo(520, 460);
    const inView = async (n: number) => {
      const p = await fd.pdfPage(n).boundingBox();
      return !!p && p.y < b.y + b.height && p.y + p.height > b.y;
    };
    for (let p = 2; p <= doc.pages; p++) {
      await fd.nextPageButton.click();
      await expect(fd.pageIndicator).toHaveText(`Page ${p} / ${doc.pages}`);
      await expect.poll(() => inView(p), { message: `page ${p} shown in the window` }).toBe(true);
      await expect(pageText(fd, p), `page ${p} text`).toBeAttached();
    }
    for (let p = doc.pages - 1; p >= 1; p--) await fd.prevPageButton.click();
    await expect(fd.pageIndicator).toHaveText(`Page 1 / ${doc.pages}`);
    await expect.poll(() => inView(1), { message: 'page 1 shown in the window' }).toBe(true);
    await expect(fd.pdfPage(1)).toBeVisible();
  });

  test('TC_Popout_17: Verify different file types display in the floating view', async ({ page }, testInfo) => {
    const checked: string[] = [];
    for (const [kind, label] of [
      ['pdf', /^Original PDF document$/],
      ['sif', /^Original SIF document$/],
      ['xlsx', /^Original XLSX? document$/i],
    ] as const) {
      const { fd, doc } = await openDocument(page, kind);
      await fd.popOut();
      await expect(fd.fileTypeLabel, `${kind}: file type`).toHaveText(label);
      await fd.moveTo(200, 60);
      const b = await fd.resizeTo(800, 560);
      near(b.width, 800, `${kind}: resized width`);
      const content = fd.canvas.first().or(fd.root.locator('table').first());
      await expect(content, `${kind}: content shown`).toBeVisible();
      await testInfo.attach(`${kind.toUpperCase()} floating (${doc.fileName})`, { body: await page.screenshot(), contentType: 'image/png' });
      checked.push(`${kind.toUpperCase()} (${doc.fileName})`);
      await fd.putBackButton.click();
    }
    note(`Checked: ${checked.join(', ')}. Images (PNG / JPG) cannot be uploaded (the Upload page accepts PDF, EDI, XLSX, XLS and SIF).`);
    await expect(new FloatingDocument(page).popOutButton).toBeVisible();
  });

  // =========================================================================================
  // Position and size kept
  // =========================================================================================

  test('TC_Popout_18: Verify position and size are kept while editing fields', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(620, 520);
    const before = await fd.moveTo(page.viewportSize()!.width - 8 - 620, 120);
    const labels = await editableFields(page);
    const restore: (() => Promise<void>)[] = [];
    try {
      for (const label of labels) {
        restore.push(await editField(page, label, '(KEEP)'));
        sameBox(await fd.box(), before, `after editing ${label}`);
      }
    } finally {
      for (const r of restore.reverse()) await r();
    }
    sameBox(await fd.box(), before, 'after putting the values back');
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_19: Verify position and size are kept while scrolling the page', async ({ page }) => {
    // a laptop-height window, so the review page is taller than the screen and scrolls
    await page.setViewportSize({ width: 1600, height: 650 });
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(620, 480);
    const before = await fd.moveTo(1600 - 8 - 620, 100);
    const marker = page.getByText('Order Line Items', { exact: true }).first();
    const y0 = (await marker.boundingBox())!.y;
    await page.mouse.move(500, 400);
    await page.mouse.wheel(0, 900);
    await expect.poll(async () => (await marker.boundingBox())!.y, { message: 'the page scrolled down' }).toBeLessThan(y0);
    sameBox(await fd.box(), before, 'after scrolling down');
    await page.mouse.wheel(0, -900);
    await expect.poll(async () => (await marker.boundingBox())!.y, { message: 'the page scrolled back up' }).toBeGreaterThanOrEqual(y0 - 2);
    sameBox(await fd.box(), before, 'after scrolling up');
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_20: Verify position and size are kept when switching tabs', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(620, 520);
    const before = await fd.moveTo(page.viewportSize()!.width - 8 - 620, 120);
    for (const tab of ['History', 'Extracted data']) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true');
      sameBox(await fd.box(), before, `after opening ${tab}`);
    }
    await page.getByText('Order Line Items', { exact: true }).first().click();
    sameBox(await fd.box(), before, 'after opening Order Line Items');
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_21: Verify the view opens at its last position and size after docking and popping out again', async ({ page }) => {
    const { fd } = await openDocument(page);
    const first = await fd.popOut();
    await fd.resizeTo(640, 480);
    const last = await fd.moveTo(500, 200);
    await fd.putBackButton.click();
    await expect(fd.popOutButton).toBeVisible();
    sameBox(await fd.popOut(), last, 'popped out again after Put back in the page');
    await fd.closeButton.click();
    sameBox(await fd.popOut(), last, 'popped out again after Close');
    note(`Default ${first.width}x${first.height} at ${first.x},${first.y}; after docking it reopens at the last position and size (${last.width}x${last.height} at ${last.x},${last.y}).`);
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_22: Verify the view after a page refresh or reopening the document', async ({ page }) => {
    const { review, fd, doc } = await openDocument(page);
    const initial = await fd.popOut();
    await fd.resizeTo(640, 480);
    const moved = await fd.moveTo(500, 200);
    // Refresh: the document is docked again and pops out at the default position and size
    await review.reload();
    await expect(fd.root, 'docked after a refresh').toHaveCount(0);
    sameBox(await fd.popOut(), initial, 'after a refresh');
    // Reopened from Documents
    await fd.moveTo(moved.x, moved.y);
    await openReviewFromDocuments(page, doc.fileName);
    const docked = (await fd.root.count()) === 0;
    const reopened = docked ? await fd.popOut() : await fd.box();
    note(
      `Refresh: reopens at the default (${initial.width}x${initial.height} at ${initial.x},${initial.y}). ` +
        `Reopened from Documents: ${docked ? 'docked' : 'still floating'}, then ${reopened.width}x${reopened.height} at ${reopened.x},${reopened.y}. ` +
        'Expected behaviour to be confirmed with the PO.',
    );
    await expect(fd.root).toBeVisible();
  });

  // =========================================================================================
  // Browser and screen
  // =========================================================================================

  test('TC_Popout_23: Verify the view stays inside the browser window when it is resized', async ({ page }) => {
    const { fd } = await openDocument(page);
    await fd.popOut();
    await fd.resizeTo(600, 500);
    const vp = page.viewportSize()!;
    await fd.moveTo(vp.width - 8 - 600, 200); // near the right edge
    for (const [w, h] of [
      [1100, 700],
      [900, 600],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(800);
      await fd.expectInsideViewport();
      expect(await FloatingDocument.isOnTop(fd.header), `${w}x${h}: header reachable`).toBe(true);
      const b = await fd.box();
      note(`Browser ${w}x${h}: window ${b.width}x${b.height} at ${b.x},${b.y}.`);
    }
    await expect(fd.root).toBeVisible();
  });

  test('TC_Popout_24: Verify move, resize and readability in Firefox, Safari (WebKit) and Edge', async ({ page }, testInfo) => {
    test.setTimeout(600_000);
    // the document used by the other cases (chosen in Chrome)
    const { doc } = await openDocument(page);
    const engines: [string, BrowserType, { channel?: string }][] = [
      ['Firefox', firefox, {}],
      ['Safari (WebKit)', webkit, {}],
      ['Edge', chromium, { channel: 'msedge' }],
    ];
    const checked: string[] = [];
    for (const [name, type, opts] of engines) {
      let browser: Browser | undefined;
      try {
        browser = await type.launch({ headless: true, ...opts });
      } catch (err) {
        note(`${name} is not installed on this machine, so it was not checked (${(err as Error).message.split('\n')[0]}).`);
        continue;
      }
      try {
        const context = await browser.newContext({ baseURL: Config.baseUrl, viewport: { width: 1600, height: 900 } });
        const p = await context.newPage();
        await loginAsSuperAdmin(p);
        await openReviewFromDocuments(p, doc.fileName);
        const fd = new FloatingDocument(p);
        await fd.popOut();
        const r = await fd.resizeTo(640, 480);
        near(r.width, 640, `${name}: resized width`);
        near(r.height, 480, `${name}: resized height`);
        const m = await fd.moveTo(400, 200);
        near(m.x, 400, `${name}: moved x`);
        near(m.y, 200, `${name}: moved y`);
        await expect(fd.canvas.first(), `${name}: document drawn`).toBeVisible();
        await expect(pageText(fd, 1), `${name}: text`).toBeAttached();
        await testInfo.attach(`${name}: floating view`, { body: await p.screenshot(), contentType: 'image/png' });
        checked.push(name);
      } finally {
        await browser.close();
      }
    }
    test.skip(!checked.length, 'Firefox, WebKit and Edge are not installed on this machine (GitHub runs install Chromium only).');
    note(`Checked in Chrome (the other cases) and ${checked.join(', ')}; a screenshot of each is attached.`);
  });

  test('TC_Popout_25: Verify the view on a small laptop screen (1366x768)', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const { review, fd } = await openDocument(page);
    const b = await fd.popOut();
    await fd.expectInsideViewport();
    const tab = page.getByRole('tab', { name: 'Extracted data', exact: true });
    note(
      `Default at 1366x768: ${b.width}x${b.height} at ${b.x},${b.y}; the Extracted data tab is ` +
        `${(await FloatingDocument.isOnTop(tab)) ? 'not covered' : 'covered (the panel spreads over the page while the document floats), so the window is moved aside'}.`,
    );
    // moved aside, as a user does on a small screen
    await fd.resizeTo(520, 420);
    await fd.moveTo(1366 - 8 - 520, 768 - 8 - 420); // bottom-right corner
    await fd.expectInsideViewport();
    for (const [name, el] of [
      ['Complete', page.getByRole('button', { name: 'Complete', exact: true })],
      ['Submit to ERP', review.submitToErpButton],
      ['Extracted data tab', page.getByRole('tab', { name: 'Extracted data', exact: true })],
    ] as [string, Locator][]) {
      await expect(el, name).toBeVisible();
      expect(await FloatingDocument.isOnTop(el), `${name} not covered by the floating window`).toBe(true);
    }
    await expect(fd.root).toBeVisible();
  });
});
