import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext } from "@playwright/test";
import { baseURL, cacheDir, email, password } from "./config";

// The signed-in session the agents-* perf scripts share: signed in once and kept in perf/.cache, since sign-ins are
// rate limited and a run of several scripts back to back would hit the limit.

const file = join(cacheDir, "agents-session.json");
type State = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** A context signed in as the seeded admin, and its session for more contexts. */
export async function signedIn(
  browser: Browser,
  options: Parameters<Browser["newContext"]>[0] = {},
): Promise<{ context: BrowserContext; auth: State }> {
  if (existsSync(file)) {
    const auth = JSON.parse(readFileSync(file, "utf8")) as State;
    const context = await browser.newContext({ ...options, storageState: auth });
    const page = await context.newPage();
    await page.goto(`${baseURL}/files`);
    await page.waitForTimeout(3000);
    const signedOut = new URL(page.url()).pathname.startsWith("/sign-in");
    await page.close();
    if (!signedOut) return { context, auth };
    await context.close();
  }
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${baseURL}/sign-in`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in with email" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), { timeout: 60_000 });
  await page.close();
  const auth = await context.storageState();
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(file, JSON.stringify(auth));
  return { context, auth };
}
