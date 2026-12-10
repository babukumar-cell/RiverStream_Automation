import fs from 'fs';
import os from 'os';
import path from 'path';
import { BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../../../src/fixtures/test.fixture';
import { BillingPlan } from '../../../src/pages/billing.page';
import { DowngradeTarget } from '../../../src/pages/downgrade.page';
import { OrganizationDetailsPage } from '../../../src/pages/settings/organization-details.page';
import { signInAsPlanAdmin } from '../../plan-management/support/plan-data';
import { OrgLimits, readOrgLimits } from '../../upgrade-plan/support/upgrade-plan-data';
import { appDate, mailDate } from '../../autorenewal/support/autorenewal-data';

import { asSuperAdmin } from '../../plan-management/support/plan-data';
export { asSuperAdmin };

/*
 * Test data and helpers of the Downgrade Plan suite (downgrade-plan.spec.ts; project downgrade-plan).
 *
 * Works on the organization of the existing Admin user PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD (.env), the same one
 * as the Upgrade Plan suite, which leaves it on Pro: a good start for a downgrade. The organization needs an active
 * paid plan (Starter, Growth or Pro).
 *
 * Optional .env settings:
 *   DOWNGRADE_SA_TARGET     plan the Super Admin schedules and then cancels (default: the plan just below the current one)
 *   DOWNGRADE_ADMIN_TARGET  plan the Admin downgrades to (default: the plan just below the current one)
 *   DOWNGRADE_KEEP_PENDING  "true": the Admin's downgrade is left scheduled at the end of the run (default: it is
 *                           cancelled by the last case, so the QA organization keeps its plan and its data)
 */

const runId = (process.env.RS_RUN_ID ?? String(Date.now())).slice(-8);

/** Lowest to highest */
export const TIERS: DowngradeTarget[] = ['Free', 'Starter', 'Growth', 'Pro'];
export const PAID: BillingPlan[] = ['Starter', 'Growth', 'Pro'];

/** Limits of a plan, read from Plan Management (GET listAllPlans) */
export interface TierFacts {
  price: number;
  documents: number;
  users: number;
  retentionDays: number;
}

// ---------------------------------------------------------------------------------------------
// Run state (kept in a file: Playwright starts a new worker after a failed test)
// ---------------------------------------------------------------------------------------------

interface DowngradeState {
  orgId?: string;
  orgName?: string;
  plans?: Record<DowngradeTarget, TierFacts>;
  /** The organization's active paid plan at the start of the run */
  currentPlan?: BillingPlan;
  /** Limits on the organization page at the start of the run */
  limits?: OrgLimits;
  /** Users of the organization (the "x" of "x of y users used") */
  usersUsed?: number;
  /** "Expires At" of the organization page (the last day of the current cycle) */
  expiresAt?: string;
  /** "Renews automatically on 12/27/2026" (Billing Overview) */
  renewalDate?: string;
  /** Rows of the organization's Bill History before any downgrade */
  historyRows?: number;
  superAdminTarget?: DowngradeTarget;
  superAdminScheduledAt?: Date;
  superAdminCancelledAt?: Date;
  adminTarget?: DowngradeTarget;
  adminScheduledAt?: Date;
  /** Users picked for removal in the Admin's downgrade */
  usersToRemove?: string[];
  /** Emails of the temporary users added by TC_DOWNGRADE_006 that are not deleted yet */
  tempUsers?: string[];
}

const STATE_FILE = path.join(os.tmpdir(), `riverstream-downgrade-plan-${runId}.json`);
const readState = (): Record<string, unknown> => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
};

