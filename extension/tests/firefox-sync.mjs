import { Builder, By, until } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import { download } from "geckodriver";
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
// Only the disposable loopback fixture uses a self-signed certificate.
const port = Number(process.env.TC_TEST_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
options.setAcceptInsecureCerts(true);
for (const name of ["mac", "pc"]) {
  const d = await launch();
  const css = async (s) => d.wait(until.elementLocated(By.css(s)), 5000);
  try {
    await d.installWebExtension(resolve("dist"), { permanent: false });
    await d.get(root + "dashboard.html#sync");
    if (name === "mac") {
      for (const [expectedRevision, intent] of [
        "save",
        "more",
        { tags: ["interview", "音楽"] },
      ].entries()) {
        const result = await d.executeScript(
          `return browser.runtime.sendMessage({
            type:"APPLY", intent:arguments[0], expectedRevision:arguments[1],
            actionId:crypto.randomUUID(), video:{
              videoId:"tcPodcast01",title:"Interview",channel:"Example",
              channelHandle:"@音楽",uploadAge:"3 日前",durationSec:3600
            }
          })`,
          intent,
          expectedRevision,
        );
        assert.equal(result.ok, true);
      }
      await d.executeScript(
        'return browser.runtime.sendMessage({type:"SET",key:"hideMixes",value:false})',
      );
    }
    const origin = await css("input[type=url]");
    await d.wait(until.elementIsEnabled(origin), 5000);
    await origin.sendKeys("https://127.0.0.1:" + port);
    await (await css("input:not([type])")).sendKeys(name);
    await (await css("input[type=password]")).sendKeys(name.repeat(32));
    await (await css("fieldset button")).click();
    await d.setContext("chrome");
    await d.wait(
      () =>
        d.executeScript(
          'const prompt=document.querySelector("#addon-webext-permissions-notification");if(prompt?.getBoundingClientRect().height&&!prompt.button.disabled){prompt.button.click();return true}return false',
        ),
      8000,
    );
    await d.setContext("content");
    await d.wait(
      async () =>
        (await (await css("[role=status]")).getText()).includes(
          "Sync finished",
        ),
      8000,
    );
    assert.equal(
      await d.executeScript(
        'return browser.runtime.sendMessage({type:"LOOKUP",ids:[]}).then(r=>r.settings.hideMixes)',
      ),
      false,
    );
    const { items } = await d.executeScript(
      'return browser.runtime.sendMessage({type:"LIST",saved:true})',
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].state.rating, 1);
    assert.deepEqual(items[0].state.tags, ["interview", "音楽"]);
    assert.equal(items[0].video.channelHandle, "@音楽");
    assert.equal(items[0].video.uploadAge, "3 日前");
  } finally {
    await d.quit();
  }
}
