import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const base = "http://127.0.0.1:4199";
const source = await fs.readFile(path.join(root, "apps/player/index.html"), "utf8");
// Load the actual HTML and styles first, deliberately delaying the deferred module.
const html = source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
const checkedIn = { tournament_id: 12, tournament_name: "Testturnering", registration_status: "checked_in", break: null, match: null };
const apiBody = context => JSON.stringify({ ok: true, data: { context } });

for (const initial of ["none", "error", "checked-in"]) {
  test("player pause is hidden during loading and only shown for confirmed check-in: " + initial, async ({page}) => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let requests = 0;
    let response = initial === "checked-in" ? checkedIn : null;
    let fail = initial === "error";
    await page.addInitScript(() => localStorage.setItem("bd:token", "test-account"));
    await page.route("**/*", async route => {
      const u = new URL(route.request().url());
      if (u.pathname === "/player/") return route.fulfill({ contentType: "text/html", body: html });
      if (u.pathname.endsWith("/me/break-context")) {
        const first = ++requests === 1;
        if (first) await gate;
        return route.fulfill({ status: fail ? 503 : 200, contentType: "application/json", body: fail ? '{"ok":false}' : apiBody(response) });
      }
      const file = u.pathname.startsWith("/player/") ? "apps" + u.pathname : u.pathname.startsWith("/packages/") ? u.pathname.slice(1) : "";
      if (file) {
        const bytes = await fs.readFile(path.join(root, file)).catch(() => null);
        if (bytes) return route.fulfill({ contentType: file.endsWith(".css") ? "text/css" : "text/javascript", body: bytes });
      }
      return route.fulfill({ status: 404, body: "" });
    });
    try {
      await page.goto(base + "/player/", { waitUntil: "domcontentloaded" });
      const section = page.locator("#playerBreakSection");
      const card = page.locator("#playerBreakCard");
      await expect(section).toBeAttached();
      await expect(section).toBeHidden();
      await expect(card).toBeEmpty();
      await page.addScriptTag({ type: "module", url: base + "/player/player-breaks.js" });
      await page.addScriptTag({ type: "module", url: base + "/player/player-break-now.js" });
      await expect.poll(() => requests).toBeGreaterThan(0);
      await expect(section).toBeHidden();
      await expect(card).toBeEmpty();
      const finished = page.waitForResponse(r => r.url().endsWith("/me/break-context"));
      release();
      await finished;
      if (initial === "checked-in") {
        await expect(section).toBeVisible();
        await expect(card.getByRole("button", { name: "Ta 7 min pause", exact: true })).toBeVisible();
        // Sign-out immediately removes confirmed context, including the mirrored action.
        await page.evaluate(() => {
          localStorage.removeItem("bd:token");
          window.dispatchEvent(new Event("bd:player-data"));
        });
        await expect(section).toBeHidden();
        await expect(card).toBeEmpty();
      } else {
        await expect(section).toBeHidden();
        await expect(card).toBeEmpty();
        fail = false;
        response = checkedIn;
        await page.evaluate(() => window.dispatchEvent(new CustomEvent("bd:portal-view", { detail: { target: "home" } })));
        await expect(section).toBeVisible();
        await expect(card.getByRole("button", { name: "Ta 7 min pause", exact: true })).toBeVisible();
        response = null;
        await page.evaluate(() => window.dispatchEvent(new CustomEvent("bd:portal-view", { detail: { target: "home" } })));
        await expect(section).toBeHidden();
        await expect(card).toBeEmpty();
      }
      await expect(page.getByText("Ingen aktiv turnering der du er checket inn akkurat nå.")).toHaveCount(0);
    } finally { release(); }
  });
}
