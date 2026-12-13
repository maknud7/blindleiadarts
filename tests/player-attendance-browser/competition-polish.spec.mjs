import { expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const read=p=>fs.readFile(path.join(root,p),"utf8");
const styles=await Promise.all(["styles.css","player-ux.css","player-design-system.css","statistics-ux.css","statistics-desktop-match-cards.css","tournament-hub.css"].map(f=>read("apps/player/"+f)));
const discovery=await read("apps/player/tournament-discovery-ux.js");
const discoveryCss=discovery.split("style.textContent=`")[1]?.split("`;")[0]||"";
const groups=await read("apps/player/tournament-groups-detail.js");
const groupCss=groups.split("style.textContent=`")[1]?.split("`;")[0]||"";
const html=`<!doctype html><html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles.join("\n")}\n${discoveryCss}\n${groupCss}</style></head><body data-portal-default="home" data-portal-active="statistics"><div class="shell"><section id="statistics" class="card stack statistics-page"><div class="statistics-tabs" data-tab-count="4"><button class="active">Spillere</button><button>Sesong</button><button>Turnering</button><button>Mine kamper</button></div><div class="player-directory"><button class="player-card" data-player-profile="12"><span class="player-card-name">Dan Christian Birkeland</span><span class="player-card-meta">ELO 1040 · 35 kamper · 3DA 49,10</span></button><button class="player-card" hidden>Skjult spiller</button></div><div class="match-result-list"><button class="match-result-card statistics-match-result" data-match-detail="1"><span class="match-result-context">Runde 5</span><span class="match-result-main"><strong>Dan Christian Birkeland</strong><b>2–1</b><strong>Vetle Ribe Davidsen</strong></span><span class="match-result-stats"><span><strong>3DA 39,55</strong></span><span><strong>3DA 43,10</strong></span></span></button></div><div data-statistics-panel="mine"><div id="myMatchList"><div class="history-filter-bar"><select aria-label="Filtrer kamper"><option>Alle kamper</option></select><small>108 kamper</small></div><details class="match-history-group" open><summary class="match-history-heading"><span><strong>Mandagsserien #17</strong><small>5 kamper</small><small class="history-group-form">3 seire · 2 tap</small></span></summary><button class="match-history-entry"><span class="history-outcome-dot win"></span><span class="history-entry-copy"><strong>Dan Christian Birkeland</strong><small>Seier · 2–1 · Runde 4</small></span><span class="history-entry-average"><strong>39,55</strong><small>3DA</small></span><span>›</span></button></details></div></div></section><section class="tdx-root"><div class="tdx-scope-tabs"><button class="active">Mine turneringer</button><button>Klubbkalender</button></div><div class="tdx-list"><button class="tdx-row" data-open="27"><span class="tdx-row-main"><span class="tdx-row-title">Mandagsserien – sesongavslutning 2026</span><span class="tdx-row-sub">30. november · Ferdig</span></span><span class="tdx-row-side"><span class="tdx-pill">Deltok</span><span class="tdx-chevron">›</span></span></button><button class="tdx-row" hidden>Skjult turnering</button></div></section></div></body></html>`;
for(const width of [320,360,390,768,1365]){
 test("competition layout keeps names and metrics readable at "+width+"px",async({page})=>{
  await page.setViewportSize({width,height:900});
  await page.setContent(html);
  await expect(page.locator(".player-card[hidden]")).toBeHidden();
  await expect(page.locator(".tdx-row[hidden]")).toBeHidden();
  await expect(page.locator(".player-card-name")).toHaveCSS("white-space","normal");
  await expect(page.locator(".tdx-row-title")).toHaveCSS("white-space","normal");
  await expect(page.locator(".match-result-main strong").first()).toHaveCSS("white-space","normal");
  await expect(page.locator(".match-result-stats>span").first()).toHaveCSS("border-top-width","0px");
  await expect(page.locator("#myMatchList")).toHaveCSS("border-top-width","0px");
  await expect(page.locator("#myMatchList .history-outcome-dot")).toHaveCSS("width","6px");
  const inside=await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
  expect(inside).toBe(true);
  const tabs=await page.locator(".statistics-tabs").evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(" ").length);
  expect(tabs).toBe(width<=350?2:4);
 });
}
