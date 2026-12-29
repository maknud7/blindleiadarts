import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

// This serves the real Live HTML/CSS/JS and only mocks read-side JSON.
// No pairing, kiosk POST, database write or physical board can be touched.
const origin = "http://127.0.0.1:4194";
const root = process.cwd();
const rows = (prefix) => Array.from({length: 7}, (_,i) => ({
  position:i+1,display_name:prefix+" spiller "+(i+1),
  played:2,wins:i<2?2:0,draws:0,losses:i<2?0:2,
  leg_diff:i<2?2:-2,three_dart_average:44+i*2,points:i<2?4:0,
}));
const liveData = {
  club:{id:7,name:"Blindleia Dartklubb",slug:"blindleia-dartklubb"},
  tournament:{id:55,name:"Septemberkast",status:"in_progress",start_at:"2026-11-05 18:30:00"},
  progress:{completed:6,total:42,in_progress:3,assigned:1,pending:32,percent:14},
  boards:[1,2,3,4].map((n)=>({
    board_number:n,
    live_match:{status:n===3?"assigned":"in_progress",current_player_id:1,best_of_legs:1,leg_number:1,
      round_label:"Gruppe A · Runde 2",
      player_a:{id:1,display_name:"Magnus Nicolai Flørenæs Knudsen",remaining:200+n,legs_won:0},
      player_b:{id:2,display_name:"Andreas Tingstveit Hansen",remaining:320+n,legs_won:0}},
  })),
  next_matches:Array.from({length:5},(_,n)=>({player_a_name:"Spiller "+(n+1),player_b_name:"Motspiller "+(n+1),round_label:"Gruppe B · Runde 3"})),
  recent_results:Array.from({length:3},(_,n)=>({winner_name:"Vinner "+(n+1),player_a_name:"Vinner "+(n+1),player_b_name:"Taper "+(n+1),round_label:"Gruppe A · Runde 2",legs_a:1,legs_b:0})),
  tables:{groups:[{name:"Gruppe A",rows:rows("A")},{name:"Gruppe B",rows:rows("B")}]},
  elo:Array.from({length:6},(_,i)=>({position:i+1,display_name:"ELO spiller "+(i+1),elo_rating:1200-i*20,elo_matches_played:15,tournament_elo_delta:12-i})),
  highlights:{highest_checkout:120,score_180:2,best_average:58.2},
  playoff:null,
};
const highlights = {
  top_visits:[{display_name:"Magnus Nicolai Flørenæs Knudsen",score:180},{display_name:"Thomas Kildal",score:171},{display_name:"Magnus Knudsen",score:160},{display_name:"Bjørn Jarle Jahnsen",score:140},{display_name:"Tormod Haga",score:135},{display_name:"Skal ikke vises",score:134}],
  top_checkouts:[{display_name:"Kjell Moyle",checkout:120},{display_name:"Andreas Hasselgård",checkout:88},{display_name:"Andre Kendrick",checkout:70},{display_name:"Tormod Haga",checkout:68},{display_name:"Thomas Kildal",checkout:66}],
  top_three_dart_averages:[{display_name:"Thomas Kildal",three_dart_average:65,match_id:1},{display_name:"Bjørn Jarle Jahnsen",three_dart_average:60,match_id:2},{display_name:"Tormod Haga",three_dart_average:58,match_id:3},{display_name:"Thomas Kildal",three_dart_average:57,match_id:4},{display_name:"Magnus Knudsen",three_dart_average:55,match_id:5}],
};

