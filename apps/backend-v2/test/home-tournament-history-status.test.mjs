import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync("apps/player/player-ux.js", "utf8");
const context = vm.createContext({
  homeStatus: t => t.status,
  fmtDate: () => "fre. 11.12., 19:30",
  pxEsc: value => String(value),
});
vm.runInContext(source.slice(source.indexOf("function homeEventRow("), source.indexOf("function renderHomeCalendar(")), context);
const render = (status, reg, bucket = "past") => context.homeEventRow(
  {id: 7, name: "VM start 2026", status}, reg ? {status: reg} : null, bucket, false,
);

test("finished and archived tournaments use Deltok for all attended registration states", () => {
  for (const status of ["completed", "archived"]) {
    for (const reg of ["checked_in", "paused", "eliminated", "completed"]) {
      const row = render(status, reg);
      assert.match(row, /Ferdig · Deltok/);
      assert.match(row, /Mine resultater/);
      assert.match(row, /data-home-scope="mine"/);
      assert.doesNotMatch(row, /Innsjekket|Pause|Utslått/);
    }
  }
});

test("finished tournaments without attendance retain only Ferdig and public results", () => {
  for (const reg of [null, "registered", "waitlisted", "no_show", "cancelled"]) {
    const row = render("completed", reg);
    assert.match(row, / · Ferdig<\/small>/);
    assert.match(row, /data-home-scope="club"/);
    assert.doesNotMatch(row, /Deltok|Mine resultater|Innsjekket/);
  }
});

test("check-in status remains visible before completion and cancelled events stay cancelled", () => {
  assert.match(render("ready", "checked_in", "today"), /Innsjekket/);
  assert.match(render("in_progress", "checked_in", "today"), /Pågår/);
  assert.match(render("cancelled", "checked_in"), /Avlyst/);
});
