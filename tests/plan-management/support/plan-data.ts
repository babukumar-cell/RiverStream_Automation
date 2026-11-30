import fs from 'fs';
import os from 'os';
import path from 'path';
import { Browser, Page, expect, test } from '@playwright/test';
import { Config } from '../../../src/config/environment';
import { LoginPage } from '../../../src/pages/login.page';
import { OrganizationsPage } from '../../../src/pages/settings/organizations.page';
import { OrganizationDetailsPage } from '../../../src/pages/settings/organization-details.page';
import { EditPlanPage, PLAN_NAMES, PlanData, PlanManagementPage, PlanName } from '../../../src/pages/settings/plan-management.page';

/*
 * Data and helpers of the Plan Management suite (tests/plan-management).
 *
 * The suite edits and archives the shared, predefined plans of QA, so everything it changes is put back:
 *   - the plans are recorded (baseline) before the first change, in a file that outlives the run;
 *   - the baseline is marked "dirty" while the plans may differ from it and "clean" after the final reset;
 *   - a run that finds a dirty baseline (an earlier run stopped half-way) restores it first and keeps it as the
 *     defaults, so a crashed run never becomes the new "default".
 * The restore goes through the UI (Edit plan page, Archive / Unarchive), like the user.
 */

const runId = process.env.RS_RUN_ID ?? String(Date.now());
export const TAG = runId.slice(-6);

export type PaidPlan = 'Starter' | 'Growth' | 'Pro';
const PAID: PaidPlan[] = ['Starter', 'Growth', 'Pro'];
/** Used when the Admin user's plan is unknown or not a paid plan (Free Trial cannot be archived) */
const FALLBACK_PLAN: PaidPlan = 'Growth';

/**
 * The plans the suite works on, from the Admin user's current plan (PLAN_ADMIN_EMAIL, read from the sidebar by
 * plan-management.setup.ts and kept with the baseline):
 *   edited    the Admin's plan: edited, saved, shown on the Admin's Billing page, then archived first
 *   archived  [edited, a second paid plan (Pro, or Growth when the Admin is on Pro)]
 */
export const plan = {
  /** The Admin user's plan as read before the run ("Pro", "Growth", ...), when it could be read */
  get admin(): PlanName | undefined {
    return readBaseline()?.adminPlan;
  },
  get edited(): PaidPlan {
    const a = plan.admin;
    return a && (PAID as string[]).includes(a) ? (a as PaidPlan) : FALLBACK_PLAN;
  },
  get archived(): [PaidPlan, PaidPlan] {
    const e = plan.edited;
    return [e, e === 'Pro' ? 'Growth' : 'Pro'];
  },
  /** The Admin user is on the edited plan (their Billing page shows its changes) */
  get adminOnEdited(): boolean {
    return plan.admin === plan.edited;
  },
};

/** Temporary organization created on the edited plan and deleted again */
export const TEMP_ORG = { name: `PlanMgmt_${TAG}`, domain: `planmgmt${TAG}.com` };
const TEMP_ORG_PATTERN = /^PlanMgmt_\d+$/;

export const BENEFIT = `Dedicated onboarding (automation ${TAG})`;
export const BENEFIT_EDITED = `Dedicated onboarding call (automation ${TAG})`;

export const today = () => new Date().toLocaleDateString('en-US');

// ---------------------------------------------------------------------------------------------
// Run state (a file: a worker restarted after a failed case starts with fresh modules)
// ---------------------------------------------------------------------------------------------

export interface OrgLimitsRecord {
  orgId: string;
  name: string;
  plan: string;
  documentLimit: number;
  userLimit: number;
  retentionDays: number;
}

interface RunState {
  /** Organizations on the edited plan, with their limits before the plan was saved */
  existingOrgs?: OrgLimitsRecord[];
  /** The plan was saved with the edited values (TC_PLAN_021) */
  saved?: boolean;
  tempOrgId?: string;
  /** Card / summary counts just before the temporary organization was created */
  countsBeforeTempOrg?: { plan: number; active: number };
}

const RUN_FILE = path.join(os.tmpdir(), `riverstream-plan-management-run-${runId}.json`);