async function mountLive(page, size, options = {}) {
  await page.setViewportSize(size);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === "/live/1234") {
      return route.fulfill({contentType:"text/html",body:fs.readFileSync(path.join(root,"apps/live/index.html"),"utf8")});
    }
    if (p.startsWith("/api/")) {
      const data = p.endsWith("/club-live.php")
        ? {club:{id:7,name:"Blindleia Dartklubb",slug:"blindleia-dartklubb",live_display_profile:"blindleia"}}
        : p.endsWith("/check-in-display") ? (typeof options.checkinData === "function" ? options.checkinData() : options.checkinData || {active:false})
        : p.endsWith("/live-highlights") ? highlights
        : p.endsWith("/realtime/config") ? (options.realtime || {enabled:false})
        : p.endsWith("/live") ? (options.onLiveRead?.(), options.liveData || liveData) : {};
      return route.fulfill({contentType:"application/json",body:JSON.stringify({ok:true,data})});
    }
    const safe = p.replace(/^\/+/,"");
    const file = path.resolve(root, safe.startsWith("live/")?"apps/"+safe:safe);
    if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const contentType=file.endsWith(".css")?"text/css":file.endsWith(".js")?"application/javascript":file.endsWith(".svg")?"image/svg+xml":file.endsWith(".png")?"image/png":"text/plain";
      return route.fulfill({contentType,body:fs.readFileSync(file)});
    }
    return route.fulfill({status:404,body:"not in local read-only fixture"});
  });
  const response=await page.goto(origin+"/live/1234");
  expect(response?.ok()).toBe(true);
  if (options.checkinData) {
    await expect(page.locator("body")).toHaveClass(/phase-checkin/,{timeout:12000});
    return;
  }
  await expect(page.locator("body")).toHaveClass(/phase-live/,{timeout:12000});
  await expect(page.locator("#boards .board-card")).toHaveCount((options.liveData || liveData).boards.length);
  await expect(page.locator("#tables .table-card")).toHaveCount(Math.min(2, (options.liveData || liveData).tables.groups.length));
}

test("large venue shows all original information through three readable scenes",async({page},testInfo)=>{
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await mountLive(page,{width:1668,height:900});
  const nav=page.locator("#wallScenes");
  await expect(nav).toBeVisible();
  await expect(page.locator("#progressCards .stat-card")).toHaveCount(5);
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","arena");
  await expect(page.locator("#boards")).toBeVisible();
  await expect(page.locator("#queue")).toBeVisible();
  await expect(page.locator("#results")).toBeVisible();
  await expect(page.locator("#tables")).toBeHidden();
  await page.screenshot({path:testInfo.outputPath("arena.png"),animations:"disabled"});
  await nav.getByRole("button",{name:"Tabell og sluttspill"}).click();
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","tables");
  await expect(page.locator("#tables")).toBeVisible();
  await expect(page.locator("#tables .portal-table tbody tr")).toHaveCount(14);
  await expect(page.locator("#boards")).toBeHidden();
  await page.screenshot({path:testInfo.outputPath("tables.png"),animations:"disabled"});
  await nav.getByRole("button",{name:"Statistikk og ELO"}).click();
  await expect(page.locator("#elo")).toBeVisible();
  await expect(page.locator("#highlights")).toBeVisible();
  await expect(page.locator("#highlights .live-top3-block")).toHaveCount(3,{timeout:12000});
  await expect(page.locator("#boards")).toBeHidden();
  await page.screenshot({path:testInfo.outputPath("statistics.png"),animations:"disabled"});
  await nav.getByRole("button",{name:"Stopp automatisk rotasjon"}).click();
  await expect(nav.getByRole("button",{name:"Start automatisk rotasjon"})).toHaveAttribute("aria-pressed","true");
  // No data is duplicated/lost by scene switching.
  await expect(page.locator("#boards .board-card")).toHaveCount(4);
  await expect(page.locator("#tables .table-card")).toHaveCount(2);
  await expect(page.locator("#elo .list-row")).toHaveCount(6);
  expect(errors).toEqual([]);
});

