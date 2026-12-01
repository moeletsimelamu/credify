/**
 * The Definition-of-Done journey (docs/ROADMAP.md), end to end through the real stack:
 * an applicant registers and applies, a loan officer reviews and recommends, a credit analyst
 * inspects the advisory score and decides, the officer opens the loan and records a payment,
 * and the applicant and staff see the results. Each test is one DoD step and depends on the
 * ones before it, so the file runs serially.
 */
import type { Page } from "@playwright/test";

import { account, expect, expectAccessible, signIn, signOut, test } from "./support";

test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const applicant = {
  name: `Ayanda E2E ${stamp}`,
  email: `e2e-${stamp}@credify-e2e.example`,
  password: `correct horse battery ${stamp}`,
};
let applicationPath = "";
let reference = "";
let loanAccount = "";

async function addRecord(
  page: Page,
  button: string,
  fill: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>,
) {
  await page.getByRole("button", { name: button }).click();
  const dialog = page.getByRole("dialog", { name: button });
  await fill(dialog);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}

async function openWorkspaceTab(page: Page, tab: string) {
  await page.goto(applicationPath.replace("/portal/", "/office/"));
  await page.getByRole("tab", { name: tab }).click();
}

test("DoD 1 · an applicant registers and creates their profile", async ({ page }) => {
  await page.goto("/register");
  await expectAccessible(page);
  await page.getByLabel("Full name").fill(applicant.name);
  await page.getByLabel("Email").fill(applicant.email);
  await page.getByLabel(/^Password/).fill(applicant.password);
  await page.getByLabel("Confirm password").fill(applicant.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Your account is ready")).toBeVisible();

  await signIn(page, applicant);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByText("Get started")).toBeVisible();

  await page.getByRole("link", { name: "My details", exact: true }).click();
  await page.getByLabel("First name").fill("Ayanda");
  await page.getByLabel("Last name").fill(`E2E ${stamp}`);
  await page.getByLabel("Date of birth").fill("1991-04-12");
  await page.getByLabel("Phone").fill("+27 82 555 0199");
  await page.getByRole("textbox", { name: "Address", exact: true }).fill("12 Synthetic Street");
  await page.getByLabel("City").fill("Johannesburg");
  await page.getByLabel("Postal code").fill("2001");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page.getByText("Your details are saved.")).toBeVisible();
  await expect(page.getByText(/^SYN-/)).toBeVisible();
});

test("DoD 3 · the applicant enters their financial information", async ({ page }) => {
  await signIn(page, applicant);
  await page.getByRole("link", { name: "My finances", exact: true }).click();

  await addRecord(page, "Add employment", async (dialog) => {
    await dialog.getByLabel("Employment type").selectOption("PERMANENT");
    await dialog.getByLabel("Employer").fill("Synthetic Logistics");
    await dialog.getByLabel("Job title").fill("Operations analyst");
    await dialog.getByLabel("Start date").fill("2019-02-01");
  });
  await addRecord(page, "Add income", async (dialog) => {
    await dialog.getByLabel("Source").selectOption("SALARY");
    await dialog.getByLabel(/Gross amount/).fill("48000");
    await dialog.getByLabel(/Net amount/).fill("36500");
  });
  await addRecord(page, "Add expense", async (dialog) => {
    await dialog.getByLabel("Category").selectOption("HOUSING");
    await dialog.getByLabel("Monthly amount").fill("9500");
  });
  await addRecord(page, "Add commitment", async (dialog) => {
    await dialog
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("VEHICLE_FINANCE");
    await dialog.getByLabel("Lender").fill("Synthetic Motor Finance");
    await dialog.getByLabel("Monthly instalment").fill("2100");
    await dialog.getByLabel("Outstanding balance").fill("64000");
  });

  await expect(page.getByRole("table", { name: "Income" })).toContainText("Declared");
  await expect(page.getByRole("table", { name: "Existing credit commitments" })).toContainText(
    "Synthetic Motor Finance",
  );
  await expectAccessible(page);
});

test("DoD 5 and 2 · the applicant previews the repayment schedule and submits", async ({
  page,
}) => {
  await signIn(page, applicant);
  await page.getByRole("link", { name: "Start a new application" }).click();
  await page.getByLabel("Loan product").selectOption({ label: "Personal unsecured loan" });
  await page.getByLabel("Amount to borrow").fill("30000");
  await page.getByLabel("Term (months)").fill("24");
  await page.getByLabel("Purpose").selectOption("HOME_IMPROVEMENT");

  // The schedule comes from the API's repayment engine.
  await expect(page.getByText("Monthly instalment")).toBeVisible();
  const schedule = page.getByRole("table", { name: /Repayment schedule, 24 instalments/ });
  await expect(schedule.getByRole("row")).toHaveCount(7); // header + the first six instalments
  await page.getByRole("button", { name: "Show all 24 instalments" }).click();
  await expect(schedule.getByRole("row")).toHaveCount(25);

  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(page.getByText("Draft saved")).toBeVisible();
  applicationPath = new URL(page.url()).pathname;
  reference = (await page.getByRole("heading", { level: 1 }).innerText()).trim();
  expect(reference).toMatch(/^CRD-\d{4}-\d{6}$/);

  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByText("Pending review", { exact: true }).first()).toBeVisible();
  // Submission runs the affordability check; the applicant never sees the risk score.
  await expect(page.getByText(/Affordability assessment v1: AFFORDABLE/)).toBeVisible();
  await expect(page.getByText(/credit-risk/)).toHaveCount(0);
});