export const run = new Proxy({} as RunState, {
  get(_t, key: string) {
    try {
      return (JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')) as Record<string, unknown>)[key];
    } catch {
      return undefined;
    }
  },
  set(_t, key: string, value) {
    let s: Record<string, unknown> = {};
    try {
      s = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8'));
    } catch {
      /* first value of the run */
    }
    s[key] = value;
    fs.writeFileSync(RUN_FILE, JSON.stringify(s, null, 2));
    return true;
  },
});

/** Skips a case whose precondition (made by an earlier case of the run) is missing */
export function requires(value: unknown, what: string): void {
  test.skip(!value, `Not run: needs ${what}, which did not complete in this run.`);
}

// ---------------------------------------------------------------------------------------------
// Baseline (the defaults the suite restores)
// ---------------------------------------------------------------------------------------------

interface Baseline {
  savedAt: string;
  dirty: boolean;
  plans: PlanData[];
  /** The Admin user's plan at the start of the run */
  adminPlan?: PlanName;
}

const BASELINE_FILE = path.join(os.tmpdir(), 'riverstream-plan-management-baseline.json');

export function readBaseline(): Baseline | undefined {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as Baseline;
  } catch {
    return undefined;
  }
}

function writeBaseline(b: Baseline): void {
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(b, null, 2));
}

/** Marks the plans as (possibly) changed: set before the suite's first save or archive */
export function markDirty(): void {
  const b = readBaseline();
  if (b && !b.dirty) writeBaseline({ ...b, dirty: true });
}

export function markClean(): void {
  const b = readBaseline();
  if (b) writeBaseline({ ...b, dirty: false });
}

/** The defaults of one plan */
export function base(name: PlanName): PlanData {
  const p = readBaseline()?.plans.find((x) => x.name === name);
  test.skip(!p, `Not run: no baseline of ${name} (the suite's first case records it).`);
  return p!;
}

/** The values the suite saves on the edited plan (derived from its defaults, always valid) */
export function editedValues(p: PlanData) {
  const retentionDays = p.retentionDays + 15 <= 120 ? p.retentionDays + 15 : p.retentionDays - 15;
  const grace = p.retentionGraceDays ?? 0;
  const retentionGraceDays = Math.min(149 - retentionDays, grace === 20 ? 25 : 20);
  return { maxUsers: p.maxUsers + 2, monthlyDocCount: p.monthlyDocCount + 50, retentionDays, retentionGraceDays };
}

/** What a plan's limits and benefits look like, for comparisons */
export const limitsOf = (p: PlanData) => ({
  maxUsers: p.maxUsers,
  monthlyDocCount: p.monthlyDocCount,
  retentionDays: p.retentionDays,
  retentionGraceDays: p.retentionGraceDays ?? 0,
  additionalFeatures: p.additionalFeatures ?? [],
  archived: !!p.archived,
});

const differs = (a: PlanData, b: PlanData) => JSON.stringify(limitsOf(a)) !== JSON.stringify(limitsOf(b));

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

export async function withSuperAdmin<T>(browser: Browser, fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ storageState: Config.adminStorageState, baseURL: Config.baseUrl, viewport: { width: 1600, height: 900 } });
  try {
    return await fn(await context.newPage());
  } finally {
    await context.close();
  }
}

/** Signs the page in as the Admin user of an organization on the edited plan (PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD in .env) */
export async function signInAsPlanAdmin(page: Page): Promise<void> {
  const email = process.env.PLAN_ADMIN_EMAIL;
  const password = process.env.PLAN_ADMIN_PASSWORD;
  test.skip(!email || !password, 'Not run: PLAN_ADMIN_EMAIL / PLAN_ADMIN_PASSWORD are not set (.env locally; repository secrets on GitHub Actions).');
  await page.context().clearCookies();
  const login = new LoginPage(page);
  await login.navigate();
  await expect(login.emailInput).toBeVisible({ timeout: 30_000 });
  await login.login(email!, password!);
  // An Admin of a PO-ACK organization lands on PO-ACK Recon, others on the Dashboard
  await page.waitForURL((u) => !/\/(login)?$/.test(u.pathname), { timeout: 60_000 });
  await expect(page.locator('aside')).toBeVisible({ timeout: 30_000 });
}

