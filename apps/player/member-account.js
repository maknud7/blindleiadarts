const API_ROOT = "../api/v1";
const root = document.getElementById("memberAccountCard");
const statsRoot = document.getElementById("profileStatsCard");
const accountSection = document.getElementById("memberAccountSection");
const refreshButton = document.getElementById("refreshButton");
const loginForm = document.getElementById("loginForm");
const authSummary = document.getElementById("authSummary");
const logoutButton = document.getElementById("logoutButton");
const statusArea = document.getElementById("statusArea");
const profileSection = loginForm?.closest('[data-portal-section="profile"]') || null;

let lastToken = null;
let loading = false;
let currentProfile = null;
let profileFingerprint = "";
let accountHtml = "";
let preparedAvatar = null;

function token() { return localStorage.getItem("bd:token") || ""; }
function esc(value) { return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;"); }
function money(value) { const n = Number(value); return Number.isFinite(n) ? new Intl.NumberFormat("nb-NO", { style: "currency", currency: "NOK", maximumFractionDigits: 0 }).format(n) : "—"; }
function number(value, digits = 0) { const n = Number(value || 0); return Number.isFinite(n) ? n.toFixed(digits) : "—"; }
function date(value) {
  if (!value) return "—";
  const d = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? String(value) : new Intl.DateTimeFormat("nb-NO", { day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}
function initials(name) {
  return String(name || "Spiller").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "BD";
}
function safeUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : null;
  } catch { return null; }
}

async function api(path, options = {}) {
  const currentToken = token();
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (currentToken) headers.Authorization = `Bearer ${currentToken}`;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`${API_ROOT}${path}`, {
      cache: "no-store",
      method: options.method || "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) {
      const error = new Error(payload?.error?.message || `Forespørselen feilet (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return payload.data || {};
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Hentingen tok for lang tid. Trykk Oppdater for å prøve igjen.");
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

function ensureProfileRoot() {
  if (!profileSection) return null;
  let node = document.getElementById("profileSelfService");
  if (node) return node;
  node = document.createElement("div");
  node.id = "profileSelfService";
  node.className = "hidden";
  const head = profileSection.querySelector(".section-head");
  if (head) head.insertAdjacentElement("afterend", node);
  else profileSection.prepend(node);
  return node;
}

function setAuthenticated(authenticated) {
  document.body.classList.toggle("profile-authenticated", authenticated);
  const selfService = ensureProfileRoot();
  selfService?.classList.toggle("hidden", !authenticated);
  logoutButton?.classList.add("hidden");
  if (!authenticated) {
    currentProfile = null;
    profileFingerprint = "";
    if (!new URLSearchParams(window.location.search).has("reset_token")) loginForm?.classList.remove("hidden");
  } else {
    loginForm?.classList.add("hidden");
    authSummary?.classList.add("hidden");
    statusArea?.classList.add("hidden");
    document.getElementById("passwordResetPanel")?.classList.add("hidden");
  }
}

function profileHero(profile) {
  const avatar = safeUrl(profile.avatar_url);
  const nickname = String(profile.nickname || "").trim();
  return `
    <div class="profile-v2-hero">
      <div class="profile-v2-avatar-wrap">
        <div class="profile-v2-avatar">${avatar ? `<img src="${esc(avatar)}" alt="Profilbilde">` : esc(initials(profile.display_name))}</div>
        <div class="profile-v2-avatar-buttons"><button type="button" class="profile-v2-avatar-change" data-avatar-change>${avatar ? "Endre bilde" : "Legg til bilde"}</button>${avatar ? '<button type="button" class="profile-v2-avatar-change" data-avatar-remove-out>Fjern</button>' : ""}</div>
      </div>
      <div class="profile-v2-identity">
        <h3>${esc(profile.display_name || "Min profil")}</h3>
        ${nickname ? `<span class="profile-v2-nickname">«${esc(nickname)}»</span>` : `<span class="profile-v2-nickname">Legg til kallenavn</span>`}
        <span class="profile-v2-email">${esc(profile.email || "")}</span>
      </div>
      <div class="profile-v2-identity-actions">
        <button type="button" data-profile-edit>Rediger profil</button>
        <button type="button" class="ghost" data-profile-password>Endre passord</button>
      </div>
    </div>`;
}

function renderProfile(profile) {
  currentProfile = profile;
  const node = ensureProfileRoot();
  if (!node) return;
  node.innerHTML = `
    ${profileHero(profile)}
    <details id="profileEditPanel" class="profile-v2-panel">
      <summary>Navn og kallenavn</summary>
      <div class="profile-v2-panel-body">
        <form id="profileEditForm" class="profile-v2-form">
          <label class="profile-v2-field"><span>Navn i dartplattformen</span><input id="profileDisplayName" maxlength="150" autocomplete="name" value="${esc(profile.display_name || "")}" required></label>
          <label class="profile-v2-field"><span>Kallenavn <em class="muted">(valgfritt)</em></span><input id="profileNickname" maxlength="120" value="${esc(profile.nickname || "")}" placeholder="F.eks. The Iceman"></label>
          <p class="profile-v2-help">Navnet brukes i kamper, tabeller og statistikk. Kallenavnet er et tillegg og kan endres når som helst.</p>
          <div class="profile-v2-form-actions"><button type="submit">Lagre profil</button></div>
          <div id="profileEditMessage" class="profile-v2-message hidden"></div>
        </form>
      </div>
    </details>
    <details id="profilePasswordPanel" class="profile-v2-panel">
      <summary>Passord og sikkerhet</summary>
      <div class="profile-v2-panel-body">
        <form id="profilePasswordForm" class="profile-v2-form">
          <label class="profile-v2-field"><span>Nåværende passord</span><input id="profileCurrentPassword" type="password" autocomplete="current-password" required></label>
          <label class="profile-v2-field"><span>Nytt passord</span><input id="profileNewPassword" type="password" autocomplete="new-password" minlength="8" required></label>
          <label class="profile-v2-field"><span>Gjenta nytt passord</span><input id="profileRepeatPassword" type="password" autocomplete="new-password" minlength="8" required></label>
          <p class="profile-v2-help">Minst 8 tegn. Når passordet endres, logges andre aktive innlogginger ut.</p>
          <div class="profile-v2-form-actions"><button type="submit">Endre passord</button></div>
          <div id="profilePasswordMessage" class="profile-v2-message hidden"></div>
        </form>
      </div>
    </details>
    ${(location.hostname.startsWith("test.") || location.hostname==="blindleiadarts.ingenting.org") ? '<details id="profilePushPanel" class="profile-v2-panel"><summary>Varslinger <span class="push-summary-hint">Betaling og påmelding</span></summary><div class="profile-v2-panel-body" id="profilePushSettings"></div></details>' : ""}`;

  if(node.querySelector("#profilePushPanel")) import("./push-preferences.js?v=20261229-runtime-01").then(m=>m.mountPushSettings(node.querySelector("#profilePushPanel"), profile.player_id || profile.id || "")).catch(()=>{const el=node.querySelector("#profilePushSettings");if(el)el.textContent="Varslingsinnstillingene kunne ikke lastes.";});
  const avatar = safeUrl(profile.avatar_url);
  node.insertAdjacentHTML("beforeend", `
    <input id="profileAvatarFile" type="file" accept="image/*" class="hidden" aria-label="Velg profilbilde">
    <div id="profileAvatarMessage" class="profile-v2-message hidden" role="status"></div>
    <dialog id="profileAvatarDialog" class="profile-avatar-dialog" aria-labelledby="avatarDialogHeading">
      <h3 id="avatarDialogHeading">Slik vises profilbildet</h3>
      <p>Bildet vises på spillerprofilen, ved kampstart på kiosk og under finaler på LIVE. Det beskjæres til 512 × 512 piksler, og originalen lagres ikke.</p>
      <img id="profileAvatarPreview" alt="Forhåndsvisning av profilbilde">
      <div id="profileAvatarDialogMessage" class="profile-v2-message hidden" role="status"></div>
      <div class="profile-avatar-dialog-actions">
        ${avatar ? '<button type="button" class="ghost" data-avatar-remove>Fjern bilde</button>' : ""}
        <button type="button" class="ghost" data-avatar-cancel>Avbryt</button>
        <button type="button" data-avatar-save>Lagre bilde</button>
      </div>
    </dialog>`);
  node.querySelector("[data-avatar-change]")?.addEventListener("click", () => node.querySelector("#profileAvatarFile")?.click());
  node.querySelector("#profileAvatarFile")?.addEventListener("change", prepareAvatar);
  node.querySelector("[data-avatar-cancel]")?.addEventListener("click", () => node.querySelector("#profileAvatarDialog")?.close());
  node.querySelector("[data-avatar-save]")?.addEventListener("click", saveAvatar);
  node.querySelector("[data-avatar-remove]")?.addEventListener("click", removeAvatar);
  node.querySelector("[data-avatar-remove-out]")?.addEventListener("click", removeAvatar);
  node.querySelector("#profileAvatarDialog")?.addEventListener("close", () => { preparedAvatar = null; });
  node.querySelector("[data-profile-edit]")?.addEventListener("click", () => openPanel("profileEditPanel"));
  node.querySelector("[data-profile-password]")?.addEventListener("click", () => openPanel("profilePasswordPanel"));
  node.querySelector("#profileEditForm")?.addEventListener("submit", saveProfile);
  node.querySelector("#profilePasswordForm")?.addEventListener("submit", changePassword);
}


async function prepareAvatar(event) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = "";
  if (!file) return;
  try {
    const { normalizeAvatar } = await import("./avatar-image.js?v=20261221-profile-dart-first-01");
    preparedAvatar = await normalizeAvatar(file);
    const dialog = document.getElementById("profileAvatarDialog");
    const preview = document.getElementById("profileAvatarPreview");
    if (!dialog || !preview) throw new Error("Forhåndsvisningen er ikke tilgjengelig.");
    preview.src = preparedAvatar;
    document.getElementById("profileAvatarDialogMessage")?.classList.add("hidden");
    dialog.showModal();
  } catch (error) {
    preparedAvatar = null;
    setMessage("profileAvatarMessage", error.message || "Kunne ikke behandle bildet.", "error");
  }
}

async function removeAvatar() {
  if (!window.confirm("Vil du fjerne profilbildet?")) return;
  const button = document.querySelector("[data-avatar-remove-out]") || document.querySelector("[data-avatar-remove]");
  if (button) button.disabled = true;
  try {
    await api("/me/avatar", { method: "DELETE" });
    document.getElementById("profileAvatarDialog")?.close();
    profileFingerprint = "";
    renderProfileIfChanged({ ...currentProfile, avatar_url: null });
    setMessage("profileAvatarMessage", "Profilbildet er fjernet.", "success");
    window.dispatchEvent(new CustomEvent("bd:player-avatar-updated", {
      detail: { player_id: currentProfile?.player_id, avatar_url: null },
    }));
  } catch (error) {
    setMessage("profileAvatarDialogMessage", error.message || "Kunne ikke fjerne bildet.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function saveAvatar() {
  if (!preparedAvatar) return;
  const button = document.querySelector("[data-avatar-save]");
  if (button) button.disabled = true;
  try {
    const data = await api("/me/avatar", { method: "POST", body: { image_data: preparedAvatar } });
    document.getElementById("profileAvatarDialog")?.close();
    const nextProfile = { ...currentProfile, avatar_url: data.avatar_url };
    profileFingerprint = "";
    renderProfileIfChanged(nextProfile);
    setMessage("profileAvatarMessage", data.message || "Profilbildet er lagret.", "success");
    window.dispatchEvent(new CustomEvent("bd:player-avatar-updated", {
      detail: { player_id: currentProfile?.player_id, avatar_url: data.avatar_url },
    }));
  } catch (error) {
    setMessage("profileAvatarDialogMessage", error.message || "Kunne ikke lagre bildet.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function openPanel(id) {
  const panel = document.getElementById(id);
  if (!(panel instanceof HTMLDetailsElement)) return;
  panel.open = true;
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function setMessage(id, text, tone = "info") {
  const node = document.getElementById(id);
  if (!node) return;
  node.textContent = text;
  node.className = `profile-v2-message ${tone}`;
}

async function saveProfile(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button[type='submit']");
  if (button) button.disabled = true;
  try {
    const data = await api("/me/profile", {
      method: "PATCH",
      body: {
        display_name: document.getElementById("profileDisplayName")?.value.trim() || "",
        nickname: document.getElementById("profileNickname")?.value.trim() || "",
      },
    });
    setMessage("profileEditMessage", data.message || "Profilen er oppdatert.", "success");
    if (data.profile) {
      profileFingerprint = "";
      window.setTimeout(() => renderProfileIfChanged(data.profile), 250);
    }
  } catch (error) {
    setMessage("profileEditMessage", error.message || "Kunne ikke lagre profilen.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function changePassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const currentPassword = document.getElementById("profileCurrentPassword")?.value || "";
  const newPassword = document.getElementById("profileNewPassword")?.value || "";
  const repeatPassword = document.getElementById("profileRepeatPassword")?.value || "";
  if (newPassword !== repeatPassword) {
    setMessage("profilePasswordMessage", "De nye passordene er ikke like.", "error");
    return;
  }
  const button = form.querySelector("button[type='submit']");
  if (button) button.disabled = true;
  try {
    const data = await api("/me/password", {
      method: "POST",
      body: { current_password: currentPassword, new_password: newPassword },
    });
    form.reset();
    setMessage("profilePasswordMessage", data.message || "Passordet er endret.", "success");
  } catch (error) {
    setMessage("profilePasswordMessage", error.message || "Kunne ikke endre passordet.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function renderProfileIfChanged(profile) {
  const next = JSON.stringify({
    display_name: profile?.display_name || "",
    nickname: profile?.nickname || "",
    email: profile?.email || "",
    avatar_url: profile?.avatar_url || "",
    player_id: String(profile?.player_id || ""),
  });
  if (next === profileFingerprint) return;
  profileFingerprint = next;
  renderProfile(profile);
}

function stripeStatus(subscription) {
  if (!subscription) return null;
  if (subscription.cancel_at_period_end && subscription.active) return { label: "Aktiv · avsluttes", tone: "warning" };
  if (subscription.active) return { label: "Aktiv", tone: "good" };
  if (subscription.status === "past_due" || subscription.status === "unpaid") return { label: "Betaling krever oppfølging", tone: "warning" };
  if (subscription.status === "canceled" || subscription.ended_at) return { label: "Avsluttet", tone: "neutral" };
  return { label: subscription.status || "Ukjent", tone: "neutral" };
}


function renderPaymentOptions(options = {}) {
  const stripeStartUrl = safeUrl(options.stripe_start_url);
  const stripePortalUrl = safeUrl(options.stripe_portal_url);
  const subscription = options.stripe_subscription || null;
  const stripeState = stripeStatus(subscription);
  const vippsUrl = safeUrl(options.vipps_one_time_url);
  const vippsNumber = String(options.vipps_number || "").trim();
  const contact = String(options.payment_contact || "").trim();

  let stripeAction = '<p class="profile-v2-help">Betalingsløsningen er ikke tilgjengelig akkurat nå.</p>';
  if (subscription?.active) {
    if (subscription.cancel_at_period_end) {
      stripeAction = '<p class="profile-v2-help">Avtalen er satt til å avsluttes. Det opprettes ikke nye trekk etter at perioden er over.</p>';
    } else if (stripePortalUrl) {
      stripeAction = `<div class="profile-payment-actions">
        <a class="profile-payment-link secondary" href="${esc(stripePortalUrl)}" target="_blank" rel="noopener noreferrer">Endre betalingskort</a>
        <a class="profile-payment-link danger" href="${esc(stripePortalUrl)}" target="_blank" rel="noopener noreferrer">Stopp faste trekk</a>
      </div><p class="profile-v2-help">Du bekrefter endringene hos Stripe. Medlemskontoen og dartstatistikken beholdes.</p>`;
    } else {
      stripeAction = stripeStartUrl
        ? `<a class="profile-payment-link secondary" href="${esc(stripeStartUrl)}" target="_blank" rel="noopener noreferrer">Åpne klubbens betalingsside</a><p class="profile-v2-help">Du kan administrere eller avslutte avtalen fra betalingssidens Stripe-lenke.</p>`
        : `<p class="profile-v2-help">${contact ? `Kontakt ${esc(contact)}` : "Kontakt klubben"} for å stoppe trekkene.</p>`;
    }
  } else if (stripeStartUrl) {
    stripeAction = `<a class="profile-payment-link" href="${esc(stripeStartUrl)}" target="_blank" rel="noopener noreferrer">Start fast betaling</a>`;
  }

  const vippsAction = vippsUrl
    ? `<a class="profile-payment-link secondary" href="${esc(vippsUrl)}" target="_blank" rel="noopener noreferrer">Betal én gang med Vipps</a>`
    : `<span class="profile-vipps-number">Vipps ${esc(vippsNumber)}</span>`;

  return `<div class="profile-payment-options">
      <article class="profile-payment-option">
        <div class="profile-payment-option-head"><div><h4>Fast månedlig betaling</h4><p>Betales automatisk hver måned via Stripe.</p></div>
        ${stripeState ? `<span class="profile-payment-status ${esc(stripeState.tone)}">${esc(stripeState.label)}</span>` : ""}</div>
        ${stripeAction}
      </article>
      ${vippsUrl || vippsNumber ? `<article class="profile-payment-option">
        <div><h4>Betal én gang med Vipps</h4><p>For deg som ikke ønsker fast trekk.</p></div>
        ${vippsAction}
      </article>` : ""}
    </div>`;
}


function renderPaymentHistory(payments = []) {
  if (!payments.length) return `<div class="profile-payment-history"><div class="profile-v2-panel-body"><p class="muted">Ingen betalinger er registrert ennå.</p></div></div>`;
  return `
    <details class="profile-payment-history">
      <summary>Alle betalinger (${payments.length})</summary>
      <div class="profile-payment-list">
        ${payments.map((payment) => `
          <div class="profile-payment-row">
            <div><strong>${esc(payment.period || "Kontingent")}</strong><small>${date(payment.date)}${payment.source ? ` · ${esc(payment.source)}` : ""}</small></div>
            <span class="profile-payment-amount">${money(payment.amount)}</span>
          </div>`).join("")}
      </div>
    </details>`;
}


function renderMembership(data) {
  const membership = data?.membership || null;
  const options = data?.payment_options || {};
  if (!membership) {
    return `<div class="profile-membership-summary"><strong>Medlemskap</strong><p class="muted">Ingen medlemskobling er registrert på kontoen.</p></div>`;
  }
  const latest = membership.latest_payment || null;
  const subscription = options.stripe_subscription;
  const recurring = stripeStatus(subscription);
  const portalUrl = safeUrl(options.stripe_portal_url);
  const monthly = money(membership.monthly_amount);
  return `<div class="profile-payment-stack">
    <section class="profile-membership-summary">
      <div class="profile-membership-head">
        <div>
          <small class="profile-membership-kicker">Medlemsnr. ${Number(membership.member_number || 0) || "—"}</small>
          <strong>${monthly} <small>/ måned</small></strong>
          <p class="muted">${recurring ? (subscription.cancel_at_period_end ? "Fast trekk avsluttes" : "Fast betaling hos Stripe") : "Medlemskontingent"}</p>
        </div>
        ${recurring ? `<span class="profile-payment-status ${esc(recurring.tone)}">${esc(recurring.label)}</span>` : ""}
      </div>
      <div class="profile-membership-foot">
        <span>Sist betalt: ${latest ? `${date(latest.date)} · ${money(latest.amount)}` : "Ingen betaling registrert"}</span>
        ${subscription?.active && !subscription.cancel_at_period_end && portalUrl
          ? `<a class="profile-payment-link secondary" href="${esc(portalUrl)}" target="_blank" rel="noopener noreferrer">Administrer avtalen</a>`
          : ""}
      </div>
    </section>
    <details class="profile-payment-manage">
      <summary>Betaling og betalingshistorikk</summary>
      <div class="profile-payment-manage-body">
        ${renderPaymentOptions(options)}
        ${renderPaymentHistory(membership.payments || [])}
      </div>
    </details>
  </div>`;
}



function renderStats(profileData) {
  if (!profileData?.player) {
    return '<p class="muted">Ingen spillerstatistikk er tilgjengelig for denne kontoen ennå.</p>';
  }
  const stats = profileData.stats || {};
  const elo = profileData.elo || {};
  const played = Number(stats.matches_played || 0);
  const average = stats.three_dart_average ?? stats.recorded_average ?? stats.visit_average ?? 0;
  const metrics = [
    ["3-pilsnitt", number(average, 2), "primary"],
    ["ELO", number(elo.rating ?? 1000, 1), "primary"],
    ["Kamper", String(played), "primary"],
    ["Seiersprosent", played ? `${number(stats.win_percentage ?? 0, 1)} %` : "—", "primary"],
    ["Høy checkout", String(Number(stats.highest_checkout || 0)), ""],
    ["Checkout %", stats.checkout_percentage == null ? "—" : `${number(stats.checkout_percentage, 1)} %`, ""],
    ["180", String(Number(stats.visits_180 || 0)), ""],
    ["140+", String(Number(stats.visits_140_plus || 0)), ""],
  ];
  return `<div class="profile-stats-panel"><div class="stats-grid">
    ${metrics.map(([label, value, prominence]) => `<div class="stat-card ${prominence}"><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`).join("")}
  </div></div>`;
}


function tuneHeadings() {
  const eyebrow = accountSection?.querySelector(".section-head .eyebrow");
  const title = accountSection?.querySelector(".section-head h2");
  if (eyebrow) eyebrow.textContent = "Medlemskap";
  if (title) title.textContent = "Medlemskap og kontingent";
}

async function load(force = false) {
  if (!root || loading) return;
  const currentToken = token();
  if (!currentToken) {
    if (lastToken !== null || root.dataset.profileLoaded !== "anonymous") {
      lastToken = null;
      accountHtml = "";
      root.dataset.profileLoaded = "anonymous";
      setAuthenticated(false);
      root.innerHTML = `<p class="muted">Logg inn for å se medlemskap og betalinger.</p>`;
      if (statsRoot) statsRoot.innerHTML = `<p class="muted">Logg inn for å se dine darttall.</p>`;
    }
    return;
  }
  if (!force && currentToken === lastToken) return;

  loading = true;
  tuneHeadings();
  const firstLoad = root.dataset.profileLoaded !== "ready" || lastToken !== currentToken;
  if (firstLoad) {
    root.innerHTML = `<p class="muted">Henter medlemskap og betalinger …</p>`;
    if (statsRoot) statsRoot.innerHTML = `<p class="muted">Henter dartstatistikk …</p>`;
  }
  root.setAttribute("aria-busy", "true");

  try {
    const profileResponse = await api("/me/profile");
    const profile = profileResponse.profile || null;
    if (!profile) throw new Error("Spillerprofilen kunne ikke lastes.");
    setAuthenticated(true);
    renderProfileIfChanged(profile);

    const [paymentsResult, playerStatsResult] = await Promise.allSettled([
      api("/me/payments"),
      profile.player_id ? api(`/players/${encodeURIComponent(String(profile.player_id))}/profile`) : Promise.resolve(null),
    ]);
    if (statsRoot) {
      statsRoot.innerHTML = playerStatsResult.status === "fulfilled"
        ? renderStats(playerStatsResult.value)
        : `<p class="muted">Kunne ikke hente dartstatistikken akkurat nå.</p>`;
    }
    if (paymentsResult.status === "rejected") throw paymentsResult.reason;
    const nextHtml = renderMembership(paymentsResult.value);
    if (nextHtml !== accountHtml) {
      root.innerHTML = nextHtml;
      accountHtml = nextHtml;
    }
    root.dataset.profileLoaded = "ready";
    lastToken = currentToken;
  } catch (error) {
    if (Number(error?.status || 0) === 401) {
      lastToken = null;
      accountHtml = "";
      setAuthenticated(false);
      root.dataset.profileLoaded = "anonymous";
      root.innerHTML = `<p class="muted">Innloggingen er utløpt. Logg inn på nytt.</p>`;
      if (statsRoot) statsRoot.innerHTML = `<p class="muted">Logg inn for å se dine darttall.</p>`;
    } else if (firstLoad) {
      root.innerHTML = `<div class="mini-card"><strong>Kunne ikke laste Min profil</strong><p class="muted">${esc(error.message)}</p></div>`;
    } else {
      console.warn("Silent profile refresh failed", error);
    }
  } finally {
    root.removeAttribute("aria-busy");
    loading = false;
  }
}

function profileActive() {
  return document.body.dataset.portalActive === "profile" || window.location.hash === "#profile";
}

refreshButton?.addEventListener("click", () => {
  if (profileActive()) window.setTimeout(() => load(true), 50);
});
loginForm?.addEventListener("submit", () => window.setTimeout(() => load(true), 700));
window.addEventListener("storage", () => {
  if (profileActive()) load(true);
});
window.addEventListener("bd:player-state-changed", () => {
  if (profileActive()) load(true);
});
window.addEventListener("bd:portal-view", (event) => {
  if (event.detail?.target === "profile") load(true);
});
window.setInterval(() => {
  if (!document.hidden && profileActive()) load(false);
}, 60000);
load(true);
