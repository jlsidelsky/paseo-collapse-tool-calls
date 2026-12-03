import type { PaseoApi } from "@getpaseo/client";
import { alwaysVisible, classify, mergeLive, decide, type FoldState, type StreamEntry, type ToolKind, type TurnFold } from "../shared/classify";

const KINDS: Record<string, ToolKind> = {
  read: "read",
  search: "search",
  fetch: "search",
  edit: "edit",
  write: "edit",
  shell: "bash",
  sub_agent: "agent",
};

type Item = { type: string; text?: unknown; callId?: unknown; name?: unknown; status?: unknown; detail?: unknown };

function toEntry(item: Item, turnId?: string, timestamp?: string): StreamEntry {
  const detail = item.detail as { type?: string } | undefined;
  return {
    type: item.type,
    turnId,
    text: item.type === "reasoning" && typeof item.text === "string" ? item.text : undefined,
    callId: typeof item.callId === "string" ? item.callId : undefined,
    kind: KINDS[detail?.type ?? ""] ?? "other",
    failed: item.status === "failed",
    visible: typeof item.name === "string" && typeof item.callId === "string" && alwaysVisible(item.name, item.callId),
    at: timestamp ? Date.parse(timestamp) : undefined,
  };
}

type Stream = { entries: StreamEntry[]; turns: TurnFold[]; loaded: boolean; cwd?: string; unsubscribe?: () => void };

const streams = new Map<string, Stream>();
const expanded = new Set<string>();
let showTools = false;
let signature = "";
let onChange: (state: FoldState) => void = () => {};
let scheduled = false;

/** The transformers read the fold state; the host only re-runs them when they are re-registered. */
export function onFoldState(listener: (state: FoldState) => void) {
  onChange = listener;
}

/**
 * Re-registering transformers re-projects every open timeline. Changes to what is hidden, shown, or
 * carries the header apply at once, so nothing waits visible; changes only to a header's counts wait
 * for a short batch.
 */
const BATCH_MS = 150;
let shape = "";
let pending: ReturnType<typeof setTimeout> | undefined;

function recompute() {
  if (scheduled) return;
  scheduled = true;
  void Promise.resolve().then(() => {
    scheduled = false;
    const decisions = decide([...streams.values()].flatMap((s) => s.turns), showTools, expanded);
    const folding = !showTools && [...streams.values()].some((s) => s.loaded);
    const next = JSON.stringify([folding, ...decisions]);
    if (next === signature) return;
    const nextShape = JSON.stringify([folding, ...[...decisions].map(([key, d]) => [key, "header" in d ? d.header.expanded : "hide" in d])]);
    const apply = () => {
      pending = undefined;
      signature = next;
      shape = nextShape;
      onChange({ decisions, folding });
    };
    if (pending !== undefined) clearTimeout(pending);
    if (nextShape !== shape) apply();
    else pending = setTimeout(apply, BATCH_MS);
  });
}

/** Ends every timeline subscription and forgets all state, so a reloaded plugin starts clean. */
export function closeAll() {
  unwatch?.();
  unwatch = undefined;
  for (const stream of streams.values()) stream.unsubscribe?.();
  streams.clear();
  expanded.clear();
  if (pending !== undefined) clearTimeout(pending);
  signature = "";
  shape = "";
  onChange = () => {};
}

export function setShowTools(next: boolean) {
  if (next === showTools) return;
  showTools = next;
  recompute();
}

export function toggle(turn: string) {
  if (!expanded.delete(turn)) expanded.add(turn);
  recompute();
}

function publish(stream: Stream, agentId: string) {
  const { cwd } = stream;
  // plugin item data must be JSON, so an unknown cwd is left out rather than set to undefined
  stream.turns = classify(stream.entries, `${agentId}/`).map((t) => (cwd ? { ...t, cwd } : t));
  recompute();
}

/** Recent whole turns per agent; older turns stay unfolded. */
const FETCH_LIMIT = 300;
/** Agents watched when the plugin starts: running ones, and ones active this recently. */
const RECENT_MS = 24 * 60 * 60 * 1000;
const WATCH_LIMIT = 30;

/** Permission requests name their call differently per provider: Claude by `toolUseId`, Codex by `itemId` or a prefixed id. */
function permissionCallId(request: { id: string; metadata?: Record<string, unknown> | null }) {
  const meta = request.metadata ?? {};
  for (const value of [meta.toolUseId, meta.itemId]) if (typeof value === "string") return value;
  return request.id.replace(/^permission-/, "");
}