export const dn = new Proxy({} as DowngradeState, {
  get: (_target, key: string) => {
    const value = readState()[key];
    return typeof value === 'string' && key.endsWith('At') && key !== 'expiresAt' ? new Date(value) : value;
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

export const plans = (): Record<DowngradeTarget, TierFacts> => {
  const p = dn.plans;
  test.skip(!p, 'Not run: needs the plan limits (TC_DOWNGRADE_001), which did not complete in this run.');
  return p!;
};

/**
 * The plans an organization can downgrade to: the paid plans below `from`, nearest first ("Pro" -> Growth, Starter).
 * Free Trial is not a downgrade target (by design, confirmed Dec 2026).
 */
export const lowerTargets = (from: BillingPlan): BillingPlan[] => PAID.slice(0, PAID.indexOf(from)).reverse();

/** Target of a step: the .env setting when it names a lower plan, else the plan just below the current one */
export function pickTarget(envName: string, from: BillingPlan): BillingPlan {
  const wanted = (process.env[envName] ?? '').trim().toLowerCase();
  const lower = lowerTargets(from);
  return lower.find((p) => p.toLowerCase() === wanted) ?? lower[0];
}

export type LossKind = 'Users' | 'Documents' | 'Retention';
export interface Loss {
  kind: LossKind;
  from: number;
  to: number;
}

/**
 * What a downgrade loses (DN-3, DN-4): every limit of the target plan lower than the organization's current one.
 * The current values are the organization's own limits; the new ones are the target plan's.
 */
export function losses(to: DowngradeTarget): Loss[] {
  const l = dn.limits!;
  const t = plans()[to];
  const all: Loss[] = [
    { kind: 'Users', from: l.userLimit, to: t.users },
    { kind: 'Documents', from: l.documentLimit, to: t.documents },
    { kind: 'Retention', from: l.retentionDays, to: t.retentionDays },
  ];
  return all.filter((x) => Number.isFinite(x.from) && Number.isFinite(x.to) && x.to < x.from);
}

/** Users that must be picked for removal before a downgrade to `to` can be confirmed (DN-5) */
export const usersOver = (to: DowngradeTarget): number => Math.max(0, (dn.usersUsed ?? 0) - plans()[to].users);

// ---------------------------------------------------------------------------------------------
// Dates: the downgrade applies from the first day of the next cycle (DN-1)
// ---------------------------------------------------------------------------------------------

const ESC = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A date as the app may print it: "2/3/2026", "02/03/2026", "Feb 3, 2026", "Feb 3 2026", "3 Feb 2026", "2026-02-03" */
function datePatterns(d: Date): string[] {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const mon = d.toLocaleDateString('en-US', { month: 'short' });
  return [appDate(d), `${mm}/${dd}/${d.getFullYear()}`, mailDate(d), `${mon} ${d.getDate()} ${d.getFullYear()}`, `${d.getDate()} ${mon} ${d.getFullYear()}`, `${d.getFullYear()}-${mm}-${dd}`];
}

/**
 * The first day of the next cycle: the organization's "Expires At" (the last day of the cycle, or the moment it
 * ends) or the day after. Undefined when "Expires At" cannot be read as a date.
 */
export function effectiveDatePattern(): RegExp | undefined {
  const raw = dn.expiresAt;
  if (!raw) return undefined;
  const day = new Date(raw.replace(/,?\s+\d{1,2}:\d{2}.*$/, ''));
  if (Number.isNaN(day.getTime())) return undefined;
  const next = new Date(day);
  next.setDate(next.getDate() + 1);
  return new RegExp(`(${[...datePatterns(day), ...datePatterns(next)].map(ESC).join('|')})`, 'i');
}

// ---------------------------------------------------------------------------------------------
// Organization (Super Admin)
// ---------------------------------------------------------------------------------------------

const firstNumber = (s: string) => Number((s.match(/\d[\d,]*/)?.[0] ?? 'NaN').replace(/,/g, ''));

/** Plan and limits of the organization page, with the number of users ("3 of 5 users used" -> 3) */
export async function readOrg(details: OrganizationDetailsPage, orgId: string): Promise<OrgLimits & { usersUsed: number; expiresAt: string }> {
  const l = await readOrgLimits(details, orgId);
  return {
    ...l,
    usersUsed: firstNumber(await details.userLimitUsage.innerText().catch(() => '')),
    expiresAt: (await details.expiresAtInput.inputValue().catch(() => '')).trim(),
  };
}

/** The paid plan named by the organization page ("Growth (monthly)" -> "Growth"), when it is active */
export const activePaidPlan = (l: OrgLimits): BillingPlan | undefined =>
  l.expired ? undefined : PAID.find((p) => new RegExp(`^${p}\\b`, 'i').test(l.plan));

// ---------------------------------------------------------------------------------------------
// Temporary users (TC_DOWNGRADE_006: more users than the target plan allows)
// ---------------------------------------------------------------------------------------------

/** A temporary user: AUTO_ name, reserved .example domain (no invite reaches a real mailbox) */
export const tempUser = (i: number) => ({ firstName: `AUTO_Downgrade${i}`, email: `auto.downgrade${i}.${runId}@downgrade-${runId}.example` });

/**
 * Adds a temporary user from the organization page. The email is recorded before the user is created, so the cleanup
 * finds it even when the creation fails half-way. QA can take well over 30 s to create a user (the pop-up stays on
 * "Creating..."), so the wait is longer than UserFormDialog.submit's.
 */
export async function addTempUser(details: OrganizationDetailsPage, user: { firstName: string; email: string }): Promise<void> {
  dn.tempUsers = [...(dn.tempUsers ?? []), user.email];
  const dialog = details.addUserDialog;
  await details.addUserButton.click();
  await expect(dialog.heading).toBeVisible();
  await dialog.fill(user);
  const created = details.page.waitForResponse((r) => /\/api\/createUser\b/.test(r.url()) && r.request().method() === 'POST', { timeout: 150_000 });
  await dialog.submitButton.click();
  expect((await created).status(), 'createUser API status').toBe(200);
  await expect(dialog.root).toBeHidden({ timeout: 30000 });
  await expect(details.userRow(user.email)).toBeVisible({ timeout: 30000 });
}

/** Deletes the temporary users still recorded for the run (Super Admin, organization page) */
export async function deleteTempUsers(page: Page, details: OrganizationDetailsPage): Promise<void> {
  const left = [...(dn.tempUsers ?? [])];
  if (!left.length) return;
  await asSuperAdmin(page);
  for (const email of [...left]) {
    const row = details.userRow(email);
    // a user whose creation was still running shows up late: reload for up to 2 minutes before giving up on it
    await expect(async () => {
      await details.goto(dn.orgId!);
      await expect(details.addUserButton).toBeVisible({ timeout: 30000 });
      await expect(row).not.toHaveCount(0, { timeout: 3000 });
    })
      .toPass({ timeout: 120_000, intervals: [5000, 10000] })
      .catch(() => undefined);
    if (await row.count()) {
      await details.userRowDeleteButton(row.first()).click();
      await expect(details.confirmDeleteDialog.root).toBeVisible();
      await details.confirmDeleteDialog.confirmButton.click();
      await expect(details.userRow(email)).toHaveCount(0, { timeout: 30000 });
    }
    left.splice(left.indexOf(email), 1);
    dn.tempUsers = left;
  }
}

// ---------------------------------------------------------------------------------------------
// Admin session
// ---------------------------------------------------------------------------------------------

const ADMIN_STATE = path.join(os.tmpdir(), `riverstream-downgrade-plan-admin-${runId}.json`);

/** Signs the page in as the Admin user (PLAN_ADMIN_EMAIL); the session is saved and reused for the run */
export async function asDowngradeAdmin(page: Page): Promise<void> {
  if (fs.existsSync(ADMIN_STATE)) {
    const saved = JSON.parse(fs.readFileSync(ADMIN_STATE, 'utf8')) as { cookies: Parameters<BrowserContext['addCookies']>[0] };
    await page.context().clearCookies();
    await page.context().addCookies(saved.cookies);
    return;
  }
  await signInAsPlanAdmin(page);
  await page.context().storageState({ path: ADMIN_STATE });
}

/** Signs the Admin user in through the login page (step 5 of the flow) and keeps the session for the run */
export async function signInAdmin(page: Page): Promise<void> {
  await signInAsPlanAdmin(page);
  await page.context().storageState({ path: ADMIN_STATE });
}
