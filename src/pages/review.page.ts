import { Page, Locator, Response, expect } from '@playwright/test';
import { BasePage } from './base.page';

/** One extracted value as stored by the backend (GET /api/getDocument/<id>) */
export interface ReviewField {
  value: string | number | null;
  user_value?: string | null;
  confidence_score?: number;
  citation?: { text?: string; page?: number } | string | null;
}

export type ReviewFieldKey =
  | 'customer_name'
  | 'purchase_order'
  | 'invoice_date'
  | 'total_amount'
  | 'billing_addressee_name'
  | 'shipping_addressee_name'
  | 'billing_address'
  | 'shipping_address';

export interface ReviewDocument {
  _id: string;
  fileName: string;
  status: string;
  selectedDocType: string;
  extractedData: Record<ReviewFieldKey, ReviewField> & { order_line_items: Array<Record<string, ReviewField>> };
}

/** Card label shown on the review page for each extracted field */
export const FIELD_LABELS: Record<ReviewFieldKey, string> = {
  customer_name: 'Customer Name',
  purchase_order: 'Purchase Order',
  invoice_date: 'Invoice Date',
  total_amount: 'Total Amount',
  billing_addressee_name: 'Billing Addressee Name',
  shipping_addressee_name: 'Shipping Addressee Name',
  billing_address: 'Billing Address',
  shipping_address: 'Shipping Address',
};

/**
 * Document Review page (/review/<id>?from=documents|dashboard), Nov 2026 UI:
 *  - header: "Back to Documents|Dashboard", "Document Review", status badge, "Submit to ERP"
 *  - left card: file name, "Original PDF document", page / zoom / download / search toolbar, PDF viewer
 *    (react-pdf-viewer: one region "Page N" per page, drawn on a canvas)
 *  - right card: "Document Analysis", "Complete", tabs "Extracted data" / "History" (the History tab replaced the
 *    JSON View in Nov 2026: a timeline of the document's activities), one card per field
 *    (confidence badge, value, "Source: Page N", copy / edit / pick-from-PDF buttons), Swap buttons between
 *    billing and shipping, and the "Order Line Items" summary that expands into a table popup.
 * Edits on the page stay in the browser until "Complete" saves them (POST /api/updateDocument).
 */
export class ReviewPage extends BasePage {
  // Header
  readonly backButton: Locator;
  readonly pageHeading: Locator;
  readonly submitToErpButton: Locator;
  readonly erpOrderMessage: Locator;
  readonly erpErrorDialog: Locator;

  // Viewer
  readonly fileTypeLabel: Locator;
  readonly pageIndicator: Locator;
  readonly prevPageButton: Locator;
  readonly nextPageButton: Locator;
  readonly zoomInButton: Locator;
  readonly zoomOutButton: Locator;
  readonly zoomLevel: Locator;
  readonly downloadButton: Locator;
  readonly downloadLink: Locator;
  readonly searchButton: Locator;
  readonly searchInput: Locator;
  readonly searchSubmitButton: Locator;
  readonly searchResultCount: Locator;
  readonly pdfCanvas: Locator;
  readonly pickBanner: Locator;

  // Analysis
  readonly analysisHeading: Locator;
  readonly completeButton: Locator;
  readonly extractedDataTab: Locator;
  /** History tab (replaced the JSON View): the document's activities, oldest first */
  readonly historyTab: Locator;
  readonly historyList: Locator;
  readonly historyEntries: Locator;
  readonly tabPanel: Locator;
  readonly swapNamesButton: Locator;
  readonly swapAddressesButton: Locator;
  readonly lineItemsSummary: Locator;
  readonly expandLineItemsButton: Locator;
  readonly lineItemsSectionTitle: Locator;
  readonly inlineLineItemRows: Locator;

  // Order Line Items popup
  readonly lineItemsModal: Locator;
  readonly lineItemsRowCount: Locator;
  readonly closeLineItemsButton: Locator;
  readonly editAllButton: Locator;
  readonly editingButton: Locator;
  readonly saveAllButton: Locator;
  readonly cancelButton: Locator;
  readonly addRowButton: Locator;
  readonly saveChangesButton: Locator;
  readonly newRowButton: Locator;
  readonly lineItemHeaders: Locator;
  readonly lineItemRows: Locator;

