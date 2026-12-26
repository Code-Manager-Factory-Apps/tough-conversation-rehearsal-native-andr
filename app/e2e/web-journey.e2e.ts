import { expect, test } from "@playwright/test";

test("standalone web practice works without native globals or network services", async ({ page }) => {
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== "http://127.0.0.1:4173") externalRequests.push(request.url());
  });
  await page.addInitScript(() => {
    // Deliberately do not install __TAURI_INTERNALS__; standalone web is the target.
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto("/");
  expect(await page.evaluate(() => "__TAURI_INTERNALS__" in window)).toBe(false);
  await expect(page.getByRole("heading", { name: /what do you want to say/i })).toBeVisible();
  await expect(page.getByText(/isn’t a real person or live AI/i)).toBeVisible();

  await page.getByRole("button", { name: /start a practice conversation/i }).click();
  await expect(page.getByRole("heading", { name: /practice conversation/i })).toBeVisible();
  const reply = page.getByRole("textbox", { name: /your reply/i });
  for (let turn = 0; turn < 8; turn += 1) {
    await reply.fill(`For this practice turn ${turn + 1}, I would like to make a clear request and understand your concern.`);
    await page.getByRole("button", { name: /send reply/i }).click();
    await expect(page.locator(".message-user")).toHaveCount(turn + 1);
    await expect(page.locator(".message-other")).toHaveCount(turn + 1);
  }
  await expect(page.getByText(/practice turn 8/i)).toBeVisible();
  expect(externalRequests).toEqual([]);
  expect(await page.evaluate(() => "__TAURI_INTERNALS__" in window)).toBe(false);
  expect(await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("talk-it-through.")))).toBe(true);
});
