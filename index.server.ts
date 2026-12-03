import type { PluginServerContext } from "@getpaseo/plugin/server";
import { settings, settingsFeed } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const stored = server.registerSettings(settings);
  // Not async: a handler's promise settling would close the subscription.
  server.handle(settingsFeed, (_input, { push, signal }) => {
    const send = (state: Awaited<ReturnType<typeof stored.read>>) =>
      push({ showToolCalls: state.status === "ready" && state.values.showToolCalls });
    const stop = stored.subscribe(send);
    signal.addEventListener("abort", () => void stop(), { once: true });
    // An unreadable settings file reads as the default, folding on.
    void stored.read().then(send, () => push({ showToolCalls: false }));
  });
  return () => {};
}
