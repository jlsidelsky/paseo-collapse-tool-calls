Folds an agent's mid-turn work in the timeline. In each turn, thinking and tool calls (reads, searches, edits, shell commands, subagents, hook output) collapse into one row styled like Paseo's own tool rows: "Read 4 files, 3 searches, ran 2 commands  2m 10s · 5 thoughts  1 failed". Failed calls fold too and show as a red count. Click the row to expand the turn in place; it updates live while the turn runs.

Assistant messages, user messages, questions the agent asks you, and tool calls waiting on a permission prompt always stay visible.

A "Collapse tool calls" row in the sidebar footer turns folding on and off. It is on by default, and the setting is stored on the host the plugin is installed on.

The plugin reads each open agent's timeline to group its turns and follows live updates. It runs only in the app, stores nothing beyond that one setting, and sends nothing anywhere. If an agent's timeline cannot be read, that agent does not fold. After an app restart, a call that asked permission earlier folds with the rest. Requires Paseo 0.18 or later.
