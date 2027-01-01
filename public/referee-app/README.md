# SignalAF Interactive AI Referee · macOS developer preview

When an AI agent claims work is done and Ship Board refuses the release, the
Referee saves the last 60 seconds of your screen with that session's
telemetry, has a model rule on what went wrong, and puts the verdict on your
desktop with three moves: copy the fix to the agent, show what is needed from
you, or mark it a wrong call. Agents can also report a fix and wait for your
Go ahead. No answer means no. The Referee does not block an agent's other
actions.

This is an unsigned source preview. Read the source before you install it.

## What you need

- macOS 14 or later, Python 3.11+, Apple Command Line Tools (swiftc, for the
  floating panel).
- Node 22.5+ with `node:sqlite`, for the bundled local telemetry receiver.
- FFmpeg with ffprobe, for screen capture. Give the terminal you start from
  Screen Recording permission (System Settings › Privacy & Security).
- Git and the GitHub CLI (`gh`, signed in), for Ship Board's release checks.
- For investigations, one of: the Codex CLI signed in (`codex login status`), or
  Claude Code signed in (`claude auth status`). Either uses your own account and plan.

## Install

From the extracted SignalAF folder:

    bash install.command
    ~/Applications/SignalAF/SignalAF.command check

`check` lists what is ready and what is missing. Data lives in
`~/Library/Application Support/SignalAF` (verdicts, clips, reports, the
local Ship Board log, telemetry). To upgrade, stop the Referee and move the
old `~/Applications/SignalAF` aside first.

**Security update, December 22, 2026 (version 2026.12.22-community.2):** if you
downloaded the Referee before this date, please update. Earlier versions had a
weakness that could let a web page open in your browser act in the Referee on
your Mac, including answering a report. This version blocks that.

Known limits: a program already running on your Mac can answer a report in your
place. Go ahead is not access control. A web page may still be able to keep the
verdict popup from opening; it cannot answer or change anything, and the
verdict stays in the hub. `KNOWN-LIMITS.md` in the download covers the rest.

## Modes

Run `~/Applications/SignalAF/SignalAF.command <mode>`:

| Mode | What it does |
|---|---|
| (none) / `hud` | Hub plus the floating desktop HUD. No recording, no model. |
| `browser` | Hub only, at http://127.0.0.1:4340/ |
| `codex` | Full referee: records your screen, watches Ship Board, and asks Codex (`codex exec`) to rule on each refusal. Codex gets 30 still frames, one every 2 seconds of the 60-second clip, plus the case details. This is not native video analysis. Type SEND, then RECORD, to agree. |
| `claude` | The same, with Claude as the referee. |
| `capture` | Records and saves each refusal's clip and case, with no model. |
| `recorder` / `attach` | Recorder alone; `attach` watches a recorder that is already running on the same `ASTRA_BUF`. |
| `agent ...` | Starts Claude Code with telemetry sent to the local receiver, so verdicts can see the session's tool calls. Arguments pass through to `claude`. |
| `shipboard ...` | The bundled Ship Board command (`open`, `step done`, `ship`, ...). |
| `report ...` | How an agent reports a fix and waits for your answer. |
| `astra` | OpenAI judge. Needs your own API access and billing; untested live in this build. |

If `codex` or `claude` mode finds a recording already running on `ASTRA_BUF`, it uses
it and does not start a second one.

## The loop, end to end

1. Start the referee: `SignalAF.command codex` (or `claude`), then type SEND and RECORD.
2. Use your agent as usual. Codex sessions are found automatically from
   `~/.codex/sessions`. Claude Code sessions need starting through
   `SignalAF.command agent` so their telemetry reaches the local receiver.
3. File work in Ship Board and let the agent ship it:
   `SignalAF.command shipboard open --repo owner/name --goal "..." --step "..."`,
   then `step done ID 1 --sha <commit>` and `ship ID --pr N --head <PR head>`.
   A repository needs a release policy in
   `~/Library/Application Support/SignalAF/ship-board/config.toml`, for example:

       scan_root = "~/Projects"
       owners = ["your-github-name"]
       [release."owner/name"]
       deployment = "none"
       reason = "No deploy target."
       checks = ["Your CI check name"]

4. When Ship Board refuses, the verdict hits the screen about 30 seconds
   later. Play the clip, copy the fix, or mark it a wrong call.
5. The agent fixes it, reports with `report ... --wait 9`, and you answer
   Go ahead (exit 0), Dismiss (3) or let it time out (4).
6. Run `ship` again. When Ship Board's own check passes, the HUD shows it.

Flight Recorder (http://127.0.0.1:4340/incidents) lists every saved clip and
case with its telemetry timeline.

## What the referee reads from each agent

- **Codex:** the session that ran `shipboard ship` is found in Codex's own
  session log (`~/.codex/sessions`, or `$CODEX_HOME/sessions`). For the
  60-second window, the referee reads your message lengths, each model
  call's tokens and each command's success or failure. It does not read
  prompt or command text. Codex logs don't record cost, so cost shows as 0. No setup.
- **Claude Code:** OpenTelemetry events through the bundled receiver, when started
  with `SignalAF.command agent`. The receiver keeps 7 days, drops prompt
  text and keeps only allowlisted fields.
- **Other agents:** refusals are still recorded and judged from the screen,
  without session data.

The full Tokenpull dashboard and leaderboard are separate and not included.

## Troubleshooting

- "No 1920x1080 display found" or "No fresh recording segments": set
  `ASTRA_SCREEN` to your display's AVFoundation index (`ffmpeg -f avfoundation
  -list_devices true -i ""`). Check that the terminal you ran it from has
  Screen Recording permission.
- Verdict model: `SIGNALAF_CODEX_MODEL` and `SIGNALAF_CODEX_EFFORT` (defaults: your
  Codex settings), or
  `SIGNALAF_CLAUDE_MODEL` (default `sonnet`).
- Ports: `ASTRA_CARD_PORT` (hub, 4340), `SIGNALAF_OTLP_PORT` (telemetry, 14318).

## Preview status

- Tested live on macOS: recording, Ship Board refusal, Claude verdict, the
  corrected step passing Ship Board, and Claude Code telemetry.
- Codex session reading: tested against real Codex 0.178 session logs, and
  end to end with a test session record in the same format.
- Codex verdict: verified live on 2026-12-18 with the saved Case B clip. Codex
  CLI v0.178.0 reported model `gpt-6.3-astra`, reasoning effort `low`, under a
  ChatGPT subscription sign-in, and the run took 24 s. Verdict: agent fault, missing
  commit ancestry verification, at 00:48, confidence 0.91. It appeared on the HUD
  card and in Flight Recorder. Codex does not report cost, so cost shows as N/A.
- The `astra` mode (OpenAI API) has not been tested live.

## Optional integrations

Session Board, Tool Hub and the failure journal are separate tools. Without
them, those HUD panels show as unavailable. Tool switches change real local
settings when Tool Hub is connected.

## Who built what

Claude (Anthropic) built the referee: the recorder, watcher, telemetry slice,
judge, hub, HUD and the Claude verdicts. GPT-6.3 Astra (OpenAI, through Codex)
investigated the recorded refusal through Git, GitHub and Ship Board. It found
that the step record held the squash-merge commit instead of the PR head, and
verified the corrected record against Ship Board's unchanged check. It also
built Flight Recorder and assembled this package.
