/** Tool calls that ask the user something; they always stay visible. */
export const QUESTIONS = new Set(["AskUserQuestion", "ExitPlanMode"]);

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
  question?: boolean;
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
  turn: string;
  /** foldable items in timeline order */
  items: { key: string; part: Part }[];
  thoughts: number;
  tools: number;
  kinds: Record<ToolKind, number>;
  failed: number;
  ms: number;
}

/**
 * Splits the timeline into turns and lists what may fold in each: every thought, and every tool call
 * that does not ask the user or ask permission. Assistant text never folds.
 */
export function classify(entries: readonly StreamEntry[], prefix = ""): TurnFold[] {
  const turns: TurnFold[] = [];
  const permitted = new Set(entries.filter((e) => e.type === "permission_requested").map((e) => e.callId));
  let turnId: string | undefined;
  let index = 0;
  let items: { key: string; part: Part; pos: number }[] = [];
  let calls = new Map<string, StreamEntry & { pos: number }>();

  const closeTurn = () => {
    const tools = [...calls.entries()].filter(([id, c]) => !c.question && !permitted.has(id));
    for (const [id, c] of tools) items.push({ key: keyOf.tool(id), part: "tool", pos: c.pos });
    const times = tools.map(([, c]) => c.at).filter((t): t is number => t !== undefined);
    const kinds: Record<ToolKind, number> = { read: 0, search: 0, edit: 0, bash: 0, agent: 0, other: 0 };
    for (const [, c] of tools) kinds[c.kind ?? "other"] += 1;
    const ordered = items.sort((a, b) => a.pos - b.pos).map(({ key, part }) => ({ key, part }));
    if (ordered.length)
      turns.push({
        turn: `${prefix}${index}`,
        items: ordered,
        thoughts: ordered.filter((i) => i.part === "thought").length,
        tools: tools.length,
        kinds,
        failed: tools.filter(([, c]) => c.failed).length,
        ms: times.length ? Math.max(...times) - Math.min(...times) : 0,
      });
    items = [];
    calls = new Map();
    index += 1;
  };

  entries.forEach((entry, pos) => {
    if (entry.type === "user_message" || (entry.turnId !== undefined && entry.turnId !== turnId)) closeTurn();
    if (entry.turnId !== undefined) turnId = entry.turnId;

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

export interface Header {
  turn: string;
  expanded: boolean;
  thoughts: number;
  tools: number;
  kinds: Record<ToolKind, number>;
  failed: number;
  ms: number;
}

export type Decision = { hide: true } | { header: Header };

/** What the transformers are bound to. `folding` is true once a timeline has loaded and tool calls are collapsed. */
export type FoldState = { decisions: ReadonlyMap<string, Decision>; folding: boolean };

/**
 * What one transformer does with one item: keep it, remove it, or draw the header in its place.
 * A still-streaming item the store has not classified yet is removed, so a new call never flashes in before it folds.
 */
export function resolveFold(state: FoldState, key: string, phase: "streaming" | "complete"): "keep" | "hide" | Header {
  const decision = state.decisions.get(key);
  if (!decision) return state.folding && phase === "streaming" ? "hide" : "keep";
  return "hide" in decision ? "hide" : decision.header;
}

/**
 * Per turn, when tool calls are hidden: the first folded item becomes the header row and the rest are removed.
 * Expanded, only the header item changes; the rest render as they would unfolded.
 */
export function decide(turns: readonly TurnFold[], showTools: boolean, expanded: ReadonlySet<string>) {
  const decisions = new Map<string, Decision>();
  if (showTools) return decisions;
  for (const t of turns) {
    const open = expanded.has(t.turn);
    const { items, ...counts } = t;
    decisions.set(items[0].key, { header: { ...counts, expanded: open } });
    if (!open) for (const i of items.slice(1)) decisions.set(i.key, { hide: true });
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
  other: (n) => plural(n, "other tool", "other tools"),
};

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export interface HeaderText {
  /** "Read 4 files, 3 searches, ran 2 commands" */
  label: string;
  /** "2m 10s · 5 thoughts" */
  detail: string;
  /** "1 failed", drawn in the danger colour */
  failed: string;
}

export function headerText(h: Header): HeaderText {
  const actions = h.tools ? (Object.keys(KIND_PHRASES) as ToolKind[]).filter((k) => h.kinds[k]).map((k) => KIND_PHRASES[k](h.kinds[k])) : [];
  const thoughts = h.thoughts ? plural(h.thoughts, "thought", "thoughts") : "";
  const first = actions.length ? actions.join(", ") : thoughts;
  const detail = [h.ms > 0 ? duration(h.ms) : "", actions.length ? thoughts : ""].filter(Boolean).join(" · ");
  return { label: first.charAt(0).toUpperCase() + first.slice(1), detail, failed: h.failed ? `${h.failed} failed` : "" };
}
