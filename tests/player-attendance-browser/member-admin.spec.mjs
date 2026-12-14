import { expect, test } from "@playwright/test";

const ADMIN_PAGE = "http://127.0.0.1:4191/admin/";
const pageHtml = '<!doctype html><html lang="no"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body data-portal-active="players"><select id="clubSelect"><option value="7">Sjøbua</option><option value="8">Testklubb</option></select><button id="refreshAllButton">Oppdater</button><section id="players" data-portal-section="players"><div id="memberRegistryStatus">Laster medlemsregister …</div></section></body></html>';

const member = (id, name, active = true) => ({
  member_id: id,
  member_name: name,
  membership: { is_active_member: active, member_number: String(id), paid_current: active },
  account: active ? { id: id + 1000, status: "active", email: "qa@example.invalid", access_level: "player", last_login_at: "2026-09-01 10:00:00", last_active_at: id === 11 ? "2026-12-12 18:30:00" : null, last_display_mode: id === 11 ? "pwa" : null, last_device_class: id === 11 ? "mobile" : null, usage_days_30: {pwa: 12, mobile_browser: 3, other_browser: 1, unknown: 2}, push_delivery: {dues_accepted:2,registration_accepted:3,dues_failed:1,registration_failed:0,unconfirmed:1} } : null,
  player: { display_name: name },
});

async function boot(page, { delayedFirstClub = false, firstClubFails = false } = {}) {
  const requests = [];
  const errors = [];
  let failure = firstClubFails;
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/admin/") {
      return route.fulfill({ status: 200, contentType: "text/html", body: pageHtml });
    }
    if (url.pathname === "/api/member-onboarding.php") {
      const club = url.searchParams.get("club_id");
      requests.push({ club, method: route.request().method() });
      if (route.request().method() !== "GET") {
        return route.fulfill({ status: 405, body: "Read-only UX test" });
      }
      if (club === "7" && delayedFirstClub) await new Promise((resolve) => setTimeout(resolve, 500));
      if (club === "7" && failure) {
        failure = false;
        return route.fulfill({ status: 503, contentType: "application/json",
          body: JSON.stringify({ ok: false, error: { message: "Simulert API-feil" } }) }).catch(() => {});
      }
      const items = club === "8" ? [member(22, "Britt Ny")] : [member(11, "Ada A"), member(12, "Bo Inaktiv", false)];
      return route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ ok: true, data: { items, pending_registrations: [], permissions: {} } }) }).catch(() => {});
    }
    return route.fulfill({ status: 404, body: "Not mocked" });
  });
  await page.goto(ADMIN_PAGE, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    localStorage.setItem("bd:token", "qa-member-readonly");
    localStorage.setItem("bd:selectedClubId", "7");
  });
  await page.addStyleTag({ path: "apps/admin/member-onboarding-admin.css" });
  await page.addStyleTag({ path: "apps/admin/admin-ux.css" });
  await page.addScriptTag({ path: "apps/admin/member-onboarding-admin.js" });
  return { requests, errors };
}

for (const width of [375, 768, 1440]) {
  test("Members summary and filters remain usable at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const { requests, errors } = await boot(page);
    await expect(page.locator("#memberAccessRows")).toContainText("Ada A");
    await expect(page.locator("#memberAccessSummary")).toBeVisible();
    await expect(page.locator("#memberAccessSummary button")).toHaveCount(4);
    const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    expect(noHorizontalOverflow).toBe(true);
    if (width <= 760) {
      const row = page.locator("#memberAccessRows tr[data-member-id]").first();
      await expect(row.locator('td[data-label="Handling"]')).toBeHidden();
      await row.click();
      await expect(row.locator('td[data-label="Handling"]')).toBeVisible();
      await expect(row).toHaveAttribute("aria-expanded", "true");
    }
    await expect(page.locator("#memberAccessRows")).not.toContainText("Bo Inaktiv");
    await page.locator('[data-member-filter="inactive"]').click();
    await expect(page.locator("#memberAccessRows")).toContainText("Bo Inaktiv");
    await page.locator("#memberSearch").fill("ingen treff");
    await expect(page.locator("#memberAccessRows")).toContainText("Ingen medlemmer passer filteret");
    await page.locator("#memberSearch").fill("");
    await expect(page.locator("#memberAccessRows")).toContainText("Bo Inaktiv");
    expect(errors).toEqual([]);
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
  });
}

test("Changing clubs while a read is pending never shows the previous club", async ({ page }) => {
  const { requests, errors } = await boot(page, { delayedFirstClub: true });
  await page.evaluate(() => {
    localStorage.setItem("bd:selectedClubId", "8");
    document.getElementById("clubSelect").value = "8";
    document.getElementById("clubSelect").dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator("#memberAccessRows")).toContainText("Britt Ny");
  await page.waitForTimeout(650);
  await expect(page.locator("#memberAccessRows")).not.toContainText("Ada A");
  await expect(page.locator("#memberAccessRows")).toContainText("Britt Ny");
  expect(requests.some((req) => req.club === "8")).toBe(true);
  expect(errors).toEqual([]);
});

test("Failed member list read shows a clear retry action without mutations", async ({ page }) => {
  const { requests, errors } = await boot(page, { firstClubFails: true });
  await expect(page.locator("#memberAccessRows")).toContainText("Simulert API-feil");
  await page.locator(".member-retry-load").click();
  await expect(page.locator("#memberAccessRows")).toContainText("Ada A");
  expect(requests.every(({ method }) => method === "GET")).toBe(true);
  expect(errors).toEqual([]);
});

test("Last active reflects the recorded activity timestamp, not the login or an unknown timestamp", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const { requests, errors } = await boot(page);
  const row = page.locator('#memberAccessRows tr[data-member-id="11"]');
  await expect(row).toContainText("Sist aktiv 12.12.2026");
  await expect(row).not.toContainText("01.09.2026");
  await expect(row).not.toContainText("Sist innlogget");
  await page.evaluate(() => {
    localStorage.setItem("bd:selectedClubId", "8");
    document.getElementById("clubSelect").value = "8";
    document.getElementById("clubSelect").dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator('#memberAccessRows tr[data-member-id="22"]')).toContainText("Sist aktiv —");
  expect(requests.every(({ method }) => method === "GET")).toBe(true);
  expect(errors).toEqual([]);
});

test("Member usage differentiates PWA and mobile browser without labelling historical unknown activity as browser", async ({ page }) => {
  await page.setViewportSize({width:1440,height:850});
  await boot(page);
  const row=page.locator('#memberAccessRows tr[data-member-id="11"]');
  await expect(row).toContainText("PWA på mobil");
  await row.getByText("Bruksdager siste 30 dager").click();
  await expect(row.getByText("PWA: 12",{exact:true})).toBeVisible();
  await expect(row.getByText("Mobilnettleser: 3",{exact:true})).toBeVisible();
  await expect(row.getByText("Ukjent: 2",{exact:true})).toBeVisible();
});

test("Member push audit distinguishes accepted and failed notifications",async({page})=>{await page.setViewportSize({width:1440,height:850});await boot(page);const row=page.locator('#memberAccessRows tr[data-member-id="11"]');await row.getByText("Pushvarsler (TEST): 5").click();await expect(row.getByText("Kontingent: 2 akseptert · 1 feilet")).toBeVisible();await expect(row.getByText("Påmelding: 3 akseptert · 0 feilet")).toBeVisible();await expect(row.getByText("Uavklart: 1")).toBeVisible();});
