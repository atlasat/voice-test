# Voice Tester

A TypeScript tool for placing **voice test calls** through a socket.io PBX and
running different **test variations (scenarios)** against them — echo, file
playback, DTMF, and signalling tests.

Ported and cleaned up from the original `example-audio-stream` (`node index.js`),
this version is fully typed, scenario-driven, and configurable from the CLI.

## Setup

```bash
npm install
cp .env.example .env   # then fill in API_KEY / SOCKET_SERVER
```

`.env`:

| Variable        | Description                                            |
| --------------- | ------------------------------------------------------ |
| `SOCKET_SERVER` | PBX REST + socket.io endpoint (`ws://` or `wss://`)    |
| `API_KEY`       | Bearer token for `/pbx/call` and socket auth           |
| `AUDIO_FORMAT`  | Negotiated audio format (default `pcm16`)              |

## Usage

```bash
npm run call -- --to <number> --scenario <name> [options]
# or directly:
tsx src/index.ts --to 5000 --scenario echo
```

### Scenarios (the test variations)

| Scenario      | What it does                                                       |
| ------------- | ----------------------------------------------------------------- |
| `echo`        | Echoes inbound audio back and reports packet timing/jitter stats. |
| `play`        | Loop-streams a `.pcm` file into the call until hangup.            |
| `play-pause`  | Loop-streams but randomly pauses/resumes, logging buffer state.  |
| `play-buffer` | Loop-streams with a custom buffer size; interval auto-fits 8kHz. |
| `play-once`   | Streams a `.pcm` file once, then hangs up.                        |
| `ring-hangup` | Waits for ringing, then hangs up — a signalling-only test.        |
| `dtmf`        | On connect, sends a sequence of DTMF digits.                      |

### Options

| Option              | Default                | Description                              |
| ------------------- | ---------------------- | ---------------------------------------- |
| `-t, --to`          | _(required)_           | Destination phone/extension              |
| `-s, --scenario`    | `echo`                 | Scenario name                            |
| `-f, --file`        | `samples/chandra.pcm`  | Audio file for `play` scenarios          |
| `-d, --digits`      | `1`                    | DTMF digits for the `dtmf` scenario      |
| `--hangup`          | `0`                    | Auto-hangup after N seconds (0 = remote) |
| `--chunk`           | `2560`                 | Bytes per audio chunk                    |
| `--interval`        | `160`                  | Milliseconds between chunks              |
| `--buffer`          | `1280`                 | Buffer size for `play-buffer` (interval auto-derived) |

### Examples

```bash
npm run call -- --to 5000 --scenario echo
npm run call -- --to 5000 --scenario play --file samples/chandra.pcm
npm run call -- --to 5000 --scenario play-pause --hangup 30
npm run call -- --to 5000 --scenario play-buffer --buffer 1280
npm run call -- --to 5000 --scenario play-once
npm run call -- --to 5000 --scenario dtmf --digits 123#
npm run call -- --to 081234567890 --scenario ring-hangup --hangup 5
```

Press `Ctrl+C` to hang up and exit at any time.

## Audio samples

`samples/chandra.pcm` is raw 8 kHz, 16-bit mono PCM, copied from the original
project. Drop additional `.pcm` files in `samples/` and pass them with `--file`.

## Build

```bash
npm run build   # compiles to dist/
npm start -- --to 5000 --scenario echo
```

## Adding a new scenario

Add an entry to `scenarios` in `src/scenarios.ts`. Each scenario receives the
`AudioStreamer` plus CLI context and wires behaviour onto dial-status
transitions (`Ringing`, `Connected`, ...). The available media primitives are
`startStreaming`, `sendEcho`, `sendDtmf`, `recordAudio`, and `hangup`.
