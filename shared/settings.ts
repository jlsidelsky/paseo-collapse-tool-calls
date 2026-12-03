import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const settings = defineSettings({
  id: "quiet-timeline",
  scope: "host",
  version: 1,
  schema: z.object({ showToolCalls: z.boolean().default(false) }),
});