test("DoD 4 · a loan officer reviews and generates a fresh affordability assessment", async ({
  page,
}) => {
  await signIn(page, account("LOAN_OFFICER"));
  await page.goto("/office?view=open");
  await expect(page.getByRole("link", { name: reference })).toBeVisible();
  await page.getByRole("link", { name: reference }).click();

  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.getByRole("button", { name: "Assign to me" })).toBeHidden();
  await page.getByRole("button", { name: "Start review" }).click();
  const snapshot = page.getByRole("complementary").filter({ hasText: "Snapshot" });
  await expect(snapshot.getByText("Under review")).toBeVisible();

  await page.getByRole("tab", { name: "Affordability" }).click();
  await page.getByRole("button", { name: "Run a new assessment" }).click();
  await expect(page.getByLabel("Version")).toContainText("v2");
  await expect(page.getByRole("table", { name: "Monthly affordability breakdown" })).toContainText(
    "Residual",
  );
  await expect(page.getByRole("table", { name: "Affordability rules" })).toContainText("Passed");

  await page.getByRole("tab", { name: "Decision" }).click();
  await page.getByLabel("Approve").check();
  await page
    .getByLabel("Rationale")
    .fill("Residual income comfortably covers the buffer; stable employment.");
  await page.getByRole("button", { name: "Submit recommendation" }).click();
  await expect(page.getByText("Recommends approval")).toBeVisible();
  await signOut(page);
});

test("DoD 6 and 7 · a credit analyst views the advisory score and its factors", async ({
  page,
}) => {
  await signIn(page, account("CREDIT_ANALYST"));
  await openWorkspaceTab(page, "Credit risk");
  await expect(
    page.getByText("Experimental model output — advisory only", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Probability of default")).toBeVisible();
  await expect(page.getByText(/^Band [A-E]$/).first()).toBeVisible();

  const factors = page.getByRole("table", { name: "All factor contributions" });
  await expect(factors.getByRole("row")).toHaveCount(18); // header + 17 features
  await expect(factors).toContainText("Residual income");
  await expect(page.getByRole("img", { name: /Factor contributions in log-odds/ })).toBeVisible();
  await expect(page.getByText("Simulated", { exact: true })).toBeVisible(); // bureau provider
  await expectAccessible(page);
});

test("DoD 8 · the analyst records the human lending decision", async ({ page }) => {
  await signIn(page, account("CREDIT_ANALYST"));
  await openWorkspaceTab(page, "Decision");
  await page.getByLabel("Approve").check();
  await page.getByLabel("Meets lending criteria").check();
  await page
    .getByLabel("Explanation (internal)")
    .fill("Affordable on every rule; the advisory score agrees.");
  await page.getByLabel(/treated the experimental model output as advisory/).check();
  await page.getByRole("button", { name: "Record decision" }).click();

  await expect(page.getByRole("heading", { name: "Decision" })).toBeVisible();
  await expect(page.getByText("Meets lending criteria")).toBeVisible();
  await expect(page.getByRole("list", { name: "Application progress" })).toContainText("Approved");
});

test("DoD 9 · the officer disburses the loan and records a repayment", async ({ page }) => {
  await signIn(page, account("LOAN_OFFICER"));
  await openWorkspaceTab(page, "Loan & repayments");
  await page.getByRole("button", { name: "Open loan and disburse (simulated)" }).click();
  await page.getByRole("link", { name: "Open loan account" }).click();
  // The loan page loads lazily; wait for its own heading, not the application's.
  const heading = page.getByRole("heading", { level: 1, name: /^LA-\d{6}$/ });
  await expect(heading).toBeVisible();
  loanAccount = (await heading.innerText()).trim();

  await expect(page.getByText("prepayment", { exact: false })).toBeVisible();
  await page.getByLabel("Amount").fill("1000.00");
  await page.getByRole("button", { name: "Record repayment" }).click();
  await expect(page.getByText("Payment recorded.")).toBeVisible();

  await page.getByRole("tab", { name: "Payments & charges" }).click();
  const transactions = page.getByRole("table", { name: "Transactions" });
  await expect(transactions).toContainText("Disbursement");
  await expect(transactions).toContainText("Repayment");
  await expect(transactions).toContainText("Prepayment"); // paid before the first due date

  await page.getByRole("tab", { name: "Schedule" }).click();
  await expect(page.getByRole("table", { name: "Schedule versions" })).toContainText(
    "Prepayment recast",
  );
});

test("DoD 9 · the applicant sees the approval, the loan and the payment", async ({ page }) => {
  await signIn(page, applicant);
  await page.goto(applicationPath);
  await expect(page.getByText("Your application was approved")).toBeVisible();
  await expect(
    page.getByText("Your application met the lending criteria", { exact: false }),
  ).toBeVisible();

  await page.getByRole("link", { name: "View your loan and make payments" }).click();
  await expect(page.getByRole("heading", { name: loanAccount })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay now" })).toBeVisible();
  await page.getByRole("tab", { name: "Payments & charges" }).click();
  await expect(page.getByRole("table", { name: "Transactions" })).toContainText("Repayment");
  await expectAccessible(page);
});

test("DoD 10 · staff view the portfolio analytics", async ({ page }) => {
  await signIn(page, account("CREDIT_ANALYST"));
  await page.getByRole("link", { name: "Portfolio" }).click();
  await expect(page.getByRole("heading", { name: "ZAR book" })).toBeVisible();
  for (const kpi of ["Approval rate", "Principal disbursed", "Arrears rate", "Collection rate"]) {
    await expect(page.getByText(kpi, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByRole("table", { name: "Arrears buckets" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Monthly trend" })).toBeVisible();
  await expectAccessible(page);
});
