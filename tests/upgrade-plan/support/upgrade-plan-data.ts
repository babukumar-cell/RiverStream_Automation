import fs from 'fs';
import os from 'os';
import path from 'path';
import { BrowserContext, Page, expect as plainExpect } from '@playwright/test';
import { test, expect } from '../../../src/fixtures/test.fixture';
import { BillingPlan } from '../../../src/pages/billing.page';
import { OrganizationDetailsPage } from '../../../src/pages/settings/organization-details.page';
import { signInAsPlanAdmin } from '../../plan-management/support/plan-data';

/*
 * Test data and helpers of the Upgrade Plan suite (upgrade-plan.spec.ts; project upgrade-plan).
 *
 * The suite works on the organization of an existing Admin user (PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD in .env):
 * new users cannot be set up while the set-password email is not delivered. The Super Admin finds the user's
 * organization; without an active paid plan the Admin buys Starter (Monthly, Stripe test card 4242); the Super Admin
 * upgrades Starter -> Growth from the organization page; the Admin upgrades Growth -> Pro from Billing; Billing then
 * shows "Already on the highest plan". The organization stays on Pro (it cannot be upgraded again until its plan is
 * put back to Starter or expires): a run that finds it on Growth / Pro starts from there.
 */

const runId = (process.env.RS_RUN_ID ?? String(Date.now())).slice(-8);

export const PAID: BillingPlan[] = ['Starter', 'Growth', 'Pro'];

/** Price and limits of a monthly plan, read from Plan Management (GET listAllPlans) at the start of the run */
export interface PlanFacts {
  price: number;
  documents: number;
  users: number;
  retentionDays: number;
}

export const label = (plan: BillingPlan) => `${plan} (Monthly)`;
/** 200 -> "$200.00" */
export const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** 200 -> "USD 200.00" (Billing History) */
export const usdCode = (n: number) => `USD ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The plans' prices and limits of this run */
export const plans = (): Record<BillingPlan, PlanFacts> => {
  const p = up.plans;
  test.skip(!p, 'Not run: needs the plan prices and limits (TC_UPGRADE_001), which did not complete in this run.');
  return p!;
};
/** Amount charged for an upgrade: the full price difference (not prorated) */
export const upgradeCost = (from: BillingPlan, to: BillingPlan) => plans()[to].price - plans()[from].price;

// ---------------------------------------------------------------------------------------------
// Run state (kept in a file: Playwright starts a new worker after a failed test)
// ---------------------------------------------------------------------------------------------

interface UpgradeState {
  orgId?: string;
  orgName?: string;
  plans?: Record<BillingPlan, PlanFacts>;
  /** The organization's paid plan once the run has an active one ("Starter" / "Growth" / "Pro") */
  activePlan?: BillingPlan;
  /** Documents used in the current term before the first upgrade */
  docsUsed?: number;
  renewalDate?: string;
  starterBoughtAt?: Date;
  firstUpgradeAt?: Date;
  secondUpgradeAt?: Date;
  firstInvoiceNo?: string;
  invoicePdf?: string;
}

const STATE_FILE = path.join(os.tmpdir(), `riverstream-upgrade-plan-${runId}.json`);
const readState = (): Record<string, unknown> => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
};

export const up = new Proxy({} as UpgradeState, {
  get: (_target, key: string) => {
    const value = readState()[key];
    return typeof value === 'string' && key.endsWith('At') ? new Date(value) : value;
  },
  set: (_target, key: string, value) => {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), [key]: value }, null, 2));
    return true;
  },
});

/** Skips the step when an earlier step of the run did not produce what it needs */
export function requires(value: unknown, what: string): void {
  test.skip(!value, `Not run: needs ${what}, which did not complete in this run.`);
}

/** Skips the step when the organization is not on `plan` (e.g. a later run that finds it on Pro already) */
export function requiresPlan(plan: BillingPlan, step: string): void {
  test.skip(
    up.activePlan !== plan,
    `Not run: ${step} needs the organization on ${plan}; it is on ${up.activePlan ?? 'no active paid plan'}. ` +
      'Put it back on Starter (or let the plan expire) to run the whole upgrade flow again.',
  );
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

const ADMIN_STATE = path.join(os.tmpdir(), `riverstream-upgrade-plan-admin-${runId}.json`);

async function useSession(page: Page, file: string): Promise<void> {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { cookies: Parameters<BrowserContext['addCookies']>[0] };
  await page.context().clearCookies();
  await page.context().addCookies(saved.cookies);
}

/** Signs the page in as the Admin user (PLAN_ADMIN_EMAIL); the session is saved and reused for the run */
export async function asUpgradeAdmin(page: Page): Promise<void> {
  if (fs.existsSync(ADMIN_STATE)) {
    await useSession(page, ADMIN_STATE);
    return;
  }
  await signInAsPlanAdmin(page);
  await page.context().storageState({ path: ADMIN_STATE });
}

/**
 * Signs the Admin user in again and keeps the new session for the run. The sidebar plan ("Pro Plan / Valid until")
 * is read at login, so it shows a purchase or an upgrade only after the next login.
 */
export async function reSignInAdmin(page: Page): Promise<void> {
  await signInAsPlanAdmin(page);
  await page.context().storageState({ path: ADMIN_STATE });
}

// ---------------------------------------------------------------------------------------------
// Organization limits (Super Admin, organization details page)
// ---------------------------------------------------------------------------------------------

export interface OrgLimits {
  plan: string;
  documentLimit: number;
  documentsUsed: number;
  userLimit: number;
  retentionDays: number;
  usageText: string;
  expired: boolean;
}

const firstNumber = (s: string) => Number((s.match(/\d[\d,]*/)?.[0] ?? 'NaN').replace(/,/g, ''));

/** Plan and limits shown on the organization details page (the page must be signed in as the Super Admin) */
export async function readOrgLimits(details: OrganizationDetailsPage, orgId: string): Promise<OrgLimits> {
  await details.goto(orgId);
  await plainExpect(details.subscriptionHeading).toBeVisible({ timeout: 30000 });
  await expect(details.documentLimitUsage).toBeVisible({ timeout: 30000 });
  const usageText = (await details.documentLimitUsage.innerText().catch(() => '')).trim();
  return {
    plan: (await details.planInput.inputValue()).trim(),
    documentLimit: firstNumber(usageText.replace(/^.*?of\s+/, '')),
    documentsUsed: firstNumber(usageText),
    userLimit: firstNumber((await details.userLimitUsage.innerText().catch(() => '')).replace(/^.*?of\s+/, '')),
    retentionDays: firstNumber(await details.retentionInput.inputValue()),
    usageText,
    expired: await details.page.getByText('The plan is expired', { exact: true }).isVisible().catch(() => false),
  };
}

/** The paid plan named by the organization page ("Growth (monthly)" -> "Growth"), when it is active */
export const activePaidPlan = (l: OrgLimits): BillingPlan | undefined =>
  l.expired ? undefined : PAID.find((p) => new RegExp(`^${p}\\b`, 'i').test(l.plan));