test("arena queue and results fill the right column without clipped or overlapping rows", async ({page},testInfo) => {
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await mountLive(page,{width:1680,height:895});
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","arena");
  await expect(page.locator("#queue .list-row")).toHaveCount(5);
  await expect(page.locator("#results .list-row")).toHaveCount(3);

  const geometry=await page.evaluate(()=>{
    const get=(query)=>{
      const el=document.querySelector(query);
      const r=el.getBoundingClientRect();
      return {x:r.left,y:r.top,right:r.right,bottom:r.bottom,height:r.height,width:r.width};
    };
    const board=get(".priority-section");
    const queuePanel=get("#queue"); // content area
    const qParent=document.querySelector("#queue").parentElement.getBoundingClientRect();
    const rParent=document.querySelector("#results").parentElement.getBoundingClientRect();
    const queueRows=[...document.querySelectorAll("#queue .list-row")].map(el=>{
      const b=el.getBoundingClientRect();return {top:b.top,bottom:b.bottom,height:b.height};
    });
    const resultRows=[...document.querySelectorAll("#results .list-row")].map(el=>{
      const b=el.getBoundingClientRect();return {top:b.top,bottom:b.bottom,height:b.height};
    });
    return {board,queuePanel,
      queue:{top:qParent.top,bottom:qParent.bottom,left:qParent.left,right:qParent.right,height:qParent.height},
      results:{top:rParent.top,bottom:rParent.bottom,left:rParent.left,right:rParent.right,height:rParent.height},
      queueRows,resultRows,viewport:{width:innerWidth,height:innerHeight}};
  });

  // Regression: the old global venue-v8 grid-column:3/4,grid-row:2 made
  // these nested panels appear side by side at the BOTTOM of a tall empty cell.
  expect(Math.abs(geometry.queue.top-geometry.board.y),"Queue begins alongside live boards").toBeLessThan(18);
  expect(geometry.queue.left, "Queue is right of live boards").toBeGreaterThan(geometry.board.right-2);
  expect(geometry.queue.height, "Five upcoming fixtures get a full-height panel").toBeGreaterThan(290);
  expect(geometry.results.top, "Recent results are stacked BELOW queue").toBeGreaterThan(geometry.queue.bottom+3);
  expect(geometry.results.height, "Results get enough height").toBeGreaterThan(160);
  expect(Math.abs(geometry.queue.left-geometry.results.left)).toBeLessThan(4);
  expect(geometry.queue.right).toBeLessThanOrEqual(geometry.viewport.width+2);

  for (const [label,rows,panel] of [
    ["queue",geometry.queueRows,geometry.queue],
    ["results",geometry.resultRows,geometry.results],
  ]) {
    expect(rows[0].top, label+" rows start inside the panel").toBeGreaterThanOrEqual(panel.top+20);
    expect(rows[rows.length-1].bottom,label+" last row remains inside panel").toBeLessThanOrEqual(panel.bottom+2);
    for (let i=1;i<rows.length;i++) {
      expect(rows[i].top,label+" row "+i+" cannot overlap the previous").toBeGreaterThanOrEqual(rows[i-1].bottom-1);
    }
  }
  await page.screenshot({path:testInfo.outputPath("arena-1680x895.png"),animations:"disabled"});
  expect(errors).toEqual([]);
});

test("phone keeps every section scrollable with no rotating-TV-only hiding",async({page})=>{
  await mountLive(page,{width:390,height:844});
  await expect(page.locator("#wallScenes")).toBeHidden();
  for (const id of ["#boards","#queue","#results","#tables","#elo","#highlights"]) {
    await expect(page.locator(id)).toBeVisible();
  }
  await expect(page.locator("#boards .board-card")).toHaveCount(4);
});


