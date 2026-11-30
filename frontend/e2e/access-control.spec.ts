/** Sessions, role separation and the security headers, as a browser experiences them. */
import { account, expect, expectAccessible, signIn, signOut, test } from "./support";

test("a visitor who isn't signed in is sent to sign in and back", async ({ page }) => {
  await page.goto("/office/portfolio");
  await expect(page).toHaveURL(/\/login\?next=%2Foffice%2Fportfolio/);
  await expectAccessible(page);
  await signIn(page, account("CREDIT_ANALYST"), { here: true });
  await expect(page).toHaveURL(/\/office\/portfolio$/);
});

test("the session survives a reload but not a sign-out", async ({ page }) => {
  await signIn(page, account("LOAN_OFFICER"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Work queue" })).toBeVisible();
  await signOut(page);
  await page.goto("/office");
  await expect(page).toHaveURL(/\/login/);
});

test("applicants never reach the back office", async ({ page }) => {
  await signIn(page, account("APPLICANT"));
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto("/office/portfolio");
  await expect(page).toHaveURL(/\/portal$/);
});

test("staff only see, and can only use, what their role allows", async ({ page }) => {
  await signIn(page, account("LOAN_OFFICER"));
  const nav = page.getByRole("navigation", { name: "Back office" });
  await expect(nav.getByRole("link", { name: "Work queue" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Users" })).toHaveCount(0);
  // Typing the address doesn't help: the API refuses and the page says so.
  await page.goto("/office/admin/users");
  await expect(page.getByText("You don't have permission to do that.")).toBeVisible();
});

test("pages and API responses carry the security headers", async ({ page, request }) => {
  const response = await page.goto("/login");
  const headers = response!.headers();
  expect(headers["content-security-policy"]).toContain("script-src 'self'");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");

  const api = await request.get("/api/v1/auth/me");
  expect(api.status()).toBe(401);
  expect(api.headers()["content-type"]).toContain("application/problem+json");
  expect(api.headers()["cache-control"]).toBe("no-store");
  expect(api.headers()["content-security-policy"]).toContain("default-src 'none'");
});
