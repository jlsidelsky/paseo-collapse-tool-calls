import assert from "node:assert/strict";
import { test } from "node:test";
import { alwaysVisible, classify, decide, mergeLive, duration, type Header, headerText, keyOf, resolveFold, type StreamEntry, type ToolKind } from "./classify.ts";

const user = (turnId: string): StreamEntry => ({ type: "user_message", turnId });
const text = (turnId: string): StreamEntry => ({ type: "assistant_message", turnId });
const thought = (turnId: string, body: string): StreamEntry => ({ type: "reasoning", turnId, text: body });
const t0 = Date.parse("2026-11-02T10:00:00Z");
const call = (callId: string, kind: ToolKind, at: number, extra: Partial<StreamEntry> = {}): StreamEntry => ({
  type: "tool_call",
  turnId: "t1",
  callId,
  kind,
  at,
  ...extra,
});

// 13 ordinary calls and 1 failed call over 2m 10s, 1 call that asked permission, 5 thoughts, 3 assistant texts.
const toolTurn: StreamEntry[] = [
  user("t1"),
  thought("t1", "plan the read"),
  call("r1", "read", t0),
  call("r2", "read", t0 + 5_000),
  text("t1"),
  call("s1", "search", t0 + 10_000),
  thought("t1", "which file"),
  call("e1", "edit", t0 + 20_000),
  call("b1", "bash", t0 + 30_000),
  call("err", "bash", t0 + 40_000),
  call("err", "bash", t0 + 41_000, { failed: true }),
  thought("t1", "retry"),
  call("r3", "read", t0 + 50_000),
  call("e2", "edit", t0 + 60_000),
  call("perm", "edit", t0 + 70_000),
  { type: "permission_requested", callId: "perm" },
  call("s2", "search", t0 + 80_000),
  text("t1"),
  call("ag", "agent", t0 + 90_000),
  thought("t1", "almost"),
  call("e3", "edit", t0 + 100_000),
  call("r4", "read", t0 + 110_000),
  call("s3", "search", t0 + 120_000),
  thought("t1", "wrap up"),
  call("b2", "bash", t0 + 130_000),
  text("t1"),
  user("t2"),
  call("ask", "other", t0 + 200_000, { visible: true }),
];

const headerOf = (decisions: ReturnType<typeof decide>): Header[] => [...decisions.values()].flatMap((d) => ("header" in d ? [d.header] : []));

const fold = (decisions: ReturnType<typeof decide>, key: string, phase: "streaming" | "complete" = "complete") =>
  resolveFold({ decisions, folding: true }, key, phase);

test("5 thoughts and 14 tool calls, one failed: one header row on the first call, the rest removed; questions and permissions stay", () => {
  const decisions = decide(classify(toolTurn), false, new Set());
  assert.equal(headerOf(decisions).length, 1);
  assert.equal([...decisions.values()].filter((d) => "hide" in d).length, 5 + 14 - 1);
  assert.ok(typeof fold(decisions, keyOf.tool("r1")) === "object");
  for (const key of [keyOf.tool("perm"), keyOf.tool("ask")]) assert.equal(fold(decisions, key, "streaming"), "keep", key);
  assert.deepEqual(headerText(headerOf(decisions)[0]), {
    label: "Read 4 files, 3 searches, 3 edits, ran 3 commands, 1 agent",
    detail: "2m 10s · 5 thoughts · 1 failed",
  });
});

test("assistant text never folds", () => {
  const turn = [user("t3"), text("t3"), thought("t3", "x"), { ...call("c", "read", t0), turnId: "t3" }, text("t3")];
  assert.deepEqual(classify(turn)[0].items.map((i) => i.part), ["thought", "tool"]);
});

test("separates turns by user message when live events carry no turnId", () => {
  const strip = toolTurn.map(({ turnId: _, ...rest }) => rest);
  assert.deepEqual(classify(strip).map((t) => t.tools), classify(toolTurn).map((t) => t.tools));
});

test("counts kinds and wall time", () => {
  const [turn] = classify(toolTurn);
  assert.deepEqual(turn.kinds, { read: 4, search: 3, edit: 3, bash: 3, agent: 1, other: 0 });
  assert.equal(turn.ms, 130_000);
  assert.equal(duration(9_400), "9s");
});

test("showing tool calls folds nothing", () => {
  assert.equal(decide(classify(toolTurn), true, new Set()).size, 0);
});

test("an expanded turn shows its items, including calls still running", () => {
  const turns = classify(toolTurn);
  const decisions = decide(turns, false, new Set([turns[0].turn]));
  assert.equal(headerOf(decisions)[0].expanded, true);
  assert.ok(typeof fold(decisions, keyOf.thought("plan the read")) === "object", "header sits above the turn's first thought");
  for (const key of [keyOf.tool("b2"), keyOf.thought("wrap up")]) assert.equal(fold(decisions, key, "streaming"), "keep", key);
});

test("a call waiting on permission stays visible while it runs", () => {
  const turn = [user("t7"), { ...call("c1", "bash", t0), turnId: "t7" }, { ...call("c2", "bash", t0), turnId: "t7" }, { type: "permission_requested", callId: "c2" }];
  assert.equal(fold(decide(classify(turn), false, new Set()), keyOf.tool("c2"), "streaming"), "keep");
});