test("1920x1080 TV automatically shows all original data on one page with readable names", async ({page},testInfo) => {
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await mountLive(page,{width:1920,height:1080});
  const dashboard=page.locator("#liveDashboard");
  await expect(dashboard).toHaveAttribute("data-wall-full-available","true");
  await expect(dashboard).toHaveAttribute("data-wall-scene","all");
  await expect(page.getByRole("button",{name:"Alle på én skjerm"})).toHaveAttribute("aria-pressed","true");
  for (const id of ["#progressCards","#boards","#queue","#results","#tables","#elo","#highlights"]) {
    await expect(page.locator(id)).toBeVisible();
  }
  await expect(page.locator("#boards .board-card")).toHaveCount(4);
  await expect(page.locator("#tables .table-card")).toHaveCount(2);
  await expect(page.locator("#tables .portal-table tbody tr")).toHaveCount(14);
  await expect(page.locator("#elo .list-row")).toHaveCount(6);
  await expect(page.locator("#highlights .live-top3-block")).toHaveCount(3,{timeout:12000});
  await expect(page.locator("#boards .player-line strong").first()).toHaveText("Magnus Knudsen");
  await expect(page.locator("#boards .player-line strong").first()).toHaveAttribute("title","Magnus Nicolai Flørenæs Knudsen");
  await expect(page.locator("#boards .player-line strong").nth(1)).toHaveText("Andreas Hansen");
  await expect(page.locator("#highlights .live-top3-row strong").first()).toHaveText("Magnus Knudsen");
  await expect(page.locator("#highlights .live-top3-block h3")).toHaveText(["Topp 5 visits","Topp 5 checkout","Topp 5 3DA (kamp)"]);
  await expect(page.locator("#highlights .live-top3-row")).toHaveCount(15);
  await expect(page.locator("#highlights")).not.toContainText("Skal ikke vises");
  await expect(page.locator("#highlights .live-top3-block").last().locator(".live-top3-row strong").filter({hasText:"Thomas Kildal"})).toHaveCount(2);
  const highlightRowsFit = await page.locator("#highlights .live-top3-block").evaluateAll(blocks => blocks.every(block => {
    const list = block.querySelector(".live-top3-list").getBoundingClientRect();
    const rows = [...block.querySelectorAll(".live-top3-row")].map(row => row.getBoundingClientRect());
    return rows.length === 5 && rows.every((row,i) => row.height >= 14 && row.top >= list.top - 1 && row.bottom <= list.bottom + 1 && (i === 0 || row.top >= rows[i-1].bottom - 1));
  }));
  expect(highlightRowsFit).toBe(true);
  const withinViewport=await page.evaluate(()=>{
    const ids=["progressCards","wallScenes","boards","queue","results","tables","elo","highlights"];
    return ids.map(id=>{
      const element=document.getElementById(id);
      const box=element.getBoundingClientRect();
      return {id,x:Math.round(box.left),right:Math.round(box.right),y:Math.round(box.top),bottom:Math.round(box.bottom),
        visible:box.width>0&&box.height>0&&box.left>=-1&&box.right<=innerWidth+1&&box.top>=-1&&box.bottom<=innerHeight+1,
        clipped:element.scrollHeight>element.clientHeight+3};
    });
  });
  expect(withinViewport.filter(item=>!item.visible),JSON.stringify(withinViewport)).toEqual([]);
  const panelGeometry=await page.evaluate(()=>{
    const ids=["boards","queue","results","tables","elo","highlights"];
    const rectangles=ids.map(id=>{
      const rect=document.getElementById(id).getBoundingClientRect();
      return {id,left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height};
    });
    const overlaps=[];
    for(let i=0;i<rectangles.length;i++) for(let j=i+1;j<rectangles.length;j++){
      const a=rectangles[i],b=rectangles[j];
      const dx=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left));
      const dy=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
      if(dx*dy>64) overlaps.push(`${a.id}/${b.id}: ${Math.round(dx*dy)}px²`);
    }
    return {rectangles,overlaps};
  });
  expect(panelGeometry.overlaps,JSON.stringify(panelGeometry.rectangles)).toEqual([]);
  expect(panelGeometry.rectangles.every(item=>item.width>140&&item.height>145),JSON.stringify(panelGeometry.rectangles)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("all-1920x1080.png"),animations:"disabled",fullPage:true});
  expect(errors).toEqual([]);
});

test("overview falls back to readable rotating scenes when the screen shrinks",async({page})=>{
  await mountLive(page,{width:1920,height:1080});
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","all");
  await page.setViewportSize({width:1668,height:900});
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","arena");
  await expect(page.getByRole("button",{name:"Alle på én skjerm"})).toBeHidden();
  await page.setViewportSize({width:1920,height:1080});
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","all");
});

test("dense tournaments keep scenes rather than silently dropping boards or groups",async({page})=>{
  const dense={
    ...liveData,
    boards:[...liveData.boards,{...liveData.boards[0],board_number:5}],
    tables:{groups:[...liveData.tables.groups,{name:"Gruppe C",rows:rows("C")}]},
  };
  await mountLive(page,{width:2560,height:1440},{liveData:dense});
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-full-available","false");
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","arena");
  await expect(page.getByRole("button",{name:"Alle på én skjerm"})).toBeHidden();
  await expect(page.locator("#boards .board-card")).toHaveCount(5);
  await page.getByRole("button",{name:"Tabell og sluttspill"}).click();
  await expect(page.locator("#tables")).toBeVisible();
  await expect(page.locator("#tables")).toHaveAttribute("data-group-count","3");
});