  constructor(page: Page) {
    super(page);

    this.backButton = page.getByRole('button', { name: /^Back to (Documents|Dashboard)$/ });
    this.pageHeading = page.getByRole('heading', { name: 'Document Review', level: 1 });
    this.submitToErpButton = page.getByRole('button', { name: 'Submit to ERP', exact: true });
    // "Sales Order is submitted in ERP frappe with Order Number: SAL-ORD-..." (the number is a separate link)
    this.erpOrderMessage = page.locator('div').filter({ has: page.getByText(/Sales Order is submitted in ERP/) }).filter({ hasText: /SAL-ORD-/ }).last();
    this.erpErrorDialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: 'ERP Insertion Failed' });

    this.fileTypeLabel = page.getByText(/^Original \w+ document$/);
    this.pageIndicator = page.getByText(/^Page \d+ \/ \d+$/);
    this.prevPageButton = this.pageIndicator.locator('xpath=preceding-sibling::button[1]');
    this.nextPageButton = this.pageIndicator.locator('xpath=following-sibling::button[1]');
    this.zoomInButton = page.getByRole('button', { name: 'Zoom in' });
    this.zoomOutButton = page.getByRole('button', { name: 'Zoom out' });
    this.zoomLevel = this.zoomOutButton.locator('xpath=following-sibling::*[1]');
    this.downloadButton = page.getByRole('button', { name: 'Download' });
    this.downloadLink = page.getByRole('link').filter({ has: this.downloadButton });
    this.searchButton = page.getByRole('button', { name: 'Search in PDF' });
    this.searchInput = page.getByRole('textbox', { name: 'Search in PDF…' });
    this.searchSubmitButton = page.getByRole('button', { name: 'Search', exact: true });
    this.searchResultCount = this.searchInput.locator('xpath=../..').getByText(/^\d+ \/ \d+$/);
    this.pdfCanvas = page.locator('.rpv-core__inner-pages canvas, canvas');
    this.pickBanner = page.getByText(/^Select text in the PDF to fill/);

    this.analysisHeading = page.getByRole('heading', { name: 'Document Analysis' });
    this.completeButton = page.getByRole('button', { name: 'Complete', exact: true });
    this.extractedDataTab = page.getByRole('tab', { name: 'Extracted Data' });
    this.historyTab = page.getByRole('tab', { name: 'History', exact: true });
    this.historyList = page.getByRole('list', { name: 'Document history' });
    this.historyEntries = this.historyList.getByTestId('history-entry');
    this.tabPanel = page.getByRole('tabpanel');
    // Two Swap buttons: addressee names, then addresses
    this.swapNamesButton = page.getByRole('button', { name: 'Swap', exact: true }).nth(0);
    this.swapAddressesButton = page.getByRole('button', { name: 'Swap', exact: true }).nth(1);
    this.lineItemsSummary = page.getByText(/^(Table with \d+ rows?|Array with \d+ items?)$/);
    this.expandLineItemsButton = page.getByRole('button', { name: 'Expand table to view or edit values' });
    // Clicking the section title opens the table inside the panel (its values link to the PDF page)
    this.lineItemsSectionTitle = this.tabPanel.getByText('Order Line Items', { exact: true });
    this.inlineLineItemRows = this.tabPanel.locator('table tbody tr');

    // The popup is the innermost element holding both its heading and its table
    this.lineItemsModal = page
      .locator('div')
      .filter({ has: page.getByRole('heading', { name: 'Order Line Items', level: 2 }) })
      .filter({ has: page.locator('table') })
      .last();
    this.lineItemsRowCount = this.lineItemsModal.getByText(/^\d+ rows?$/);
    this.closeLineItemsButton = this.lineItemsModal.locator('button:has(svg.lucide-x)').first();
    this.editAllButton = this.lineItemsModal.getByRole('button', { name: 'Edit All', exact: true });
    this.editingButton = this.lineItemsModal.getByRole('button', { name: 'Editing...', exact: true });
    this.saveAllButton = this.lineItemsModal.getByRole('button', { name: 'Save All', exact: true });
    this.cancelButton = this.lineItemsModal.getByRole('button', { name: 'Cancel', exact: true });
    this.addRowButton = this.lineItemsModal.getByRole('button', { name: '+ Add Row', exact: true });
    this.saveChangesButton = this.lineItemsModal.getByRole('button', { name: 'Save Changes', exact: true });
    this.newRowButton = this.lineItemsModal.getByRole('button', { name: '+ New row', exact: true });
    this.lineItemHeaders = this.lineItemsModal.locator('thead th');
    this.lineItemRows = this.lineItemsModal.locator('tbody tr');
  }

  // =========================================================================
  // Loading
  // =========================================================================

  static isGetDocument = (r: Response, id?: string) =>
    r.request().method() === 'GET' && (id ? r.url().includes(`/api/getDocument/${id}`) : /\/api\/getDocument\/\w+/.test(r.url()));

  /** Opens /review/<id> and returns the document the page loaded (reloading while it is still processing). */
  async open(id: string, from: 'documents' | 'dashboard' = 'documents'): Promise<ReviewDocument> {
    let doc: ReviewDocument | undefined;
    await expect(async () => {
      const loaded = this.page.waitForResponse((r) => ReviewPage.isGetDocument(r, id), { timeout: 45000 });
      await this.navigateTo(`/review/${id}?from=${from}`);
      const r = await loaded;
      expect(r.status(), 'getDocument HTTP status').toBe(200);
      doc = (await r.json()) as ReviewDocument;
      expect(doc.status, `${doc.fileName} has finished processing`).not.toBe('processing');
    }).toPass({ timeout: 300000, intervals: [10000, 15000, 20000] });
    await this.waitForReviewLoaded();
    return doc!;
  }

  /** Waits until the analysis panel and the document preview have rendered (shared by other suites). */
  async waitForReviewLoaded(): Promise<void> {
    // "Extracted Data" is on every review page (PO, quote / SIF, spreadsheets)
    await expect(this.extractedDataTab.or(this.page.getByText(/Loading document/i)).first()).toBeVisible({ timeout: 45000 });
    await expect(this.page.getByText(/^Loading document/i)).toHaveCount(0, { timeout: 45000 });
    await expect(this.extractedDataTab).toBeVisible({ timeout: 45000 });
    // PDF: drawn on a canvas (zoom reads 0% until then); spreadsheets / EDI / SIF render as a table or text
    await this.pdfCanvas
      .first()
      .or(this.page.getByText(/^Showing sheet \d+ of \d+$/))
      .first()
      .waitFor({ state: 'visible', timeout: 45000 })
      .catch(() => {});
    if (await this.pdfCanvas.first().isVisible()) await expect(this.zoomLevel).not.toHaveText('0%', { timeout: 30000 });
  }

  /** Re-reads the document from the API (same auth as the page). */
  async reload(): Promise<ReviewDocument> {
    const loaded = this.page.waitForResponse((r) => ReviewPage.isGetDocument(r), { timeout: 45000 });
    await this.page.reload();
    const doc = (await (await loaded).json()) as ReviewDocument;
    await this.waitForReviewLoaded();
    return doc;
  }

  // =========================================================================
  // Header
  // =========================================================================

  /** Status badge next to "Submit to ERP" (Extracted, Reviewed, Success, ...). */
  statusBadge(status: string | RegExp): Locator {
    return this.page
      .locator('div')
      .filter({ has: this.backButton })
      .filter({ has: this.submitToErpButton })
      .last()
      .getByText(status, { exact: typeof status === 'string' });
  }

  // =========================================================================
  // Viewer
  // =========================================================================

  fileHeading(fileName: string): Locator {
    return this.page.getByRole('heading', { name: fileName, level: 2 });
  }

  /** Text layer of one PDF page (role=region "Page N"). */
  pdfPage(n: number): Locator {
    return this.page.getByRole('region', { name: `Page ${n}`, exact: true });
  }

  /**
   * Waits until the PDF viewer has stopped scrolling. The page counter changes as soon as Next / Previous /
   * a citation is clicked, before the viewer scrolls; a click made during that scroll is overridden by it.
   */
  async waitForPdfScrollSettled(): Promise<void> {
    const scroller = this.page.locator('.rpv-core__inner-pages').first();
    let last = -1;
    await expect
      .poll(
        async () => {
          const top = await scroller.evaluate((e) => e.scrollTop);
          const settled = top === last;
          last = top;
          return settled;
        },
        { message: 'PDF viewer stopped scrolling', intervals: [400], timeout: 15000 },
      )
      .toBe(true);
  }

  /** Goes to the next / previous PDF page and waits for the viewer to get there. */
  async goToPage(direction: 'next' | 'previous'): Promise<void> {
    await (direction === 'next' ? this.nextPageButton : this.prevPageButton).click();
    await this.waitForPdfScrollSettled();
  }

  async zoomPercent(): Promise<number> {
    return parseInt((await this.zoomLevel.innerText()).replace('%', ''), 10);
  }

  /** "Pick value from PDF" for a field, then draws the selection rectangle around `text` on PDF page `pageNo`. */
  async pickFromPdf(label: string, pageNo: number, text: string): Promise<void> {
    await this.fieldPickButton(label).click();
    await expect(this.pickBanner).toHaveText(`Select text in the PDF to fill "${label}"`);
    const span = this.pdfPage(pageNo).locator('span.rpv-core__text-layer-text').filter({ hasText: new RegExp(`^${escapeRe(text)}$`) }).first();
    await span.scrollIntoViewIfNeeded();
    const box = (await span.boundingBox())!;
    await this.page.mouse.move(box.x - 3, box.y - 3);
    await this.page.mouse.down();
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    await this.page.mouse.move(box.x + box.width + 3, box.y + box.height + 3, { steps: 10 });
    await this.page.mouse.up();
    await expect(this.pickBanner).toHaveCount(0);
  }

  // =========================================================================
  // Extracted Data cards
  // =========================================================================

  /** A field card: label, confidence, value, "Source: Page N" and its buttons. */
  fieldCard(label: string): Locator {
    return this.tabPanel.locator('div.rounded-xl').filter({ has: this.page.getByText(label, { exact: true }) }).last();
  }

  /** Displayed value (the paragraph under the label; not shown while the field is being edited). */
  fieldValue(label: string): Locator {
    return this.fieldCard(label).locator('p').nth(1);
  }

  fieldConfidence(label: string): Locator {
    return this.fieldCard(label).getByText(/^\d+%$/);
  }

  fieldSource(label: string): Locator {
    return this.fieldCard(label).getByText(/^Source: Page \d+$/);
  }

  fieldCopyButton(label: string): Locator {
    return this.fieldCard(label).locator('button:has(svg.lucide-copy)');
  }

  fieldEditButton(label: string): Locator {
    return this.fieldCard(label).locator('button:has(svg.lucide-pen)');
  }

  fieldPickButton(label: string): Locator {
    return this.fieldCard(label).getByRole('button', { name: 'Pick value from PDF' });
  }

  fieldInput(label: string): Locator {
    return this.fieldCard(label).getByRole('textbox');
  }

  fieldSaveButton(label: string): Locator {
    return this.fieldCard(label).locator('button:has(svg.lucide-check)');
  }

  /** History entries of one type: document_uploaded, fields_edited, review_completed, erp_submitted */
  historyEntry(type: 'document_uploaded' | 'fields_edited' | 'review_completed' | 'erp_submitted'): Locator {
    return this.historyEntries.and(this.page.locator(`[data-entry-type="${type}"]`));
  }

  /** Displayed value with line breaks / repeated spaces collapsed. */
  async fieldText(label: string): Promise<string> {
    return (await this.fieldValue(label).innerText()).replace(/\s+/g, ' ').trim();
  }

  // =========================================================================
  // Order Line Items popup
  // =========================================================================

  async openLineItems(): Promise<void> {
    await this.expandLineItemsButton.scrollIntoViewIfNeeded();
    await this.expandLineItemsButton.click();
    await expect(this.lineItemsModal).toBeVisible();
    await expect(this.lineItemRows.first()).toBeVisible();
  }

  async closeLineItems(): Promise<void> {
    await this.closeLineItemsButton.click();
    await expect(this.lineItemsModal).toBeHidden();
  }

  /** Header texts of the line-items table. */
  async lineItemColumns(): Promise<string[]> {
    return (await this.lineItemHeaders.allInnerTexts()).map((t) => t.trim());
  }

  /** Cell texts of every row (input values while editing), without the Actions column. */
  async lineItemValues(): Promise<string[][]> {
    return this.lineItemRows.evaluateAll((rows) =>
      rows.map((r) =>
        [...(r as HTMLTableRowElement).cells]
          .slice(0, -1)
          .map((c) => ((c.querySelector('input, textarea') as HTMLInputElement | null)?.value ?? (c as HTMLElement).innerText).trim()),
      ),
    );
  }

  lineItemCell(row: number, column: number): Locator {
    return this.lineItemRows.nth(row).locator('td').nth(column);
  }

  lineItemInput(row: number, column: number): Locator {
    return this.lineItemCell(row, column).locator('input, textarea');
  }

  deleteRowButton(row: number): Locator {
    return this.lineItemRows.nth(row).getByRole('button', { name: 'Delete row' });
  }

  clearRowButton(row: number): Locator {
    return this.lineItemRows.nth(row).getByRole('button', { name: 'Clear row' });
  }

  /** Opens the line-items table inside the Extracted Data panel. */
  async expandLineItemsInline(): Promise<void> {
    await this.lineItemsSectionTitle.scrollIntoViewIfNeeded();
    await this.lineItemsSectionTitle.click();
    await expect(this.inlineLineItemRows.first()).toBeVisible();
  }

  /** Clickable value of an inline line-item cell (clicking it shows its PDF page). */
  inlineLineItemValue(row: number, column: number): Locator {
    return this.inlineLineItemRows.nth(row).locator('td').nth(column).locator('div[title]').first();
  }

  /** Drags line-item row `from` onto row `to` (HTML5 drag and drop). */
  async dragRow(from: number, to: number): Promise<void> {
    await this.lineItemRows.nth(from).dragTo(this.lineItemRows.nth(to));
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// =========================================================================================
// Floating document ("Pop out document")
// =========================================================================================

export type ResizeHandle = 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Review page document popped out into a floating window (Nov 2026 UI):
 *  - "Pop out document" (title "Open the document in a floating window") above the document
 *  - a fixed role=dialog named after the file: header (drag handle, cursor: move) with the file name and the buttons
 *    "Minimise to the corner", "Put back in the page" and "Close"; the document toolbar and viewer below;
 *    8 resize handles (4 edges, 4 corners)
 *  - in the page: "The document is open in a floating window" with "Dock it here"
 *  - minimised: a chip in the bottom-right corner (role=dialog "<file> (minimised)", "click to restore", Restore)
 * Measured in QA (1600x900): default 24,150 720x726; kept 8 px inside the browser window; 360x260 minimum;
 * dock / close and pop out again keeps the last position and size; a page refresh resets it.
 */
export class FloatingDocument {
  static readonly MARGIN = 8;
  static readonly MIN = { width: 360, height: 260 };

  readonly page: Page;
  readonly popOutButton: Locator;
  readonly root: Locator;
  readonly header: Locator;
  readonly title: Locator;
  readonly minimiseButton: Locator;
  readonly putBackButton: Locator;
  readonly closeButton: Locator;
  readonly placeholder: Locator;
  readonly dockHereButton: Locator;
  readonly minimised: Locator;
  readonly restoreButton: Locator;
  readonly fileTypeLabel: Locator;
  readonly pageIndicator: Locator;
  readonly prevPageButton: Locator;
  readonly nextPageButton: Locator;
  readonly zoomInButton: Locator;
  readonly zoomOutButton: Locator;
  readonly zoomLevel: Locator;
  readonly scroller: Locator;
  readonly canvas: Locator;

  constructor(page: Page) {
    this.page = page;
    this.popOutButton = page.getByRole('button', { name: 'Pop out document', exact: true });
    this.root = page.locator('div.fixed[role="dialog"][aria-label]:not([aria-label$="(minimised)"])');
    this.header = this.root.locator('div.cursor-move').first();
    this.title = this.header.locator('span').first();
    this.minimiseButton = this.root.getByRole('button', { name: 'Minimise', exact: true });
    this.putBackButton = this.root.locator('button[title="Put back in the page"]');
    this.closeButton = this.root.locator('button[title="Close"]');
    this.placeholder = page.getByText('The document is open in a floating window', { exact: true });
    this.dockHereButton = page.getByRole('button', { name: 'Dock it here', exact: true });
    this.minimised = page.locator('[role="dialog"][aria-label$="(minimised)"]');
    this.restoreButton = this.minimised.getByRole('button', { name: 'Restore', exact: true });
    this.fileTypeLabel = this.root.getByText(/^Original \w+ document$/);
    this.pageIndicator = this.root.getByText(/^Page \d+ \/ \d+$/);
    this.prevPageButton = this.pageIndicator.locator('xpath=preceding-sibling::button[1]');
    this.nextPageButton = this.pageIndicator.locator('xpath=following-sibling::button[1]');
    this.zoomInButton = this.root.getByRole('button', { name: 'Zoom in' });
    this.zoomOutButton = this.root.getByRole('button', { name: 'Zoom out' });
    this.zoomLevel = this.root.getByText(/^\d+%$/).first();
    this.scroller = this.root.locator('.rpv-core__inner-pages').first();
    this.canvas = this.root.locator('canvas');
  }

  handle(h: ResizeHandle): Locator {
    const sel: Record<ResizeHandle, string> = {
      top: '.cursor-ns-resize.top-0',
      bottom: '.cursor-ns-resize.bottom-0',
      left: '.cursor-ew-resize.left-0',
      right: '.cursor-ew-resize.right-0',
      'top-left': '.cursor-nwse-resize.top-0.left-0',
      'top-right': '.cursor-nesw-resize.top-0.right-0',
      'bottom-left': '.cursor-nesw-resize.bottom-0.left-0',
      'bottom-right': '.cursor-nwse-resize.bottom-0.right-0',
    };
    return this.root.locator(sel[h]);
  }

  /** Text layer of one page of the floating viewer */
  pdfPage(n: number): Locator {
    return this.root.getByRole('region', { name: `Page ${n}`, exact: true });
  }

  /** Pops the document out and waits for the floating window to show the document */
  async popOut(): Promise<Box> {
    await this.popOutButton.click();
    await expect(this.root).toBeVisible();
    await expect(this.canvas.first().or(this.root.getByText(/SIF Viewer|^Showing sheet/).first())).toBeVisible({ timeout: 30_000 });
    return this.box();
  }

  async box(): Promise<Box> {
    const b = await this.root.boundingBox();
    expect(b, 'floating window on screen').toBeTruthy();
    return { x: Math.round(b!.x), y: Math.round(b!.y), width: Math.round(b!.width), height: Math.round(b!.height) };
  }

  /** Drags from a point by (dx, dy) in small steps, like a user */
  private async dragFrom(x: number, y: number, dx: number, dy: number): Promise<void> {
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
    await this.page.mouse.move(x + dx, y + dy, { steps: 6 });
    await this.page.mouse.up();
    await this.page.waitForTimeout(300);
  }

  /** Moves the window by its header (grabbed left of the buttons) */
  async move(dx: number, dy: number): Promise<Box> {
    const h = (await this.header.boundingBox())!;
    await this.dragFrom(h.x + 60, h.y + h.height / 2, dx, dy);
    return this.box();
  }

  /** Moves the window so its top-left corner is at (x, y) */
  async moveTo(x: number, y: number): Promise<Box> {
    const b = await this.box();
    return this.move(x - b.x, y - b.y);
  }

  async resize(h: ResizeHandle, dx: number, dy: number): Promise<Box> {
    const b = (await this.handle(h).boundingBox())!;
    await this.dragFrom(b.x + b.width / 2, b.y + b.height / 2, dx, dy);
    return this.box();
  }

  /** Resizes from the bottom-right corner to the given size */
  async resizeTo(width: number, height: number): Promise<Box> {
    const b = await this.box();
    return this.resize('bottom-right', width - b.width, height - b.height);
  }

  /** The window lies inside the browser window, MARGIN px from each edge */
  async expectInsideViewport(): Promise<void> {
    const b = await this.box();
    const vp = this.page.viewportSize()!;
    const m = FloatingDocument.MARGIN;
    expect(b.x, 'left edge inside the page').toBeGreaterThanOrEqual(m - 1);
    expect(b.y, 'top edge inside the page').toBeGreaterThanOrEqual(m - 1);
    expect(b.x + b.width, 'right edge inside the page').toBeLessThanOrEqual(vp.width - m + 1);
    expect(b.y + b.height, 'bottom edge inside the page').toBeLessThanOrEqual(vp.height - m + 1);
  }

  /** Nothing covers `target`: the topmost element at its centre is it or inside it */
  static async isOnTop(target: Locator): Promise<boolean> {
    const b = await target.boundingBox();
    if (!b) return false;
    return target.evaluate(
      (el, p) => {
        const top = document.elementFromPoint(p.x, p.y);
        // a disabled button lets the pointer through to its container: that still means nothing covers it
        return !!top && (el === top || el.contains(top) || top.contains(el));
      },
      { x: b.x + b.width / 2, y: b.y + b.height / 2 },
    );
  }
}
