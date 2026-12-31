import { synchronize } from "../db/sync";
import type { Change } from "../api";
import { execute, prune } from "../db/store";
import { classify, validate } from "./validate";

const ports = new Set<browser.runtime.Port>();
function caller(sender?: browser.runtime.MessageSender) {
  if (sender?.id === browser.runtime.id && sender.url && !sender.frameId) {
    return classify(sender.url, browser.runtime.getURL(""));
  }
}
browser.runtime.onConnect.addListener((port) => {
  if (port.name !== "home" || !caller(port.sender)) {
    port.disconnect();
    return;
  }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
});
function broadcast(change: Change) {
  for (const port of ports) {
    try {
      port.postMessage(change);
    } catch {
      ports.delete(port);
    }
  }
}
browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "COUNTS" || message?.type === "REVEAL") return;
  return handle(message, sender);
});
async function handle(message: unknown, sender: browser.runtime.MessageSender) {
  if (
    (message as { type?: string })?.type === "SYNC" &&
    caller(sender) === "page"
  )
    return runSync();
  const query = validate(message, caller(sender));
  if (
    query.type === "OBSERVE" &&
    (sender.tab?.incognito !== false || !sender.tab.active)
  )
    return false;
  if (query.type === "APPLY" || query.type === "UNDO") {
    const receipt = await execute(query);
    if (receipt.ok) broadcast({ ids: [receipt.state.videoId] });
    return receipt;
  }
  const result = await execute(query);
  if (
    query.type === "RECORDING" ||
    query.type === "ERASE" ||
    query.type === "SET" ||
    query.type === "IMPORT" ||
    query.type === "RULE"
  )
    broadcast({});
  return result;
}
void prune().catch(() => console.warn("Could not expire old observations."));

let current: Promise<void> | undefined;
function runSync() {
  return (current ??= synchronize(undefined, () => broadcast({})).finally(
    () => {
      current = undefined;
    },
  ));
}
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "sync") void runSync().catch(() => {});
});
browser.runtime.onStartup.addListener(() => {
  browser.alarms.create("sync", { periodInMinutes: 5 });
  void runSync().catch(() => {});
});
browser.runtime.onInstalled.addListener(() =>
  browser.alarms.create("sync", { periodInMinutes: 5 }),
);