test("messages relayed between agents stay visible", () => {
  assert.ok(alwaysVisible("agent_finished", "paseo-agent-message:abc"));
  assert.ok(alwaysVisible("AskUserQuestion", "toolu_1"));
  assert.ok(!alwaysVisible("Bash", "toolu_2"));
  const turn = [user("t8"), { ...call("c1", "bash", t0), turnId: "t8" }, { ...call("m1", "other", t0, { visible: true }), turnId: "t8" }];
  assert.equal(fold(decide(classify(turn), false, new Set()), keyOf.tool("m1"), "streaming"), "keep");
});

test("a turn keeps its key when an earlier turn enters the fetched window", () => {
  const later = [user("t9"), { ...call("c9", "read", t0), turnId: "t9" }];
  const withEarlier = [user("t0"), { ...call("c0", "read", t0), turnId: "t0" }, ...later];
  assert.equal(classify(later, "a/")[0].turn, classify(withEarlier, "a/")[1].turn);
});

test("a thought key shared by two turns never carries a header, and its turn stays unfolded rather than headless", () => {
  const a = [user("ta"), thought("ta", "same start")];
  const b = [user("tb"), thought("tb", "same start"), { ...call("cb", "read", t0), turnId: "tb" }, { ...call("cb2", "read", t0), turnId: "tb" }];
  const decisions = decide([...classify(a, "x/"), ...classify(b, "y/")], false, new Set());
  assert.equal(fold(decisions, keyOf.thought("same start")), "keep");
  assert.ok(typeof fold(decisions, keyOf.tool("cb")) === "object");
});

test("an in-progress turn reports live counts as items arrive", () => {
  const label = (entries: StreamEntry[]) => {
    const { label, detail } = headerText(headerOf(decide(classify(entries), false, new Set()))[0]);
    return [label, detail].filter(Boolean).join(" | ");
  };
  assert.equal(label(toolTurn.slice(0, 8)), "Read 2 files, 1 search, 1 edit | 20s · 2 thoughts");
  assert.equal(label(toolTurn.slice(0, 13)), "Read 3 files, 1 search, 1 edit, ran 2 commands | 50s · 3 thoughts · 1 failed");
  assert.equal(headerOf(decide(classify(toolTurn.slice(0, 3)), false, new Set())).length, 0, "two rows are not worth a fold");
  assert.equal(classify(toolTurn.slice(0, 8))[0].turn, classify(toolTurn)[0].turn);
});

test("a new streaming item folds before the store has classified it; finished unknown items stay visible", () => {
  const empty = new Map();
  assert.equal(resolveFold({ decisions: empty, folding: true }, keyOf.tool("new"), "streaming"), "hide");
  assert.equal(resolveFold({ decisions: empty, folding: true }, keyOf.tool("old"), "complete"), "keep");
  assert.equal(resolveFold({ decisions: empty, folding: false }, keyOf.tool("new"), "streaming"), "keep");
});

test("a thought keeps its key while its text streams in", () => {
  const full = "I should read the store first, then check how the transformer is registered and whether it re-runs.";
  const turn = [user("t6"), thought("t6", full), { ...call("c6", "read", t0), turnId: "t6" }, { ...call("c7", "read", t0), turnId: "t6" }];
  const decisions = decide(classify(turn), false, new Set());
  for (const partial of [full.slice(0, 70), full.slice(0, 90), full])
    assert.notEqual(resolveFold({ decisions, folding: true }, keyOf.thought(partial), "complete"), "keep", partial);
});

test("a turn whose only calls are unnamed tools says it used them, not that they were other", () => {
  const turn = [user("t10"), thought("t10", "x"), thought("t10", "y"), { ...call("o1", "other", t0), turnId: "t10" }];
  assert.equal(headerText(headerOf(decide(classify(turn), false, new Set()))[0]).label, "Used 1 tool");
});

test("after a fetch, live calls and thoughts the snapshot missed are kept and nothing is duplicated", () => {
  const fetched = [user("t1"), call("r1", "read", t0)];
  const live = [user("t1"), call("r1", "read", t0), call("r2", "read", t0), thought("t1", "late thought")];
  const merged = mergeLive(fetched, [{ type: "permission_requested", callId: "p1" }], live);
  assert.deepEqual(
    merged.map((e) => e.callId ?? e.text ?? e.type),
    ["user_message", "r1", "p1", "r2", "late thought"],
  );
  assert.equal(classify(merged).length, 1);
});

test("a turn with fewer than three rows stays as it is, and a duration under a second is not shown", () => {
  const small = [user("t11"), { ...call("s1", "bash", t0), turnId: "t11" }, { ...call("s2", "other", t0), turnId: "t11" }];
  const decisions = decide(classify(small), false, new Set());
  assert.equal(headerOf(decisions).length, 0);
  assert.equal(fold(decisions, keyOf.tool("s2"), "streaming"), "keep");
  const quick = [...small, { ...call("s3", "bash", t0 + 400), turnId: "t11" }];
  assert.equal(headerText(headerOf(decide(classify(quick), false, new Set()))[0]).detail, "");
});
