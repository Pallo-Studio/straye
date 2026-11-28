import { mkdirSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { authFile, cacheDir, email, password } from "./config";

// Signs the seeded admin in once and keeps the session (Better Auth's cross-domain cookies live in localStorage) for
// the tests that need it. Setup, not a measurement: this project may retry.

setup("sign in as the seeded admin", async ({ page }) => {
  await page.goto("/sign-in");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in with email" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/, { timeout: 30_000 });
  mkdirSync(cacheDir, { recursive: true });
  await page.context().storageState({ path: authFile });
});