/** Signs the page back in as the Super Admin (session saved by tests/auth.setup.ts) */
export async function asSuperAdmin(page: Page): Promise<void> {
  const saved = JSON.parse(fs.readFileSync(Config.adminStorageState, 'utf8')) as { cookies: Parameters<ReturnType<Page['context']>['addCookies']>[0] };
  await page.context().clearCookies();
  await page.context().addCookies(saved.cookies);
}

// ---------------------------------------------------------------------------------------------
// Organizations
// ---------------------------------------------------------------------------------------------

export interface OrgRow {
  orgId: string;
  name: string;
  status: string;
  plan?: { name?: string; docLimit?: number | null };
}

/** Organizations > list, with the organizations the page loaded */
export async function openOrganizations(page: Page): Promise<{ orgs: OrganizationsPage; rows: OrgRow[] }> {
  const orgs = new OrganizationsPage(page);
  const loaded = page.waitForResponse((r) => /\/api\/superAdminListOrganizations\b/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 });
  await orgs.goto();
  // The page loads the first 10 organizations (more on scroll): ask the same API for all of them (read-only)
  const first = await loaded;
  const request = first.request();
  const headers = Object.fromEntries(Object.entries(await request.allHeaders()).filter(([k]) => !k.startsWith(':') && !['content-length', 'host'].includes(k)));
  const body = { ...(request.postDataJSON() ?? {}), startIndex: 0, pageSize: 1000 };
  const all = await page.request.post(request.url(), { headers, data: body });
  const rows = all.ok() ? (((await all.json()) as { organizations?: OrgRow[] }).organizations ?? []) : ((await first.json()) as { organizations?: OrgRow[] }).organizations ?? [];
  return { orgs, rows };
}

/** Plan and limits on the organization details page */
export async function readOrgLimits(page: Page, orgId: string) {
  const details = new OrganizationDetailsPage(page);
  await details.goto(orgId);
  await expect(details.planInput).not.toHaveValue('', { timeout: 30_000 });
  const num = async (s: Promise<string>) => Number(((await s).match(/\d[\d,]*/)?.[0] ?? 'NaN').replace(/,/g, ''));
  return {
    details,
    plan: (await details.planInput.inputValue()).trim(),
    documentLimit: await num(details.documentLimitInput.inputValue()),
    userLimit: await num(details.userLimitInput.inputValue()),
    retentionDays: await num(details.retentionInput.inputValue()),
  };
}

/** Deletes temporary organizations of earlier runs (PlanMgmt_<digits>), by their exact name */
export async function deleteTempOrganizations(page: Page, only?: string): Promise<string[]> {
  const { orgs } = await openOrganizations(page);
  await orgs.search('PlanMgmt_');
  const names = (await orgs.orgNames.allInnerTexts()).map((n) => n.trim()).filter((n) => TEMP_ORG_PATTERN.test(n) && (!only || n === only));
  for (const name of names) {
    await orgs.deleteFromList(name);
    console.log(`[plan-management] deleted temporary organization ${name}`);
  }
  return names;
}

// ---------------------------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------------------------

/** Sets the Edit plan form to a plan's values (limits and benefits) */
export async function fillPlan(edit: EditPlanPage, p: Pick<PlanData, 'maxUsers' | 'monthlyDocCount' | 'retentionDays' | 'retentionGraceDays' | 'additionalFeatures'>): Promise<void> {
  await edit.maxUsers.fill(String(p.maxUsers));
  await edit.documents.fill(String(p.monthlyDocCount));
  // Lower the grace period first, so retention + grace never passes 149 on the way
  await edit.grace.fill('0');
  await edit.retention.fill(String(p.retentionDays));
  await edit.grace.fill(String(p.retentionGraceDays ?? 0));
  await edit.removeAllBenefits();
  for (const f of p.additionalFeatures ?? []) await edit.addBenefit(f);
}

/** Saves one plan's limits and benefits through its Edit plan page */
export async function savePlan(page: Page, name: PlanName, p: PlanData): Promise<void> {
  const list = new PlanManagementPage(page);
  const edit = new EditPlanPage(page);
  await list.open();
  await edit.openFrom(list, name);
  await fillPlan(edit, p);
  if (await edit.saveButton.isEnabled()) {
    const saved = await edit.save();
    expect(saved.status(), `save ${name}`).toBeLessThan(300);
  }
}

