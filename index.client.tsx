import type { PluginClientContext, PluginSidebarItemProps, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useHosts, useSettings } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { z } from "zod";
import { closeAll, onFoldState, setShowTools, toggle, watchAgents } from "./client/store";
import { type FoldState, type Header, headerText, keyOf, alwaysVisible, resolveFold } from "./shared/classify";
import { settings, settingsFeed } from "./shared/settings";

const HEADER = "fold-header";
const selfSchema = z.object({
  part: z.enum(["thought", "tool"]),
  text: z.string(),
  detail: z.string().optional(),
  /** what opening the row shows: a thought's text, or a call's output, diff, or error */
  body: z.string().optional(),
  icon: z.string().optional(),
  failed: z.boolean().optional(),
});
type Self = z.infer<typeof selfSchema>;
const headerSchema = z.object({ header: z.custom<Header>((v) => typeof v === "object" && v !== null), self: selfSchema });

// Mirrors the host's native tool row: 12px icon in a 22px slot, 14px muted label, 8/4 padding.
const ROW = { flexDirection: "row", alignItems: "center", marginHorizontal: -13, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 } as const;
const SLOT = { width: 22, height: 22, alignItems: "center", justifyContent: "center", marginRight: 4 } as const;

/**
 * Paseo spaces any plugin row 16px from its neighbours but its own tool rows only 0-4px from theirs
 * (app agent-stream/spacing.ts), so the header pulls itself back to the native gap.
 */
const NATIVE_GAP_CORRECTION = -12;

function FoldHeader({ item, theme }: PluginTimelineItemProps<z.infer<typeof headerSchema>>) {
  const [hovered, setHovered] = useState(false);
  const { header, self } = item.data;
  const { label, detail } = headerText(header);
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ marginVertical: NATIVE_GAP_CORRECTION }}>
      <Pressable
        onPress={() => toggle(header.turn)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        accessibilityRole="button"
        style={{ ...ROW, backgroundColor: hovered || header.expanded ? theme.colors.surface1 : "transparent" }}
      >
        <View style={SLOT}>
          <Icon name={header.expanded ? "ChevronDown" : "ChevronRight"} size={12} color={hovered ? theme.colors.foreground : muted} />
        </View>
        <Text numberOfLines={1} style={{ color: hovered ? theme.colors.foreground : muted, fontSize: 14, flexShrink: 0 }}>
          {label}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={{ color: muted, fontSize: 14, marginLeft: 8, opacity: 0.7, flexShrink: 1 }}>
            {detail}
          </Text>
        ) : null}
      </Pressable>
      {header.expanded ? <SelfRow self={self} cwd={header.cwd} theme={theme} /> : null}
    </View>
  );
}

/**
 * The header replaces its own item, so when the turn is open it redraws that item the way the host
 * would, including opening it to read the thought or the call's output.
 */
function SelfRow({ self, cwd, theme }: { self: Self; cwd?: string; theme: PluginTimelineItemProps["theme"] }) {
  const detail = cwd && self.detail?.startsWith(`${cwd}/`) ? self.detail.slice(cwd.length + 1) : self.detail;
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const muted = theme.colors.foregroundMuted;
  const icon = self.part === "thought" ? "Brain" : self.failed ? "TriangleAlert" : (self.icon ?? "Wrench");
  return (
    <View style={{ marginTop: 4 }}>
      <Pressable
        disabled={!self.body}
        onPress={() => setOpen(!open)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        accessibilityRole="button"
        style={{ ...ROW, backgroundColor: open || (hovered && self.body) ? theme.colors.surface1 : "transparent" }}
      >
        <View style={SLOT}>
          <Icon name={icon} size={12} color={self.failed ? theme.colors.statusDanger : muted} />
        </View>
        <Text numberOfLines={1} style={{ color: muted, fontSize: 14, flexShrink: 0 }}>
          {self.part === "thought" ? "Thinking" : self.text}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={{ color: muted, fontSize: 14, marginLeft: 8, flexShrink: 1 }}>
            {detail}
          </Text>
        ) : null}
      </Pressable>
      {open && self.body ? (
        <Text
          selectable
          style={{
            color: muted,
            fontSize: 13,
            marginTop: 4,
            padding: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            fontFamily: self.part === "tool" ? MONO : undefined,
          }}
        >
          {self.body}
        </Text>
      ) : null}
    </View>
  );
}