test("two active boards fill the score area, one group fills standings, and queue starts at the same height", async ({page},testInfo) => {
  const data = {
    ...liveData,
    boards: liveData.boards.map((board, index) => index === 0 || index === 3
      ? board : { ...board, live_match:null }),
    tables:{groups:[liveData.tables.groups[0]]},
    next_matches:[...liveData.next_matches,...liveData.next_matches],
    recent_results:[],
  };
  await mountLive(page,{width:1920,height:1080},{liveData:data});
  await expect(page.locator("#liveDashboard")).toHaveAttribute("data-wall-scene","all");
  await expect(page.locator("body")).toHaveAttribute("data-public-live-v2",/3da-top3/,{timeout:12000});
  await expect(page.locator("#boards")).toHaveAttribute("data-layout-count","2");
  await expect(page.locator("#boards")).toHaveAttribute("data-total-board-count","4");
  await expect(page.locator("#boards .board-card:visible")).toHaveCount(2);
  await expect(page.locator("#queue .list-row:visible")).toHaveCount(5);
  await expect(page.locator("#queue")).toHaveAttribute("data-count","10");
  const geometry = await page.evaluate(() => {
    const rect = (element) => {
      const {x,y,width,height,right,bottom}=element.getBoundingClientRect();
      return {x,y,width,height,right,bottom};
    };
    const get = (selector) => rect(document.querySelector(selector));
    const cards=Array.from(document.querySelectorAll("#boards .board-card")).filter(el=>getComputedStyle(el).display!=="none").map(rect);
    const boardArea=get("#boards"), table=get("#tables"), tableCard=get("#tables .table-card");
    const sections=[".priority-section",".panel:has(#queue)",".panel:has(#results)"].map(get);
    const kpis=Array.from(document.querySelectorAll("#progressCards .stat-card")).map(el=>({outer:rect(el),number:rect(el.querySelector("strong"))}));
    const lastTableRow=get("#tables tbody tr:last-child");
    const lastQueueRow=rect([...document.querySelectorAll("#queue .list-row")].filter(el=>getComputedStyle(el).display!=="none").at(-1));
    const scoreSize=parseFloat(getComputedStyle(document.querySelector("#boards .remaining")).fontSize);
    return {cards,boardArea,table,tableCard,sections,kpis,lastTableRow,lastQueueRow,scoreSize};
  });
  for (const card of geometry.cards) expect(card.height/geometry.boardArea.height,"active board fills height").toBeGreaterThan(.95);
  expect(geometry.tableCard.width/geometry.table.width,"one group uses full width").toBeGreaterThan(.95);
  expect(geometry.lastTableRow.bottom,"last table row stays visible").toBeLessThanOrEqual(geometry.table.bottom+1);
  for (const sec of geometry.sections.slice(1)) {
    expect(Math.abs(sec.y-geometry.sections[0].y),"aligned panel tops").toBeLessThan(3);
    expect(Math.abs(sec.height-geometry.sections[0].height),"aligned panel heights").toBeLessThan(3);
  }
  expect(geometry.lastQueueRow.bottom,"no clipped final fixture").toBeLessThanOrEqual(geometry.sections[1].bottom+1);
  for (const kpi of geometry.kpis) {
    expect(kpi.number.bottom,"KPI number remains inside its card").toBeLessThanOrEqual(kpi.outer.bottom);
  }
  expect(geometry.scoreSize,"score text is large enough for a television").toBeGreaterThanOrEqual(44);
  await page.screenshot({path:testInfo.outputPath("overview-two-active-one-group.png"),animations:"disabled"});
  // The arena view retains all ten queued fixtures (overview shows the next five).
  await page.getByRole("button",{name:"Kamper nå"}).click();
  await expect(page.locator("#queue .list-row")).toHaveCount(10);
});

