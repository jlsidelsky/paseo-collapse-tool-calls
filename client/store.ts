import type { PaseoApi } from "@getpaseo/client";
import { classify, decide, type FoldState, QUESTIONS, type StreamEntry, type ToolKind, type TurnFold } from "../shared/classify";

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
    question: typeof item.name === "string" && QUESTIONS.has(item.name),
    at: timestamp ? Date.parse(timestamp) : undefined,
  };
}

type Stream = { entries: StreamEntry[]; turns: TurnFold[]; loaded: boolean; unsubscribe?: () => void };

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

function recompute() {
  if (scheduled) return;
  scheduled = true;
  void Promise.resolve().then(() => {
    scheduled = false;
    const decisions = decide([...streams.values()].flatMap((s) => s.turns), showTools, expanded);
    const folding = !showTools && [...streams.values()].some((s) => s.loaded);
    const next = JSON.stringify([folding, ...decisions]);
    if (next === signature) return;
    signature = next;
    onChange({ decisions, folding });
  });
}

/** Ends every timeline subscription and forgets all state, so a reloaded plugin starts clean. */
export function closeAll() {
  for (const stream of streams.values()) stream.unsubscribe?.();
  streams.clear();
  expanded.clear();
  signature = "";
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
  stream.turns = classify(stream.entries, `${agentId}/`);
  recompute();
}

// One tail fetch of the whole timeline per agent, kept for the app session.
export function openStream(paseo: PaseoApi, agentId: string) {
  if (streams.has(agentId)) return;
  const stream: Stream = { entries: [], turns: [], loaded: false };
  streams.set(agentId, stream);
  const timeline = paseo.agents.ref(agentId).timeline;
  // Live tool events that land while a fetch is in flight are missing from its result; replay them after it.
  let inFlight: StreamEntry[] | null = null;

  const load = () => {
    const missed: StreamEntry[] = [];
    inFlight = missed;
    return timeline
      .refetch({ direction: "tail", limit: 0, projection: "projected" })
      .then((page) => {
        if (streams.get(agentId) !== stream) return;
        // refetch drops resolved permission requests; keep the ones seen live
        const permissions = stream.entries.filter((entry) => entry.type === "permission_requested");
        const fetched = page.entries.map((entry) => toEntry(entry.item, entry.turnId ?? undefined, entry.timestamp));
        stream.entries = [...fetched, ...permissions, ...missed.filter((entry) => entry.type !== "reasoning")];
        stream.loaded = true;
        publish(stream, agentId);
      })
      .catch((error: unknown) => console.warn("[quiet-timeline] timeline fetch failed; this agent does not fold", error))
      .finally(() => {
        if (inFlight === missed) inFlight = null;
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
      inFlight?.push(entry);
      publish(stream, agentId);
    } else if (event.type === "permission_requested") {
      const toolUseId = event.request.metadata?.toolUseId;
      const entry = { type: event.type, callId: typeof toolUseId === "string" ? toolUseId : event.request.id };
      entries.push(entry);
      inFlight?.push(entry);
      publish(stream, agentId);
    } else if (event.type === "replacement" || event.type === "subscription_restored" || event.type === "turn_completed") {
      void load();
    }
  });
  void load();
}
