# Collapse tool calls

A [Paseo](https://paseo.sh) plugin that folds each agent turn's tool calls and thinking into one row, styled like Paseo's own tool rows:

> › Read 4 files, 3 searches, ran 2 commands  2m 10s · 5 thoughts · 1 failed

![A turn collapsed into one row](assets/collapsed.png)

![The same turn expanded](assets/expanded.png)

Click the row to expand the turn in place. Turns with fewer than three calls and thoughts are left as they are. It folds live while the turn runs, so a long turn stays one line instead of a scroll of commands. Messages relayed between agents stay visible too. A "Collapse tool calls" row in the sidebar footer turns it on and off.

The plugin never hides what the agent says to you. Assistant messages, user messages, questions the agent asks (`AskUserQuestion`, `ExitPlanMode`) and tool calls waiting on a permission prompt always stay visible.

## Install

Requires Paseo 0.18 or later, with plugins enabled.

```sh
git clone https://github.com/jlsidelsky/paseo-collapse-tool-calls.git
cd paseo-collapse-tool-calls && npm install
paseo plugin install "$PWD"
```

Install it on each daemon whose agents you read; it only changes how the app draws the timeline. After pulling changes, run `paseo plugin reload quiet-timeline`. To turn it off, `paseo plugin disable quiet-timeline`.

## How it works

On start, `client/store.ts` lists the host's 30 most recently updated agents, including background ones, and follows those running or active in the last day; any other agent joins once it starts running. For each it fetches the recent whole turns (up to 300 items) and follows live updates. `shared/classify.ts` splits that into turns and decides, per turn, which item becomes the header row, which are removed, and which must stay visible. Timeline transformers for `reasoning` and `tool_call` apply the decision: an empty result removes an item, a plugin item draws the header, and `undefined` leaves the native row. Assistant messages are never touched.

A few limits of the plugin API shape the design:

- The host gives every plugin item row spacing, even an empty one, so a folded item is removed by its transformer rather than rendered empty.
- Transformers see one item, not its agent, and must be pure. The plugin re-registers them, bound to new decisions, whenever a fold changes; the host re-runs transformers on registration.
- A tool call or thought still streaming in, that the store has not classified yet, is removed straight away so it never flashes in before folding.
- Thoughts have no id, so they are matched by the start of their text. The header sits on the turn's first tool call, whose id never changes. Transformers cannot tell agents apart, so when two agents have a thought starting the same way, that thought never carries a header and is shown rather than hidden.
- Paseo relays messages between agents as tool calls with a `paseo-agent-message:` id; those always stay visible.
- Turns older than the fetched window, and agents idle for more than a day that have not run since the app started, show unfolded.
- A call that asked permission is known from its live `permission_requested` event, so after an app restart it folds with the rest.
- The setting is per host. With several hosts connected, the sidebar row names the host it changes.
- If an agent's timeline cannot be fetched, that agent does not fold until it runs again.

## Develop

```sh
npm test            # classifier tests
npm run typecheck
```

## License

MIT
