/** Tool calls that ask the user something or carry a message for them; they always stay visible. */
export const ALWAYS_VISIBLE = new Set(["AskUserQuestion", "ExitPlanMode"]);
/** Paseo relays messages between agents (sent, finished, needs permission) as calls with this id prefix. */
const RELAYED = "paseo-agent-message:";

export const alwaysVisible = (name: string, callId: string) => ALWAYS_VISIBLE.has(name) || callId.startsWith(RELAYED);

export type ToolKind = "read" | "search" | "edit" | "bash" | "agent" | "other";
export type Part = "thought" | "tool";

export interface StreamEntry {
  type: string;
  turnId?: string;
  /** reasoning text, merged across streamed chunks the way the host merges them */
  text?: string;
  /** tool_call and permission_requested entries */
  callId?: string;
  kind?: ToolKind;
  failed?: boolean;
  /** a call that asks the user something or relays a message; see alwaysVisible */
  visible?: boolean;
  at?: number;
}

const THOUGHT_KEY_CHARS = 64;

/** Keys shared by the classifier and the transformer, which sees only one item. */
export const keyOf = {
  // Thoughts have no id. The host hands transformers the accumulated text, so a prefix stays stable while one streams.
  thought: (text: string) => `thought:${text.slice(0, THOUGHT_KEY_CHARS)}`,
  tool: (callId: string) => `tool:${callId}`,
};

export interface TurnFold {
  /** stable across refetches of a different window: the turn id, or its first item's key */
  turn: string;
  /** the agent's working directory, so the opened first row can show paths relative to it like Paseo does */
  cwd?: string;
  /** foldable items in timeline order */
  items: { key: string; part: Part }[];
  /** calls in this turn that must stay visible: they ask the user something or asked permission */
  pinned: string[];
  thoughts: number;
  tools: number;
  kinds: Record<ToolKind, number>;
  failed: number;
  ms: number;
}

/**
 * Splits the timeline into turns and lists what may fold in each: every thought, and every tool call
 * that does not ask the user, carry a message, or ask permission. Assistant text never folds.
 */
export function classify(entries: readonly StreamEntry[], prefix = ""): TurnFold[] {
  const turns: TurnFold[] = [];
  const permitted = new Set(entries.filter((e) => e.type === "permission_requested").map((e) => e.callId));
  let turnId: string | undefined;
  let openTurnId: string | undefined;
  let items: { key: string; part: Part; pos: number }[] = [];
  let calls = new Map<string, StreamEntry & { pos: number }>();

  const closeTurn = () => {
    const pinnedIds = new Set([...calls.entries()].filter(([id, c]) => c.visible || permitted.has(id)).map(([id]) => id));
    const tools = [...calls.entries()].filter(([id]) => !pinnedIds.has(id));
    for (const [id, c] of tools) items.push({ key: keyOf.tool(id), part: "tool", pos: c.pos });
    const times = tools.map(([, c]) => c.at).filter((t): t is number => t !== undefined);
    const kinds: Record<ToolKind, number> = { read: 0, search: 0, edit: 0, bash: 0, agent: 0, other: 0 };
    for (const [, c] of tools) kinds[c.kind ?? "other"] += 1;
    const ordered = items.sort((a, b) => a.pos - b.pos).map(({ key, part }) => ({ key, part }));
    if (ordered.length || pinnedIds.size)
      turns.push({
        turn: `${prefix}${openTurnId ?? ordered[0]?.key ?? keyOf.tool([...pinnedIds][0])}`,
        items: ordered,
        pinned: [...pinnedIds].map(keyOf.tool),
        thoughts: ordered.filter((i) => i.part === "thought").length,
        tools: tools.length,
        kinds,
        failed: tools.filter(([, c]) => c.failed).length,
        ms: times.length ? Math.max(...times) - Math.min(...times) : 0,
      });
    items = [];
    calls = new Map();
    openTurnId = undefined;
  };

  entries.forEach((entry, pos) => {
    if (entry.type === "user_message" || (entry.turnId !== undefined && entry.turnId !== turnId)) closeTurn();
    if (entry.turnId !== undefined) {
      turnId = entry.turnId;
      openTurnId ??= entry.turnId;
    }

    if (entry.type === "reasoning" && entry.text) {
      items.push({ key: keyOf.thought(entry.text), part: "thought", pos });
    } else if (entry.type === "tool_call") {
      if (!entry.callId) return;
      // live updates resend the same callId as it runs and completes; the latest state wins
      const prev = calls.get(entry.callId);
      const at = prev?.at !== undefined && entry.at !== undefined ? Math.max(prev.at, entry.at) : (entry.at ?? prev?.at);
      calls.set(entry.callId, { ...entry, at, pos: prev?.pos ?? pos });
    }
  });
  closeTurn();
  return turns;
}

/**
 * Rebuilds an agent's entries after a fetch: the fetched snapshot, permission requests seen live (a fetch
 * drops resolved ones), and live calls and thoughts that arrived while the fetch was in flight and are
 * not in the snapshot yet. Other live entries are dropped; a duplicated user message would split a turn.
 */