/** The setting is per host; with several hosts the row names the one it changes. */
function CollapseToolsToggle({ host }: PluginSidebarItemProps) {
  const state = useSettings(settings);
  const several = useHosts().length > 1;
  if (state.status !== "ready") return null;
  const collapsed = !state.values.showToolCalls;
  return (
    <SidebarRow
      icon={collapsed ? "EyeOff" : "Eye"}
      label={`Collapse tool calls: ${collapsed ? "on" : "off"}${several ? ` (${host.label})` : ""}`}
      onPress={() => void state.save({ ...state.values, showToolCalls: collapsed }, state.revision)}
    />
  );
}

const TOOL_ICONS: Record<string, string> = { shell: "SquareTerminal", read: "Eye", edit: "Pencil", write: "Pencil", search: "Search", fetch: "Globe", sub_agent: "Bot" };
/** The names Paseo's own rows show for these detail types; other tools keep their own name. */
const TOOL_NAMES: Record<string, string> = { shell: "Shell", read: "Read", edit: "Edit", write: "Write", search: "Search", fetch: "Fetch" };

const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

/** Long enough to read a result, short enough to keep the header's item data small. */
const BODY_CHARS = 4000;

function clip(text: string) {
  return text.length > BODY_CHARS ? `${text.slice(0, BODY_CHARS)}\n…` : text;
}

function errorText(error: unknown) {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "content" in error && typeof error.content === "string") return error.content;
  return undefined;
}

function toolSelf(name: string, detail: { type: string } & Record<string, unknown>, failed: boolean, error: unknown): Self {
  const value = [detail.command, detail.filePath, detail.query, detail.url, detail.description, detail.label].find((v) => typeof v === "string");
  const body = [failed ? errorText(error) : undefined, detail.unifiedDiff, detail.output, detail.content, detail.result].find(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  const icon = TOOL_ICONS[detail.type];
  // plugin item data must be JSON: an undefined field makes the host reject the whole item
  return {
    part: "tool",
    text: TOOL_NAMES[detail.type] ?? name,
    failed,
    ...(icon ? { icon } : {}),
    ...(typeof value === "string" ? { detail: value.slice(0, 200) } : {}),
    ...(body ? { body: clip(body) } : {}),
  };
}

/** `[]` removes the item with no row or gap; the host gives every plugin item row spacing, even an empty one. */
function fold(state: FoldState, key: string, phase: "streaming" | "complete", self: Self) {
  const result = resolveFold(state, key, phase);
  if (result === "keep") return undefined;
  if (result === "hide") return { items: [] };
  return { items: [{ type: "plugin" as const, kind: HEADER, version: 1, data: { header: { ...result }, self } }] };
}

function registerTransformers(client: PluginClientContext, state: FoldState) {
  return [
    client.addTimelineTransformer({
      id: "fold-thoughts",
      query: { itemType: "reasoning" },
      transform: ({ item, phase }) => fold(state, keyOf.thought(item.text), phase, { part: "thought", text: "Thinking", ...(item.text ? { body: clip(item.text) } : {}) }),
    }),
    client.addTimelineTransformer({
      id: "fold-tools",
      query: { itemType: "tool_call" },
      transform: ({ item, phase }) =>
        alwaysVisible(item.name, item.callId) ? undefined : fold(state, keyOf.tool(item.callId), phase, toolSelf(item.name, item.detail, item.status === "failed", item.error)),
    }),
  ];
}

export default function contribute(client: PluginClientContext) {
  let transformers = registerTransformers(client, { decisions: new Map(), folding: false });
  // Transformers must be pure, so each fold change swaps in transformers bound to the new state.
  onFoldState((state) => {
    for (const cleanup of transformers) void cleanup();
    transformers = registerTransformers(client, state);
  });
  const feed = client.subscribe(settingsFeed, {}, (event) => setShowTools(event.showToolCalls));
  watchAgents(client.paseo);
  const cleanups = [
    () => feed.release(),
    client.addTimelineRenderer({ kind: HEADER, version: 1, schema: headerSchema, Component: FoldHeader }),
    client.addSidebarFooterItem({ id: "show-tools", title: "Collapse tool calls", Component: CollapseToolsToggle }),
  ];
  return async () => {
    closeAll();
    for (const cleanup of [...transformers, ...cleanups]) await cleanup();
  };
}
