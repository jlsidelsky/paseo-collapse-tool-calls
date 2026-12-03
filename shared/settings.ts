import { defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const settings = defineSettings({
  id: "quiet-timeline",
  scope: "host",
  version: 1,
  schema: z.object({ showToolCalls: z.boolean().default(false) }),
});

/** Streams this host's setting to the app, so the fold follows it without any row having to mount. */
export const settingsFeed = defineSubscription({
  name: "fold.settings",
  input: z.object({}),
  event: z.object({ showToolCalls: z.boolean() }),
});
