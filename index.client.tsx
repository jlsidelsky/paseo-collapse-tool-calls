import type { PluginClientContext, PluginSidebarItemProps, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { usePaseo, useSettings } from "@getpaseo/plugin/client";
import { Icon, Markdown, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useRevealedText } from "@getpaseo/plugin/client/react-native";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { closeAll, onFoldState, openStream, setShowTools, toggle } from "./client/store";
import { type FoldState, type Header, headerText, keyOf, QUESTIONS, resolveFold } from "./shared/classify";
import { settings } from "./shared/settings";

const TEXT = "assistant-text";
const HEADER = "fold-header";
const textSchema = z.object({ text: z.string(), phase: z.enum(["streaming", "complete"]), messageId: z.string().optional() });
const selfSchema = z.object({ part: z.enum(["thought", "tool"]), text: z.string(), detail: z.string().optional(), icon: z.string().optional(), failed: z.boolean().optional() });
type Self = z.infer<typeof selfSchema>;
const headerSchema = z.object({ header: z.custom<Header>((v) => typeof v === "object" && v !== null), self: selfSchema });

/** Opens the agent's stream and feeds the fold settings to the store. */
function useFoldSource(agentId: string) {
  const paseo = usePaseo();
  const state = useSettings(settings);
  openStream(paseo, agentId);
  const tools = state.status === "ready" && state.values.showToolCalls;
  useEffect(() => setShowTools(tools), [tools]);
}

function AssistantText({ agentId, item }: PluginTimelineItemProps<z.infer<typeof textSchema>>) {
  useFoldSource(agentId);
  return <Markdown>{useRevealedText(item.data.text, item.data.phase)}</Markdown>;
}

// Mirrors the host's native tool row: 12px icon in a 22px slot, 14px muted label, 8/4 padding.
const ROW = { flexDirection: "row", alignItems: "center", marginHorizontal: -13, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 } as const;
const SLOT = { width: 22, height: 22, alignItems: "center", justifyContent: "center", marginRight: 4 } as const;

function FoldHeader({ agentId, item, theme }: PluginTimelineItemProps<z.infer<typeof headerSchema>>) {
  useFoldSource(agentId);
  const [hovered, setHovered] = useState(false);
  const { header, self } = item.data;
  const { label, detail, failed } = headerText(header);
  const muted = theme.colors.foregroundMuted;
  return (
    <View>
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
        {failed ? <Text style={{ color: theme.colors.statusDanger, fontSize: 14, marginLeft: 8, flexShrink: 0 }}>{failed}</Text> : null}
      </Pressable>
      {header.expanded ? <SelfRow self={self} theme={theme} /> : null}
    </View>
  );
}

/** The header replaces its own item, so when the turn is open it redraws that item the way the host would. */
function SelfRow({ self, theme }: { self: Self; theme: PluginTimelineItemProps["theme"] }) {
  const muted = theme.colors.foregroundMuted;
  const icon = self.part === "thought" ? "Brain" : self.failed ? "TriangleAlert" : (self.icon ?? "Wrench");
  return (
    <View style={{ ...ROW, marginTop: 4 }}>
      <View style={SLOT}>
        <Icon name={icon} size={12} color={self.failed ? theme.colors.statusDanger : muted} />
      </View>
      <Text numberOfLines={1} style={{ color: muted, fontSize: 14, flexShrink: 0 }}>
        {self.part === "thought" ? "Thinking" : self.text}
      </Text>
      {self.detail ? (
        <Text numberOfLines={1} style={{ color: muted, fontSize: 14, marginLeft: 8, flexShrink: 1 }}>
          {self.detail}
        </Text>
      ) : null}
    </View>
  );
}

function CollapseToolsToggle(_: PluginSidebarItemProps) {
  const state = useSettings(settings);
  if (state.status !== "ready") return null;
  const collapsed = !state.values.showToolCalls;
  return (
    <SidebarRow
      icon={collapsed ? "EyeOff" : "Eye"}
      label={`Collapse tool calls: ${collapsed ? "on" : "off"}`}
      onPress={() => void state.save({ ...state.values, showToolCalls: collapsed }, state.revision)}
    />
  );
}

const TOOL_ICONS: Record<string, string> = { shell: "SquareTerminal", read: "FileText", edit: "Pencil", write: "Pencil", search: "Search", fetch: "Globe", sub_agent: "Bot" };

function toolSelf(name: string, detail: { type: string } & Record<string, unknown>, failed: boolean): Self {
  const value = [detail.command, detail.filePath, detail.query, detail.url, detail.description, detail.label].find((v) => typeof v === "string");
  const icon = TOOL_ICONS[detail.type];
  // plugin item data must be JSON: an undefined field makes the host reject the whole item
  return { part: "tool", text: name, failed, ...(icon ? { icon } : {}), ...(typeof value === "string" ? { detail: value.slice(0, 200) } : {}) };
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
      // Never folds: drawing assistant text is what mounts a component that opens the agent's stream.
      id: "open-stream",
      query: { itemType: "assistant_message" },
      transform: ({ item, phase }) => ({
        items: [{ type: "plugin", kind: TEXT, version: 1, data: { text: item.text, phase, ...(item.messageId ? { messageId: item.messageId } : {}) } }],
      }),
    }),
    client.addTimelineTransformer({
      id: "fold-thoughts",
      query: { itemType: "reasoning" },
      transform: ({ item, phase }) => fold(state, keyOf.thought(item.text), phase, { part: "thought", text: item.text }),
    }),
    client.addTimelineTransformer({
      id: "fold-tools",
      query: { itemType: "tool_call" },
      transform: ({ item, phase }) =>
        QUESTIONS.has(item.name) ? undefined : fold(state, keyOf.tool(item.callId), phase, toolSelf(item.name, item.detail, item.status === "failed")),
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
  const cleanups = [
    client.addTimelineRenderer({ kind: TEXT, version: 1, schema: textSchema, Component: AssistantText }),
    client.addTimelineRenderer({ kind: HEADER, version: 1, schema: headerSchema, Component: FoldHeader }),
    client.addSidebarFooterItem({ id: "show-tools", title: "Collapse tool calls", Component: CollapseToolsToggle }),
  ];
  return async () => {
    closeAll();
    for (const cleanup of [...transformers, ...cleanups]) await cleanup();
  };
}
