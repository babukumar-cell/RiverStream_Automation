import { DashboardData } from '../../../src/pages/analytics.page';

/*
 * PO-ACK Analytics suite: the Analytics page as the Super Admin (Test Cases/Module_Wise_Test_Cases/12_PO_ACK_Analytics.xlsx).
 * Every value the page shows is compared with the API response the page itself loaded (QA data changes every day).
 * Labels and formats below were read from the QA page on 2026-11-26.
 */

export const TEXT = {
  manufacturer: {
    heading: 'Performance Analytics',
    subtitle: 'Deep dive into processing metrics and system efficiency.',
    kpis: ['Avg Processing Time', 'AI Confidence', 'Processing Rate'],
    charts: ['Processing Volume', 'Accuracy After Review', 'Processing Time Distribution', 'Document Types'],
    distribution: ['< 1 min', '1-5 min', '> 5 min'],
    noDocuments: 'No documents in this period',
    aiTarget: 95,
  },
  dealer: {
    heading: 'PO-ACK Analytics',
    subtitle: 'Reconciliation progress, discrepancies and ACK turnaround.',
    kpis: ['Value at Risk', 'Open Discrepancies', 'Awaiting ACK', 'POs Received'],
    sections: ['Value at Risk', 'Reconciliation Funnel', 'Discrepancy Types', 'Processing Volume', 'Awaiting ACK – Aging'],
    funnel: [
      { label: 'PO Received', key: 'poReceived' },
      { label: 'ACK Received', key: 'ackReceived' },
      { label: 'Matched', key: 'matched' },
      { label: 'Reviewed', key: 'reviewed' },
    ] as const,
    aging: ['0-1 days', '2-5 days', '6-20 days', '21+ days'],
    empty: {
      valueAtRisk: 'No value at risk in this period.',
      funnel: 'No POs received in this period.',
      discrepancies: 'No open discrepancies in this period.',
      volume: 'No documents received in this period.',
    },
  },
  periods: ['Custom Range', 'Last 7 Days', 'Last 30 Days', 'Last 90 Days'],
  views: ['Manufacturer', 'Dealer'],
};

/** getReconAnalytics discrepancy type -> label on the Discrepancy Types chart */
export const DISCREPANCY_LABELS: Record<string, string> = {
  address: 'Address change',
  extra_item: 'Extra line in ACK',
  description: 'Description change',
  code: 'Product code change',
  missing_item: 'Line missing in ACK',
  price: 'Price change',
  qty: 'Quantity change',
  tag: 'Tag change',
};

/** A period with no data in QA (both views show their empty states) */
export const EMPTY_RANGE = { from: '2025-01-01', to: '2025-01-31' };

// ---------------------------------------------------------------------------------------------
// Formats as the page shows them
// ---------------------------------------------------------------------------------------------

/** 817541.42 -> "$817,541" */
export const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
/** share of a whole, rounded: 54 of 68 -> 79 */
export const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
/** "-81%" -> "↓ 81%", "+100%" / "0%" -> "↑ 100%" / "↑ 0%" */
export const trendText = (t: string) => `${t.trim().startsWith('-') ? '↓' : '↑'} ${t.replace(/^[+-]/, '')}`;

/**
 * Processing Rate: documents done (extracted + reviewed) out of those not failed (= done + still processing),
 * one decimal ("91.0%"). Checked on 2026-11-26 against 4 periods (409/465, 809/889, 424/457, 45/45).
 */
export const processingRate = (d: DashboardData) => {
  const base = d.total - d.failed;
  return base ? ((d.extracted + d.reviewed) / base) * 100 : 0;
};

/** Local date as yyyy-mm-dd (what the date inputs use) */
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
};
export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** "2026-11-01" -> "Nov 01" (custom range chart labels) */
export const shortLabel = (iso: string) =>
  `${new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })} ${iso.slice(8, 10)}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Start of a "Oct 27 – Nov 26" / "Nov 01" label as a sortable number; NaN for "Fri" / "Week 1" */
const labelStart = (label: string) => {
  const m = label.match(/^([A-Z][a-z]{2}) (\d{1,2})/);
  return m ? MONTHS.indexOf(m[1]) * 100 + Number(m[2]) : NaN;
};

/** Series in the order the chart shows it (oldest first): the 90-day API answer is newest first */
export function chronological<T extends { label: string }>(series: T[]): T[] {
  const first = labelStart(series[0]?.label ?? '');
  const last = labelStart(series[series.length - 1]?.label ?? '');
  return Number.isFinite(first) && Number.isFinite(last) && first > last ? [...series].reverse() : series;
}

/**
 * Organization names compared as the page shows them: the picker capitalises words and turns "_" into a space and
 * splits letters from digits ("INV_Test" -> "INV Test", "Inv2" -> "Inv 2", "CRI " -> "CRI"), so only letters and digits
 * are compared, ignoring case
 */
export const orgKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
