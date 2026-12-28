import { Builder, By, Key, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { download } from "geckodriver";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const uuid = "641ed510-2945-4390-9600-959f17039b59";
const root = "moz-extension://" + uuid + "/";
const options = new firefox.Options()
  .addArguments("-headless")
  .setPreference(
    "extensions.webextensions.uuids",
    JSON.stringify({ "tubecurator@personal.invalid": uuid }),
  )
  .setPreference("layout.css.devPixelsPerPx", "1.25")
  .setPreference("ui.systemUsesDarkTheme", 1)
  .setPreference("intl.accept_languages", "ja,en");
if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
const service = new firefox.ServiceBuilder(
  process.env.GECKODRIVER || (await download()),
).addArguments("--allow-system-access");
const d = await new Builder()
  .forBrowser("firefox")
  .setFirefoxOptions(options)
  .setFirefoxService(service)
  .build();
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
  await count("[data-tc-controls]", 7);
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
 if(document.querySelectorAll('[data-tc-controls]').length===207){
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
  const restore = await button("Restore to feed");
  assert.match(await (await css("body")).getText(), /Music industry economics/);
  await restore.click();
  await count("li", 0);
  const dashboard = await d.getWindowHandle();
  await d.switchTo().window(demo);
  await hidden(4);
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
  await count("[data-tc-controls]", 207);
  await d.switchTo().window(dashboard);
  await click("input[name=hideShorts]");
  await d.switchTo().window(demo);
  await hidden(2);
  await count("ytd-rich-section-renderer[data-tc-hidden]", 0);
  await d.navigate().refresh();
  await hidden(2);
  await count("[data-tc-controls]", 5);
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
  console.log("Firefox demo passed");
} catch (e) {
  console.error(
    await d.getCurrentUrl(),
    (await d.findElement(By.css("body")).getText()).slice(0, 650),
  );
  throw e;
} finally {
  await d.quit();
}
