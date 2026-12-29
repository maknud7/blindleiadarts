// Tournament-only visual enhancements. This chain used to be imported by the
// global mobile consolidation module, which made every player page pay the cost.
await import("./remove-checkout-percentage.js?v=20260830-1835");
await import("./tournament-sidebar-nav-failsafe.js?v=20260831-1055");
await import("./tournament-discovery-ux.js?v=20261229-tournament-link-v2");
// Same versioned URL as the direct-link loader; the module evaluates once.
await import("./tournament-calendar-polish.js?v=20261111-personal-calendar-01");
await import("./tournament-prestart-detail.js?v=20261218-phase-gate-01");
await import("./tournament-groups-detail.js?v=20261218-phase-gate-01");
await import("./shared-match-card-adapter.js?v=20261213-match-card-first9-01");
await import("./tournament-compact-match-links.js?v=20260831-1012");
await import("./tournament-inline-admin.js?v=20261104-leader-shortcut-01");
await import("./tournament-finished-participants-polish.js?v=20260829-2326");
await import("./tournament-detail-desktop-ux.js?v=20260831-1040");

