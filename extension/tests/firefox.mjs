import { Builder, By, Key, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { download } from "geckodriver";
import { tmpdir } from "node:os";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const uuid = "641ed510-2945-4390-9600-959f17039b59";
const root = "moz-extension://" + uuid + "/";
const downloads = await mkdtemp(resolve(tmpdir(), "tubecurator-"));
const options = new firefox.Options()
  .addArguments("-headless")
  .setPreference("browser.download.folderList", 2)
  .setPreference("browser.download.dir", downloads)
  .setPreference("browser.helperApps.neverAsk.saveToDisk", "application/json")
  .setPreference(
    "extensions.webextensions.uuids",
    JSON.stringify({ "tubecurator@personal.invalid": uuid }),
  )
  .setPreference("layout.css.devPixelsPerPx", "1.25")
  .setPreference("ui.systemUsesDarkTheme", 1)
  .setPreference("intl.accept_languages", "ja,en");
if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
const executable = process.env.GECKODRIVER || (await download());
function launch() {
  const service = new firefox.ServiceBuilder(executable).addArguments(
    "--allow-system-access",
  );
  return new Builder()
    .forBrowser("firefox")
    .setFirefoxOptions(options)
    .setFirefoxService(service)
    .build();
}
let d = await launch();
const wait = (locator) => d.wait(until.elementLocated(locator), 5000);
const css = (s) => wait(By.css(s));
const click = async (s) => (await css(s)).click();
const button = (s) =>
  wait(By.xpath('//button[normalize-space(.)="' + s + '"]'));
const count = (s, n) =>
  d.wait(
    async () => (await d.findElements(By.css(s))).length === n,
    5000,
    s + " expected " + n,
    50,
  );
const hidden = (n) => count("[data-tc-hidden]", n);
async function consume() {
  await (await button("✓ Consumed")).sendKeys(Key.ENTER);
  await (await button("Summarized elsewhere")).sendKeys(Key.ENTER);
  await hidden(6);
}
try {
  console.log("Firefox", (await d.getCapabilities()).getBrowserVersion());
  if (process.env.TC_UPGRADE_FROM) {
    await d.installWebExtension(resolve(process.env.TC_UPGRADE_FROM), {
      permanent: false,
    });
    await d.get(root + "demo.html");
    await hidden(4);
    await consume();
    await d.get("about:blank");
    await d.installWebExtension(resolve("dist"), { permanent: false });
    await d.get(root + "dashboard.html#history");
    await count("li", 1);
    assert.match(await (await css("li")).getText(), /Music industry economics/);
    await (await button("Add tags")).click();
    await (await css("li form input")).sendKeys("upgraded");
    await (await button("Save tags")).click();
    await wait(By.xpath('//p[contains(.,"Tags saved")]'));
    await d.navigate().refresh();
    await wait(By.xpath('//li[contains(.,"upgraded")]'));
    await d.get(root + "demo.html");
    await hidden(6);
    console.log("Upgraded history, tags and Home filtering passed");
    await d.quit();
    d = await launch();
  }
  if (process.env.UBLOCK_XPI) {
    const blocker = await d.installWebExtension(
      resolve(process.env.UBLOCK_XPI),
      { permanent: false },
    );
    assert.equal(blocker.id, "uBlock0@raymondhill.net");
    console.log("Loaded", blocker.id);
  }
  await d.installWebExtension(resolve("dist"), { permanent: false });
  await d.get(root + "demo.html");
  assert.equal(
    await d.executeScript(
      "return browser.extension.isAllowedIncognitoAccess()",
    ),
    false,
  );
  await hidden(4);
  await count("[data-tc-controls]", 8);
  await count("ytd-rich-section-renderer[data-tc-hidden]", 1);
  assert.ok(
    await d.executeScript(`
    const card=document.querySelector('ytd-rich-item-renderer');
    card.style.display='flex';
    const bar=card.querySelector('[data-tc-controls]').getBoundingClientRect();
    const content=card.firstElementChild.getBoundingClientRect();
    return bar.top>=content.bottom && content.width>=card.clientWidth-1;`),
  );
  const demo = await d.getWindowHandle();
  await click("#reveal");
  await hidden(0);
  await count("[data-tc-reason]", 4);
  await click("#reveal");
  const moreActions = '[aria-label="More TubeCurator actions"]';
  await click(moreActions);
  await (await button("More like this")).sendKeys(Key.ENTER);
  await count('[data-tc-rating="1"]', 2);
  await hidden(4);
  await (await button("Undo")).click();
  await count("[data-tc-rating]", 0);
  await consume();
  await (await button("Undo")).click();
  await hidden(4);
  await consume();
  await d.navigate().refresh();
  await hidden(6);
  await click("#recycle");
  await hidden(5);
  await click("#route");
  await hidden(0);
  await count("[data-tc-controls]", 0);
  await click("#route");
  await hidden(5);
  const elapsed = await d.executeAsyncScript(`
 const done=arguments[0], start=performance.now()
 const observer=new MutationObserver(()=>{
 if(document.querySelectorAll('[data-tc-controls]').length===208){
 observer.disconnect(); requestAnimationFrame(()=>done(performance.now()-start))
 }
 })
 observer.observe(document.body,{childList:true,subtree:true})
 document.querySelector('#more').click()`);
  console.log("200 cards through next frame", elapsed, "ms");
  assert.deepEqual(
    await d.executeScript(
      "return performance.getEntriesByType('resource').map(x=>x.name).filter(x=>/^https?:/.test(x))",
    ),
    [],
  );
  await d.switchTo().newWindow("window");
  await d.get(root + "dashboard.html");
  await count("li", 1);
  async function screenshot(name) {
    if (process.env.SCREENSHOTS) {
      await writeFile(
        resolve(process.env.SCREENSHOTS, name + ".png"),
        await d.takeScreenshot(),
        "base64",
      );
    }
  }
  await screenshot("history");
  const search = await css("input[type=search]");
  await search.sendKeys("missing");
  await count("li", 0);
  await search.clear();
  await search.sendKeys("off record");
  await count("li", 1);
  await click('li select option[value="less"]');
  await wait(By.xpath('//p[contains(.,"Rating saved")]'));
  await click('select[name=rating] option[value="more"]');
  await count("li", 0);
  await click('select[name=rating] option[value="less"]');
  await count("li", 1);
  await (await button("Add tags")).click();
  await (await css("li form input")).sendKeys("podcast, Podcast、音楽");
  await (await button("Save tags")).click();
  await wait(By.xpath('//p[contains(.,"Tags saved")]'));
  await search.clear();
  await search.sendKeys("音楽");
  await count("li", 1);
  assert.match(await (await css("li")).getText(), /podcast · 音楽/);
  const restore = await button("Restore to feed");
  assert.match(await (await css("body")).getText(), /Music industry economics/);
  await restore.click();
  await count("li", 0);
  const dashboard = await d.getWindowHandle();
  await d.switchTo().window(demo);
  await hidden(4);
  await count('[data-tc-rating="-1"]', 1);
  await d.switchTo().window(dashboard);
  await click('a[href="#settings"]');
  await css("input[name=hidePlayables]");
  await screenshot("settings");
  await click("input[name=hideMixes]");
  await d.switchTo().window(demo);
  await hidden(2);
  await d.switchTo().window(dashboard);
  await click("input[name=hideMixes]");
  await d.switchTo().window(demo);
  await hidden(4);
  await count(
    "ytd-rich-item-renderer[data-tc-hidden] a[href*='start_radio=1']",
    1,
  );
  await count(
    "ytd-rich-item-renderer[data-tc-hidden] a[href*='list=PL123']",
    0,
  );
  await d.switchTo().window(dashboard);
  await d.get(root + "popup.html");
  await click("input");
  await d.wait(async () => await (await css("input")).isSelected(), 5000);
  await d.switchTo().window(demo);
  await hidden(0);
  await count("[data-tc-controls]", 0);
  await d.switchTo().window(dashboard);
  await click("input");
  await d.switchTo().window(demo);
  await hidden(4);
  await count("[data-tc-controls]", 208);
  await d.switchTo().window(dashboard);
  await click("input[name=hideShorts]");
  await d.switchTo().window(demo);
  await hidden(2);
  await count("ytd-rich-section-renderer[data-tc-hidden]", 0);
  await d.navigate().refresh();
  await hidden(2);
  await count("[data-tc-controls]", 6);
  await d.executeScript(`
    const section = document.createElement("ytd-rich-section-renderer");
    section.innerHTML = '<ytd-rich-shelf-renderer is-mini-game-card-shelf><a href="/playables">Playables</a></ytd-rich-shelf-renderer>';
    document.querySelector("ytd-rich-grid-renderer").append(section);
  `);
  await hidden(3);
  await count("ytd-rich-section-renderer[data-tc-hidden]", 1);
  await d.switchTo().window(dashboard);
  await click("input[name=hidePlayables]");
  await d.switchTo().window(demo);
  await hidden(2);
  await d.switchTo().window(dashboard);
  await click("input[name=hidePlayables]");
  await d.switchTo().window(demo);
  await hidden(3);
  await click("#reveal");
  await hidden(0);
  await count("ytd-rich-section-renderer [data-tc-reason]", 1);
  await d.navigate().refresh();
  await hidden(2);
  await click('[aria-label="More TubeCurator actions"]');
  await (await button("Block channel")).click();
  await count("[data-tc-preview] li", 2);
  await (await button("Cancel")).click();
  await hidden(2);
  await click('[aria-label="More TubeCurator actions"]');
  await (await button("Block channel")).click();
  await (await button("Add rule")).click();
  await hidden(4);
  await d.switchTo().window(dashboard);
  await d.get(root + "dashboard.html#rules");
  await (await button("Remove")).click();
  await count("li", 0);
  await d.switchTo().window(demo);
  await hidden(2);
  await (await button("✓ Consumed")).click();
  await (await button("Watched")).click();
  await hidden(4);
  await d.switchTo().window(dashboard);
  await d.get(root + "dashboard.html#rules");
  await (await css("input[type=text]")).sendKeys("ＭＵＳＩＣ");
  await count(".preview li", 1);
  await (await button("Add rule")).click();
  await css("li button");
  await click('a[href="#backup"]');
  await (await button("Export JSON")).click();
  const file = await d.wait(
    async () => {
      const files = await readdir(downloads);
      const name = files.find((f) => f.endsWith(".json"));
      if (name && !files.some((f) => f.endsWith(".part"))) {
        const path = resolve(downloads, name);
        if ((await readFile(path)).length) return path;
      }
    },
    10000,
    "Expected JSON download",
  );
  const data = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(data.counts, { videos: 1, ratings: 1, rules: 1 });
  assert.equal(data.states[0].rating, -1);
  assert.equal(data.settings.hideShorts, false);
  await (await css("input[type=file]")).sendKeys(file);
  await wait(By.xpath('//p[contains(.,"already contains")]'));
  await count("section h3", 1);
  console.log("Home preview, JSON download and repeat protection passed");
  await d.quit();
  d = await launch();
  await d.installWebExtension(resolve("dist"), { permanent: false });
  await d.get(root + "dashboard.html#backup");
  const broken = resolve(downloads, "broken.json");
  await writeFile(broken, '{"version":');
  await (await css("input[type=file]")).sendKeys(broken);
  await css('[role="alert"]');
  await count("section h3", 0);
  await (await css("input[type=file]")).sendKeys(file);
  await (await button("Restore into this profile")).click();
  await wait(By.xpath('//p[contains(.,"Backup restored")]'));
  await click('a[href="#history"]');
  await count("li", 1);
  assert.equal(await (await css("li select")).getAttribute("value"), "less");
  await (await button("Restore to feed")).click();
  await css('p a[href="#rules"]');
  await d.get(root + "demo.html");
  await hidden(4);
  await click("#reveal");
  await wait(By.xpath('//*[@data-tc-reason and contains(.,"ＭＵＳＩＣ")]'));
  await d.get(root + "dashboard.html#rules");
  await (await button("Remove")).click();
  await count("li", 0);
  await d.get(root + "demo.html");
  await hidden(2);
  await (await button("Save")).click();
  await hidden(4);
  await (await button("Undo")).click();
  await hidden(2);
  await (await button("Save")).click();
  await hidden(4);
  await (await button("Save")).click();
  await hidden(5);
  await click("#recycle");
  await hidden(4);
  await (await button("Save")).click();
  await hidden(5);
  await d.get(root + "dashboard.html#saved");
  await count("li", 3);
  const selectAll = 'input[aria-label="Select all shown"]';
  await click(selectAll);
  const field = await css("input[type=search]");
  await field.sendKeys("散歩");
  await count("li", 1);
  await count("li input:checked", 0);
  await field.clear();
  await field.sendKeys(Key.SPACE);
  await count("li", 3);
  await click(selectAll);
  await click('select[name=rating] option[value="less"]');
  await count("li", 1);
  await count("li input:checked", 0);
  await click('li select option[value="clearRating"]');
  await count("li", 0);
  await click('select[name=rating] option[value=""]');
  await count("li", 3);
  const links = await d.executeScript(
    "return Array.from(document.querySelectorAll('li a'), a=>a.href)",
  );
  assert.ok(links.includes("https://www.youtube.com/watch?v=tcPodcast01"));
  assert.equal(new Set(links).size, 3);
  // Hold the clipboard prompt open while another action changes one revision.
  await d.executeScript(`
    navigator.clipboard.writeText=()=>new Promise((_,reject)=>{
      window.denyCopy=()=>reject(Error("denied"));
    });
  `);
  await click(selectAll);
  await (await button("Copy for NotebookLM")).click();
  await count(".filters :disabled", 4);
  await count(".batch button:enabled", 0);
  assert.equal(
    await d.executeScript(`
    return (async()=>{
      const {items}=await browser.runtime.sendMessage({type:"LIST",saved:true});
      const {video,state}=items[0];
      const receipt=await browser.runtime.sendMessage({type:"APPLY",intent:"queue",
        actionId:crypto.randomUUID(),video,expectedRevision:state.revision});
      window.denyCopy();
      return receipt.ok;
    })()
  `),
    true,
  );
  await wait(By.xpath('//p[contains(.,"1 of 3 changes")]'));
  assert.equal(
    await (await css("textarea")).getAttribute("value"),
    links.join("\n"),
  );
  await count("li small.pending", 3);
  await count(".filters :disabled", 0);
  // Exercise both clipboard results without touching the host clipboard.
  await d.executeScript(`
    navigator.clipboard.writeText = text => {
      document.body.dataset.urls=text;

      return Promise.resolve();
    };
  `);
  await click(selectAll);
  const copy = async () => (await button("Copy for NotebookLM")).click();
  await copy();
  await count("li input:checked", 0);
  assert.equal(
    await d.executeScript("return document.body.dataset.urls"),
    links.join("\n"),
  );
  await count("li small.pending", 3);
  await css('a[href="https://notebooklm.google.com/"][target="_blank"]');
  assert.deepEqual(
    await d.executeScript(
      "return Array.from(document.querySelectorAll('li a'), a=>a.href)",
    ),
    links,
  );
  await screenshot("saved");
  await click('select option[value="saved"]');
  await count("li", 0);
  await click('select option[value="pending"]');
  await count("li", 3);
  await click("li input");
  await click("li:nth-child(2) input");
  await (await button("Mark summarized (2)")).click();
  await count("li", 1);
  await click('li select option[value="more"]');
  await wait(By.xpath('//p[contains(.,"Rating saved")]'));
  await (await button("Add tags")).click();
  await (await css("li form input")).sendKeys("immediate");
  await (await button("Save tags")).click();
  await wait(By.xpath('//p[contains(.,"Tags saved")]'));
  const remaining = await (await css("li a")).getAttribute("href");
  await d.navigate().refresh();
  await count("li small.pending", 1);
  assert.equal(await (await css("li select")).getAttribute("value"), "more");
  assert.match(await (await css("li")).getText(), /immediate/);
  assert.equal(await (await css("li a")).getAttribute("href"), remaining);
  await click('a[href="#history"]');
  await count("li", 2);
  for (const row of await d.findElements(By.css("li small")))
    assert.match(await row.getText(), /Summarized/);
  await click('a[href="#saved"]');
  await count("li", 1);
  await d.executeScript(
    "navigator.clipboard.writeText=()=>{throw Error('denied')}",
  );
  await click(selectAll);
  await copy();
  assert.equal(await (await css("textarea")).getAttribute("value"), remaining);
  await click(selectAll);
  await count("li input:checked", 1);
  await (await button("Restore to feed")).click();
  await count("li", 0);
  console.log(
    "Saved, copying three, completing two, manual copy and restore passed",
  );
  await click('a[href="#discover"]');
  const toggle = "input[name=recording]";
  assert.equal(await (await css(toggle)).isSelected(), false);
  await click(toggle);
  await css(toggle + ":checked");
  await d.get(root + "demo.html");
  await css("[data-tc-controls]");
  await d.executeScript(
    "document.querySelector('ytd-rich-item-renderer a[href*=tcJapan0001]').closest('ytd-rich-item-renderer').scrollIntoView({block:'center'})",
  );
  await d.sleep(1500);
  await d.get(root + "dashboard.html#discover");
  await css("li a[href*=tcJapan0001]");
  await click("li button");
  await wait(By.xpath('//p[contains(., "Added to Saved")]'));
  await (await button("Delete observations and stop recording")).click();
  await (await d.wait(until.alertIsPresent())).accept();
  await css(toggle + ":not(:checked)");
  await count("li", 0);
  // M5: candidate sources (topics, manual/evergreen links), Watch/Read views, revert switch & evaluation
  await click("details.m5-panel > summary");
  await (await css("input[name=topicLabel]")).sendKeys("Systems");
  await (await css("input[name=topicTerms]")).sendKeys("raft,distributed");
  await click("input[name=topicEvergreen]");
  await (await button("Add topic")).click();
  await (
    await css("input[name=manualUrl]")
  ).sendKeys("https://www.youtube.com/watch?v=tcManual001");
  await (
    await css("input[name=manualTitle]")
  ).sendKeys("Raft Distributed Systems Lecture");
  await (await css("input[name=manualChannel]")).sendKeys("MIT Systems");
  await (await css("input[name=manualMinutes]")).sendKeys("90");
  await click("input[name=manualEvergreen]");
  await (await button("Add link")).click();
  await css("li a[href*=tcManual001]");
  await click("select[name=formatView] option[value=read]");
  await count("li", 1);
  await click("select[name=formatView] option[value=watch]");
  await count("li", 0);
  await click("select[name=formatView] option[value=all]");
  await count("li", 1);
  await (await button("Revert to original order")).click();
  // The setting is saved before the dropdown updates.
  await d.wait(
    async () =>
      (await (await css("select[name=policyMode]")).getAttribute("value")) ===
      "chronological",
    5000,
  );
  await (await button("More")).click();
  await wait(By.xpath('//p[contains(., "Rated More like this")]'));
  await wait(
    By.xpath(
      '//details[contains(.,"Policy evaluation") and contains(.,"2 outcomes")]',
    ),
  );
  console.log("M5 topics, manual evergreen candidate, Watch/Read view, revert switch and evaluation passed");
  await click('a[href="#saved"]');
  await count("li", 1);
  console.log("Discover opt-in, visible card, save and deletion passed");
  await (await button("Transcript")).click();
  await (
    await css("dialog[open] textarea")
  ).sendKeys("00:13 日本語の研究結果です。まだ不明です。 <img src=x>");
  await (await button("Preview")).click();
  await wait(By.xpath('//dialog//p[contains(.,"Preview · not saved")]'));
  await (await button("Summarize")).click();
  await css("dialog .report");
  await count("dialog img", 0);
  const reportText = await (await css("dialog .report")).getText();
  assert.doesNotMatch(reportText, /<img/);
  assert.match(reportText, /No matching excerpt found\./);
  await (await wait(By.xpath('//dialog//button[.="Mark summarized"]'))).click();
  await count("li", 0);
  await click('a[href="#summaries"]');
  await d.navigate().refresh();
  await click("details.panel > summary");
  assert.match(await (await css(".report")).getText(), /00:13/);
  await click('a[href="#history"]');
  await click("li:has(a[href*=tcJapan0001]) > button:not(.secondary)");
  await click('a[href="#summaries"]');
  await count("details.panel", 1);
  await click('a[href="#sync"]');
  await css("input[type=password]");
  console.log(
    "Summary preview, completion, persistence, restore and Sync settings passed",
  );
  console.log("Firefox demo and cross-profile restore passed");
} catch (e) {
  console.error(
    await d.getCurrentUrl(),
    (await d.findElement(By.css("body")).getText()).slice(0, 650),
  );
  throw e;
} finally {
  await d.quit();
  await rm(downloads, { recursive: true, force: true });
}