export function mergeLive(fetched: StreamEntry[], previous: readonly StreamEntry[], live: readonly StreamEntry[]): StreamEntry[] {
  const calls = new Set(fetched.flatMap((e) => (e.type === "tool_call" && e.callId ? [e.callId] : [])));
  const thoughts = new Set(fetched.flatMap((e) => (e.type === "reasoning" && e.text ? [keyOf.thought(e.text)] : [])));
  const permissions = previous.filter((e) => e.type === "permission_requested");
  const late = live.filter(
    (e) =>
      (e.type === "tool_call" && e.callId !== undefined && !calls.has(e.callId)) ||
      (e.type === "reasoning" && e.text !== undefined && !thoughts.has(keyOf.thought(e.text))),
  );
  return [...fetched, ...permissions, ...late];
}

export interface Header {
  turn: string;
  cwd?: string;
  expanded: boolean;
  thoughts: number;
  tools: number;
  kinds: Record<ToolKind, number>;
  failed: number;
  ms: number;
}

export type Decision = { hide: true } | { show: true } | { header: Header };

/** What the transformers are bound to. `folding` is true once a timeline has loaded and tool calls are collapsed. */
export type FoldState = { decisions: ReadonlyMap<string, Decision>; folding: boolean };

/**
 * What one transformer does with one item: keep it, remove it, or draw the header in its place.
 * A still-streaming item the store has not classified yet is removed, so a new call never flashes in before it folds.
 */
export function resolveFold(state: FoldState, key: string, phase: "streaming" | "complete"): "keep" | "hide" | Header {
  const decision = state.decisions.get(key);
  if (!decision) return state.folding && phase === "streaming" ? "hide" : "keep";
  if ("show" in decision) return "keep";
  return "hide" in decision ? "hide" : decision.header;
}

/**
 * Per turn, when tool calls are hidden: one folded item becomes the header row and the rest are removed.
 * Collapsed, the header sits on the first tool call when there is one, since a call's key never changes
 * while a thought's does until its text passes the key length. Expanded, it moves to the turn's first
 * item so it stays above everything it opened, and the rest are shown explicitly, so calls still
 * running in an open turn are not held back.
 * Pinned calls are shown explicitly for the same reason.
 */
/** A fold replaces its rows with one header, so turns with fewer rows than this are left as they are. */
export const MIN_FOLD_ITEMS = 3;

export function decide(turns: readonly TurnFold[], showTools: boolean, expanded: ReadonlySet<string>) {
  const decisions = new Map<string, Decision>();
  if (showTools) return decisions;
  // Thought keys are text prefixes and transformers cannot tell agents apart, so one key can belong to
  // several turns. A shared key never carries a header, and showing it wins over hiding it.
  const owners = new Map<string, number>();
  for (const t of turns) for (const i of t.items) owners.set(i.key, (owners.get(i.key) ?? 0) + 1);
  const set = (key: string, decision: Decision) => {
    const existing = decisions.get(key);
    if (!existing || ("hide" in existing && "show" in decision)) decisions.set(key, decision);
  };
  for (const t of turns) {
    const open = expanded.has(t.turn);
    const { items, pinned, ...counts } = t;
    for (const key of pinned) set(key, { show: true });
    if (items.length < MIN_FOLD_ITEMS) {
      for (const i of items) set(i.key, { show: true });
      continue;
    }
    const candidates = items.filter((i) => owners.get(i.key) === 1);
    const head = open ? candidates[0] : (candidates.find((i) => i.part === "tool") ?? candidates[0]);
    // with nowhere safe to put a header, the turn stays unfolded rather than hidden without one
    if (head) decisions.set(head.key, { header: { ...counts, expanded: open } });
    for (const i of items) if (i !== head) set(i.key, open || !head ? { show: true } : { hide: true });
  }
  return decisions;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const KIND_PHRASES: Record<ToolKind, (n: number) => string> = {
  read: (n) => `read ${plural(n, "file", "files")}`,
  search: (n) => plural(n, "search", "searches"),
  edit: (n) => plural(n, "edit", "edits"),
  bash: (n) => `ran ${plural(n, "command", "commands")}`,
  agent: (n) => plural(n, "agent", "agents"),
  other: (n) => plural(n, "more tool", "more tools"),
};

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export interface HeaderText {
  /** "Read 4 files, 3 searches, ran 2 commands" */
  label: string;
  /** "2m 10s · 5 thoughts · 1 failed" */
  detail: string;
}

export function headerText(h: Header): HeaderText {
  const kinds = h.tools ? (Object.keys(KIND_PHRASES) as ToolKind[]).filter((k) => h.kinds[k]) : [];
  // "more tools" only reads right after named kinds; on its own the calls are just tools
  const actions = kinds.map((k) => (k === "other" && kinds.length === 1 ? `used ${plural(h.kinds.other, "tool", "tools")}` : KIND_PHRASES[k](h.kinds[k])));
  const thoughts = h.thoughts ? plural(h.thoughts, "thought", "thoughts") : "";
  const first = actions.length ? actions.join(", ") : thoughts;
  const detail = [h.ms >= 1000 ? duration(h.ms) : "", actions.length ? thoughts : "", h.failed ? `${h.failed} failed` : ""].filter(Boolean).join(" · ");
  return { label: first.charAt(0).toUpperCase() + first.slice(1), detail };
}