/**
 * Puts every plan back to the baseline: limits, retention, benefits, archived or not. Returns what it changed.
 * The page must be signed in as the Super Admin.
 */
export async function restoreBaseline(page: Page): Promise<string[]> {
  const b = readBaseline();
  if (!b) return [];
  const list = new PlanManagementPage(page);
  const changed: string[] = [];
  let plans = await list.open();

  // Archived state first (an archived plan has no Edit plan button on the list)
  for (const want of b.plans) {
    const now = plans.find((p) => p.planId === want.planId);
    if (!now || !!now.archived === !!want.archived) continue;
    if (now.archived) {
      await list.openArchived();
      await list.unarchive(want.name);
      changed.push(`${want.name}: unarchived`);
    } else {
      await list.archive(want.name);
      changed.push(`${want.name}: archived`);
    }
    plans = await list.open();
  }

  for (const want of b.plans) {
    const now = plans.find((p) => p.planId === want.planId);
    if (!now || now.archived || !differs({ ...now, archived: want.archived }, want)) continue;
    await savePlan(page, want.name, want);
    changed.push(`${want.name}: limits / benefits restored`);
  }

  plans = await list.open();
  for (const want of b.plans) {
    const now = plans.find((p) => p.planId === want.planId);
    expect(now && limitsOf(now), `${want.name} after the reset`).toEqual(limitsOf(want));
  }
  return changed;
}

/**
 * Start of the run: restores what an earlier, unfinished run left, deletes its temporary organization, and records
 * the plans as the defaults (baseline) when there is no pending one.
 */
export async function prepareBaseline(browser: Browser): Promise<void> {
  await withSuperAdmin(browser, async (page) => {
    const pending = readBaseline();
    if (pending?.dirty) {
      const changed = await restoreBaseline(page);
      console.log(`[plan-management] restored the plans an earlier run left changed: ${changed.join('; ') || 'nothing to change'}`);
      markClean();
    }
    await deleteTempOrganizations(page);
    if (!pending?.dirty) {
      const plans = await new PlanManagementPage(page).open();
      expect(plans.map((p) => p.name).sort(), 'predefined plans').toEqual([...PLAN_NAMES].sort());
      writeBaseline({ savedAt: new Date().toISOString(), dirty: false, plans });
    }
  });
  // The plan the cases work on follows the Admin user's current plan
  const adminPlan = await readAdminPlan(browser);
  writeBaseline({ ...readBaseline()!, adminPlan });
  console.log(`[plan-management] Admin user's plan: ${adminPlan ?? 'unknown'}; the suite edits ${plan.edited} and archives ${plan.archived.join(' + ')}`);
}

/** The Admin user's current plan, from the sidebar ("Pro Plan / Valid until ..."); undefined without the .env login */
export async function readAdminPlan(browser: Browser): Promise<PlanName | undefined> {
  if (!process.env.PLAN_ADMIN_EMAIL || !process.env.PLAN_ADMIN_PASSWORD) return undefined;
  const context = await browser.newContext({ baseURL: Config.baseUrl, viewport: { width: 1600, height: 900 } });
  try {
    const page = await context.newPage();
    await signInAsPlanAdmin(page);
    const aside = page.locator('aside');
    await expect(aside).toContainText(/(Free Trial|Starter|Growth|Pro) Plan/, { timeout: 30_000 });
    return (await aside.innerText()).match(/(Free Trial|Starter|Growth|Pro) Plan/)![1] as PlanName;
  } finally {
    await context.close();
  }
}

/**
 * End of the run (teardown project, after every case, failed or not): the safety net when the final reset case
 * (TC_PLAN_036) did not run or did not finish. A failed reset leaves the baseline dirty: the next run restores it first.
 */
export async function resetAfterRun(browser: Browser): Promise<void> {
  await withSuperAdmin(browser, async (page) => {
    await deleteTempOrganizations(page);
    if (!readBaseline()?.dirty) return;
    const changed = await restoreBaseline(page);
    markClean();
    console.log(`[plan-management] reset after the run: ${changed.join('; ') || 'nothing to change'}`);
  });
  try {
    fs.rmSync(RUN_FILE, { force: true });
  } catch {
    /* kept */
  }
}