test("WebSocket updates four TV scorecards without re-fetching the tournament", async ({page}) => {
  const data=structuredClone(liveData);
  data.boards.forEach((board,i)=>{
    Object.assign(board.live_match,{id:String(100+i),leg_id:String(200+i),last_visit_id:null,status:"in_progress"});
  });
  let liveReads=0, wsRoute=null, subscribed=false;
  await page.routeWebSocket("wss://realtime.test/ws", ws => {
    wsRoute=ws;
    ws.onMessage(raw=>{
      const message=JSON.parse(String(raw));
      if(message.type==="subscribe"){
        subscribed=true;
        ws.send(JSON.stringify({type:"subscribed",channels:message.channels}));
      }
      if(message.type==="ping") ws.send(JSON.stringify({type:"pong"}));
    });
  });
  await mountLive(page,{width:1920,height:1080},{
    liveData:data,realtime:{enabled:true,websocket_url:"wss://realtime.test/ws"},
    onLiveRead:()=>{liveReads+=1},
  });
  await expect.poll(()=>subscribed).toBe(true);
  await expect.poll(()=>liveReads).toBeGreaterThanOrEqual(2);
  const before=liveReads;
  for(let i=0;i<4;i++){
    wsRoute.send(JSON.stringify({type:"event",event:"snapshot",payload:{refresh:true,score_patch:{
      match_id:String(100+i),leg_id:String(200+i),visit_id:String(300+i),previous_visit_id:null,
      player_a_id:"1",player_b_id:"2",remaining_a:101+i,remaining_b:321+i,current_player_id:"2",
    }}}));
  }
  await expect(page.locator("#boards .board-card .player-line:first-child .remaining")).toHaveText(["101","102","103","104"]);
  await expect(page.locator("#boards .board-card .player-line.active .remaining")).toHaveText(["321","322","323","324"]);
  expect(liveReads).toBe(before);
});

function attendance(pending, checked, waitlisted=0) {
  const participants = [
    ...Array.from({length:pending},(_,i)=>({player_id:String(i+1),status:"registered",display_name:i===0?"Magnus Nicolai Flørenæs Knudsen":`Ventende ${String(i+1).padStart(2,"0")}`})),
    ...Array.from({length:checked},(_,i)=>({player_id:String(100+i),status:"checked_in",display_name:`Innsjekket spiller ${i+1}`})),
    ...Array.from({length:waitlisted},(_,i)=>({player_id:String(200+i),status:"waitlisted",display_name:`Venteliste spiller ${i+1}`})),
  ];
  return {active:true,checkin:{tournament_id:"55",tournament_name:"Jubileumsturnering",method:"admin_or_code",code:"R7P4K2",start_at:"2026-12-29 18:30:00",participant_count:pending+checked,checked_in_count:checked,
    registered_count:pending,waitlisted_count:waitlisted,participants}};
}
const checkinStatus=(page,key)=>page.locator(`#checkinParticipants .checkin-player[data-status="${key}"]`);

for(const size of [{width:1920,height:1080},{width:1366,height:768},{width:1180,height:650}]){
  test(`One readable alphabetical check-in list at ${size.width}x${size.height}`,async({page},testInfo)=>{
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await mountLive(page,size,{checkinData:attendance(6,7,2)});
    await expect(page.locator("#checkinCode")).toHaveText("R7P4K2");
    await expect(page.locator("#checkinCount")).toHaveText("7 / 13");
    await expect(page.locator("#checkinRosterCount")).toHaveText("13 påmeldte · 2 på venteliste");
    await expect(page.locator("#checkinProgressTrack")).toHaveAttribute("aria-valuenow","54");
    for(const [key,count,label] of [["pending",6,"Mangler innsjekk"],["checked",7,"Sjekket inn"],["waitlisted",2,"Venteliste"]]){
      const status=checkinStatus(page,key);
      await expect(status).toHaveCount(count);
      await expect(status.locator(".checkin-player-status")).toHaveText(Array(count).fill(label));
    }
    const names=await page.locator(".checkin-player strong").allTextContents();
    expect(names).toEqual([...names].sort((a,b)=>a.localeCompare(b,"nb-NO")));
    await expect(page.locator(".checkin-player:visible")).toHaveCount(15);
    const geometry=await page.evaluate(()=>{
      const rect=el=>el.getBoundingClientRect();
      const items=[...document.querySelectorAll(".checkin-player:not([hidden])")];
      const code=document.querySelector("#checkinCode");
      const summary=document.querySelector(".checkin-summary");
      return {
        scrollHeight:document.documentElement.scrollHeight,width:document.documentElement.scrollWidth,
        stageBottom:rect(document.querySelector("#checkinStage")).bottom,
        codeSize:parseFloat(getComputedStyle(code).fontSize),
        nameSize:parseFloat(getComputedStyle(items[0].querySelector("strong")).fontSize),
        cutOff:items.some(item=>rect(item).bottom>rect(item.closest("ul")).bottom+1||rect(item.querySelector(".checkin-player-status")).right>rect(item).right+1),
        summaryOverflow:summary.scrollHeight>summary.clientHeight+1||summary.scrollWidth>summary.clientWidth+1,
        codeOverflow:code.scrollWidth>code.clientWidth+1,
      };
    });
    expect(geometry.scrollHeight).toBeLessThanOrEqual(size.height+1);
    expect(geometry.width).toBeLessThanOrEqual(size.width+1);
    expect(geometry.stageBottom).toBeLessThanOrEqual(size.height+1);
    expect(geometry.codeSize).toBeGreaterThanOrEqual(40);
    expect(geometry.nameSize).toBeGreaterThanOrEqual(16);
    expect(geometry.cutOff).toBe(false);
    expect(geometry.summaryOverflow).toBe(false);
    expect(geometry.codeOverflow).toBe(false);
    expect(errors).toEqual([]);
    await page.screenshot({path:testInfo.outputPath("checkin-wall.png"),animations:"disabled"});
  });
}

