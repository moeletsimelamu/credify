import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Page } from "@playwright/test";

export type StaffRole = "ADMIN" | "LOAN_OFFICER" | "CREDIT_ANALYST";

export interface Account {
  role: string;
  name: string;
  email: string;
  password: string;
}

/**
 * Accounts from the seed's credentials file (synthetic, local-only, git-ignored). Columns are
 * role, name, email and password; names contain spaces, so the row is split from both ends.
 */
export function readAccounts(): Account[] {
  const file = resolve(process.env.E2E_CREDENTIALS ?? "../.local/e2e-credentials.txt");
  const rows = readFileSync(file, "utf-8")
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.startsWith("#") && !line.startsWith("role "));
  return rows.map((line) => {
    const parts = line.trim().split(/\s{2,}/);
    const [role = "", name = "", email = "", password = ""] = parts;
    return { role, name, email, password };
  });
}

export function account(role: StaffRole | "APPLICANT", index = 0): Account {
  const found = readAccounts().filter((row) => row.role === role)[index];
  if (!found) throw new Error(`No ${role} account in the seed credentials file`);
  return found;
}

/** Sign in; with `{ here: true }`, on the sign-in page already open (keeping its ?next=). */
export async function signIn(
  page: Page,
  who: Pick<Account, "email" | "password">,
  { here = false }: { here?: boolean } = {},
) {
  if (!here) await page.goto("/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  try {
    await expect(page).not.toHaveURL(/\/login/);
  } catch {
    // Say why (wrong password, locked account, rate limit) instead of only "still on /login".
    const messages = await page.getByRole("alert").allInnerTexts();
    throw new Error(`Sign-in failed for ${who.email}: ${messages.join(" ") || "no message"}`);
  }
}

export async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
}

/** WCAG 2.1 A/AA scan of the current page, colour contrast included (a real browser). */
export async function expectAccessible(page: Page, exclude: string[] = []) {
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  for (const selector of exclude) builder = builder.exclude(selector);
  const { violations } = await builder.analyze();
  const summary = violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(summary, "accessibility violations").toEqual([]);
}

/**
 * Every test fails on a Content-Security-Policy violation or a console error, so a header
 * that breaks the app (or a crash the UI swallows) cannot pass unnoticed.
 */
export const test = base.extend<{ consoleProblems: string[] }>({
  consoleProblems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = message.text();
        // Expected API refusals are shown in the UI; the browser also logs them.
        if (
          /Failed to load resource: the server responded with a status of (401|403|404|409|422|429)/.test(
            text,
          )
        ) {
          return;
        }
        problems.push(text);
      });
      page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          console.error(`CSP violation: ${event.violatedDirective} ${event.blockedURI}`);
        });
      });
      await use(problems);
      expect(problems, "console errors or CSP violations").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
