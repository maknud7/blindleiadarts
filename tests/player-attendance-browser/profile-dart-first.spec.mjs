import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";

const base = "http://profile.invalid";
const markup = `<!doctype html><html lang="no"><head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/player/profile-v2.css">
<style>*{box-sizing:border-box}body{margin:0;font:16px system-ui;background:#f5f8fd;color:#173455}.stack{display:grid;gap:12px}.card{padding:14px;background:#fff;border:1px solid #dce5ef;border-radius:14px}.hidden{display:none!important}main{max-width:1050px;margin:0 auto;padding:12px}.section-head{display:flex;justify-content:space-between}.section-head h2{margin:0 0 10px}.eyebrow{font-size:12px}.muted{color:#678}button{min-height:44px;cursor:pointer}.stats-grid{display:grid;gap:8px}.stat-card{border-radius:10px}</style>
</head><body data-portal-active="profile"><main class="stack">
<section data-portal-section="profile" class="card stack"><div class="section-head"><div><p class="eyebrow">Konto</p><h2>Min profil</h2></div></div>
<form id="loginForm"></form><div id="authSummary"></div><button id="logoutButton"></button><div id="statusArea"></div></section>
<section id="profileStatsSection" data-portal-section="profile" class="card"><div class="section-head"><h2>Mine darttall</h2><a href="#statistics">Se all statistikk</a></div><div id="profileStatsCard"></div></section>
<section id="memberAccountSection" data-portal-section="profile" class="card"><div class="section-head"><div><p class="eyebrow">Medlemskap</p><h2>Medlemskap og kontingent</h2></div></div><div id="memberAccountCard"></div></section>
</main><script type="module" src="/player/member-account.js"></script></body></html>`;

for (const width of [360, 390, 1440]) {
  test("profile is dart-first, mobile-safe and billing is self-service at " + width, async ({ page }) => {
    const errors = [];
    let uploadedImage = null;
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => localStorage.setItem("bd:token", "test-token"));
    await page.route(base + "/**", async route => {
      const url = new URL(route.request().url());
      const pathname = url.pathname;
      if (pathname === "/") return route.fulfill({ contentType: "text/html", body: markup });
      if (pathname === "/player/member-account.js" || pathname === "/player/avatar-image.js")
        return route.fulfill({ contentType: "text/javascript", body: await fs.readFile("apps" + pathname, "utf8") });
      if (pathname === "/player/profile-v2.css")
        return route.fulfill({ contentType: "text/css", body: await fs.readFile("apps" + pathname, "utf8") });
      if (pathname === "/api/v1/me/profile")
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data: { profile: { player_id: 12, display_name: "Test Spiller", nickname: "The Dart", email: "test@example.org", avatar_url: null } } }) });
      if (pathname === "/api/v1/me/payments")
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data: {
          membership: { member_number: 42, monthly_amount: 200, latest_payment: { amount: 200, date: "2026-12-01" }, payments: [] },
          payment_options: { stripe_subscription: { active: true, status: "active", cancel_at_period_end: false }, stripe_portal_url: "https://billing.stripe.com/p/login/example" }
        } }) });
      if (pathname === "/api/v1/players/12/profile")
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data: {
          player: { id: 12, display_name: "Test Spiller" }, elo: { rating: 1150 },
          stats: { three_dart_average: 46.52, matches_played: 105, win_percentage: 53.2, highest_checkout: 121, visits_180: 2, visits_140_plus: 14 }
        } }) });
      if (pathname === "/api/v1/me/avatar" && route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        uploadedImage = body.image_data;
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data: { avatar_url: "/api/v1/players/12/avatar?v=abc", message: "Profilbildet er lagret." } }) });
      }
      return route.fulfill({ status: 404, body: "" });
    });
    await page.goto(base + "/");
    await expect(page.locator(".profile-stats-panel")).toBeVisible();
    expect(await page.locator("#profileStatsSection").evaluate(el => el.compareDocumentPosition(document.querySelector("#memberAccountSection")) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    await expect(page.locator(".profile-stats-panel")).toContainText("46.52");
    await expect(page.locator(".profile-membership-summary")).toContainText("200");
    await expect(page.getByRole("link", { name: "Administrer avtalen" })).toBeVisible();
    await expect(page.getByText("Stripe og Vipps har ulike roller")).toHaveCount(0);
    await page.locator(".profile-payment-manage > summary").click();
    await expect(page.getByRole("link", { name: "Stopp faste trekk" })).toHaveAttribute("href", /billing.stripe.com/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBeTruthy();

    if (width === 390) {
      const pngBase64 = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 64; canvas.height = 64; const ctx = canvas.getContext("2d"); ctx.fillStyle = "#2468aa"; ctx.fillRect(0, 0, 64, 64); return canvas.toDataURL("image/png").split(",")[1]; });
      const tinyPng = Buffer.from(pngBase64, "base64");
      await page.locator("#profileAvatarFile").setInputFiles({ name: "test.png", mimeType: "image/png", buffer: tinyPng });
      await expect(page.locator("#profileAvatarDialog")).toBeVisible();
      await page.getByRole("button", { name: "Lagre bilde" }).click();
      await expect.poll(() => uploadedImage).toMatch(/^data:image\/(webp|jpeg);base64,/);
      await expect(page.locator(".profile-v2-avatar img")).toHaveAttribute("src", /players\/12\/avatar/);
    }
    expect(errors).toEqual([]);
  });
}
