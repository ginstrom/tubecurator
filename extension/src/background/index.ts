import type { Change } from "../api";
import { execute } from "../db/store";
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
  const query = validate(message, caller(sender));
  if (query.type === "APPLY" || query.type === "UNDO") {
    const receipt = await execute(query);
    if (receipt.ok) broadcast({ ids: [receipt.state.videoId] });
    return receipt;
  }
  const result = await execute(query);
  if (query.type === "SET") broadcast({});
  return result;
}