export function openStream(paseo: PaseoApi, agentId: string, cwd?: string) {
  if (streams.has(agentId)) return;
  const stream: Stream = { entries: [], turns: [], loaded: false, ...(cwd ? { cwd } : {}) };
  streams.set(agentId, stream);
  const timeline = paseo.agents.ref(agentId).timeline;
  // Only the newest fetch applies; an older one finishing late would roll the timeline back.
  let generation = 0;
  const forget = () => {
    if (streams.get(agentId) === stream) forgetAgent(agentId);
  };

  const load = () => {
    const gen = ++generation;
    const before = stream.entries;
    const start = before.length;
    return timeline
      .refetch({ direction: "tail", limit: FETCH_LIMIT, wholeTurns: true, projection: "projected" })
      .then((page) => {
        if (streams.get(agentId) !== stream || gen !== generation) return;
        if (page.error) throw new Error(String(page.error));
        const fetched = page.entries.map((entry) => toEntry(entry.item, entry.turnId ?? undefined, entry.timestamp));
        // events that arrived while the fetch was in flight; the snapshot may predate them
        const live = stream.entries === before ? before.slice(start) : [];
        stream.entries = mergeLive(fetched, stream.entries, live);
        stream.loaded = true;
        publish(stream, agentId);
      })
      .catch((error: unknown) => {
        // Forgotten, the agent is opened again on its next status change.
        console.warn("[quiet-timeline] timeline fetch failed; this agent does not fold until it runs again", error);
        forget();
      });
  };

  stream.unsubscribe = timeline.subscribe((update) => {
    const event = update.event;
    const entries = stream.entries;
    if (event.type === "timeline") {
      const entry = toEntry(event.item, event.turnId, "timestamp" in update ? update.timestamp : undefined);
      const last = entries[entries.length - 1];
      // streamed thinking arrives in chunks; the host shows consecutive chunks as one thought
      if (entry.type === "reasoning" && last?.type === "reasoning" && (entry.turnId ?? last.turnId) === last.turnId) {
        entries[entries.length - 1] = { ...last, text: `${last.text ?? ""}${entry.text ?? ""}` };
      } else {
        entries.push(entry);
      }
      publish(stream, agentId);
    } else if (event.type === "permission_requested") {
      const entry = { type: event.type, callId: permissionCallId(event.request) };
      entries.push(entry);
      publish(stream, agentId);
    } else if (event.type === "replacement" || event.type === "subscription_restored" || event.type === "turn_completed") {
      void load();
    } else if (event.type === "error") {
      forget();
    }
  });
  void load();
}

let unwatch: (() => void) | undefined;

/**
 * Follows this host's agents without any timeline row having to mount: running agents and recently
 * active ones open at start, and any agent opens when it starts running.
 */
export function watchAgents(paseo: PaseoApi) {
  const consider = (agent: { id: string; cwd: string; status: string; updatedAt: string; archivedAt?: string | null }) => {
    if (agent.archivedAt) return;
    if (agent.status === "running" || Date.now() - Date.parse(agent.updatedAt) < RECENT_MS) openStream(paseo, agent.id, agent.cwd);
  };
  const stopUpdates = paseo.agents.subscribe((update) => {
    if (update.kind === "upsert") consider(update.agent);
    else forgetAgent(update.agentId);
  });
  let released = false;
  let release = () => {};
  unwatch = () => {
    released = true;
    stopUpdates();
    release();
  };
  // The directory subscription is what makes the daemon send agent updates to this client.
  paseo.agents
    .list({ scope: "active", includeBackground: true, sort: [{ key: "updated_at", direction: "desc" }], page: { limit: WATCH_LIMIT }, subscribe: {} })
    .then((result) => {
      release = () => void result.subscription.release();
      if (released) return release();
      for (const entry of result.entries) consider(entry.agent);
    })
    .catch((error: unknown) => console.warn("[quiet-timeline] agent list failed; agents fold once they run", error));
}

function forgetAgent(agentId: string) {
  const stream = streams.get(agentId);
  if (!stream) return;
  stream.unsubscribe?.();
  streams.delete(agentId);
  recompute();
}