for(const [size,count] of [[{width:1920,height:1080},40],[{width:1366,height:768},24],[{width:1180,height:650},20]]){
  test(`${count} participants fit on one TV list at ${size.width}x${size.height}`,async({page},testInfo)=>{
    const data=attendance(count-6,6,0);
    await mountLive(page,size,{checkinData:data});
    await expect(page.locator(".checkin-player")).toHaveCount(count);
    await expect(page.locator(".checkin-player:visible")).toHaveCount(count);
    await expect(page.locator("#checkinRosterPage")).toBeEmpty();
    const longName=page.locator('.checkin-player[title="Magnus Nicolai Flørenæs Knudsen"] strong');
    await expect(longName).toContainText("Knudsen");
    const nameFit=await longName.evaluate(el=>el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1);
    expect(nameFit).toBe(true);
    const fit=await page.evaluate(()=>[...document.querySelectorAll(".checkin-player")].every(row=>{
      const r=row.getBoundingClientRect(),list=row.parentElement.getBoundingClientRect();
      return r.right<=list.right+1&&r.bottom<=list.bottom+1;
    }));
    expect(fit).toBe(true);
    await page.screenshot({path:testInfo.outputPath("full-checkin-wall.png"),animations:"disabled"});
  });
}

test("Full TV roster pages automatically without poll resets or waitlist inflation",async({page})=>{
  const data=attendance(48,4,0);
  await mountLive(page,{width:1366,height:768},{checkinData:()=>data});
  const roster=page.locator("#checkinParticipants");
  await expect(checkinStatus(page,"waitlisted")).toHaveCount(0);
  await expect(roster.locator(".checkin-player")).toHaveCount(52);
  await expect(page.locator("#checkinRosterPage")).toHaveText(/Side 1 av [2-9]/);
  const initialNames=await roster.locator(".checkin-player:visible strong").allTextContents();
  expect(initialNames.length).toBeLessThan(52);
  expect(initialNames.length).toBeGreaterThan(10);
  await expect(page.locator("#checkinRosterPage")).toHaveText(/Side 2 av/,{timeout:15000});
  const nextNames=await roster.locator(".checkin-player:visible strong").allTextContents();
  expect(nextNames).not.toEqual(initialNames);
  const player=data.checkin.participants[0];
  player.status="checked_in";
  data.checkin.checked_in_count++;
  data.checkin.registered_count--;
  await expect(checkinStatus(page,"checked")).toHaveCount(5,{timeout:5000});
  await expect(checkinStatus(page,"pending")).toHaveCount(47);
  await expect(page.locator("#checkinCount")).toHaveText("5 / 52");
});

test("Phone shows all names and directs admin-only check-in to the organizer",async({page},testInfo)=>{
  const data=attendance(20,9,3);
  Object.assign(data.checkin,{method:"admin_only",code:null});
  await mountLive(page,{width:390,height:844},{checkinData:data});
  await expect(page.locator("#checkinCode")).toHaveText("Hos turneringsleder");
  await expect(page.locator("#checkinCount")).toHaveText("9 / 29");
  await expect(page.locator(".checkin-player")).toHaveCount(32);
  expect(await page.locator(".checkin-player:visible").count()).toBe(32);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.screenshot({path:testInfo.outputPath("checkin-mobile.png"),fullPage:true,animations:"disabled"});
});
