Folds an agent's mid-turn work in the timeline. In each turn, thinking and tool calls (reads, searches, edits, shell commands, subagents, hook output) collapse into one row styled like Paseo's own tool rows: "Read 4 files, 3 searches, ran 2 commands  2m 10s · 5 thoughts · 1 failed". Failed calls fold too and show as a count in that row. Click the row to expand the turn in place; it updates live while the turn runs.

Assistant messages, user messages, questions the agent asks you, messages relayed between agents (an "agent finished" notice folds), and tool calls waiting on a permission prompt always stay visible. Assistant messages keep Paseo's own rendering.

A "Collapse tool calls" row in the sidebar footer turns folding on and off. It is on by default, and the setting is stored on the host the plugin is installed on.

The plugin reads the timelines of agents that are running or were active in the last day, plus any agent once it starts running, and follows their live updates. Older turns beyond the most recent few hundred items show unfolded. It stores nothing beyond that one setting and sends nothing anywhere. With several hosts connected, the setting is per host and the sidebar row names the host it changes. After an app restart, a call that asked permission earlier folds with the rest. Requires Paseo 0.18 or later.
