import test from "node:test";import assert from "node:assert/strict";import fs from "node:fs";
const src=fs.readFileSync("apps/player/tournament-discovery-ux.js","utf8");
test("result tabs sit outside the scroll container and use compact active styling",()=>{
 const markup=src.slice(src.indexOf("function renderDetail("),src.indexOf("function resultId("));
 assert.ok(markup.indexOf('<nav class="tdx-detail-tabs"')>0);
 assert.ok(markup.indexOf('<nav class="tdx-detail-tabs"')<markup.indexOf('<div class="tdx-content">'));
 assert.match(src,/\.tdx-page>\.tdx-detail-tabs\{position:relative!important/);
 assert.match(src,/\.tdx-page>\.tdx-detail-tabs>button\{flex:1 1 0!important;width:auto!important;min-width:0!important/);
 assert.match(src,/\.tdx-page>\.tdx-detail-tabs>button\.active\{background:#174f91!important;color:#fff!important/);
});
