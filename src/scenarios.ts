import type { AudioStreamer } from "./AudioStreamer.js";
import { enableKeyboard } from "./keyboard.js";
import type { ScenarioName } from "./types.js";

export interface ScenarioContext {
  streamer: AudioStreamer;
  /** Path to the audio file used by streaming scenarios. */
  audioFile: string;
  /** DTMF digits used by the dtmf scenario. */
  dtmfDigits: string;
  /** Seconds before auto-hangup (0 = stay until remote hangs up). */
  hangupAfter: number;
  /** Custom send buffer size in bytes, used by the play-buffer scenario. */
  bufferBytes: number;
}

export interface Scenario {
  name: ScenarioName;
  description: string;
  run: (ctx: ScenarioContext) => void;
}

/**
 * Each scenario wires up behaviour on the dial-status transitions of a call.
 * They are the "variations" of a test call.
 */
export const scenarios: Record<ScenarioName, Scenario> = {
  echo: {
    name: "echo",
    description:
      "Echo inbound audio back to the caller and report timing stats.",
    run: ({ streamer, hangupAfter }) => {
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status, new Date());
        if (status.status === "Connected") {
          console.log("▶️  Starting echo...");
          streamer.sendEcho();
          scheduleHangup(streamer, hangupAfter);
        }
      });
    },
  },

  play: {
    name: "play",
    description: "Loop-stream a .pcm file into the call until hangup.",
    run: ({ streamer, audioFile, hangupAfter }) => {
      streamer.readAudioFile(audioFile);
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status);
        if (status.status === "Connected") {
          console.log(`▶️  Streaming (loop) ${audioFile}...`);
          streamer.startStreaming("pcm16", false);
          scheduleHangup(streamer, hangupAfter);
        }
      });
    },
  },

  "play-pause": {
    name: "play-pause",
    description:
      "Loop-stream a .pcm file but randomly pause/resume, logging buffer state.",
    run: ({ streamer, audioFile, hangupAfter }) => {
      streamer.readAudioFile(audioFile);
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status);
        if (status.status === "Connected") {
          console.log(`▶️  Streaming with random play/pause ${audioFile}...`);
          streamer.startStreaming("pcm16", false);

          // Random play/pause cycle. Each "play" or "pause" phase lasts a
          // random duration so we can watch how the far-end buffer behaves.
          let stopped = false;
          const PLAY_MS = [1500, 4000]; // play between 1.5s and 4s
          const PAUSE_MS = [800, 3000]; // pause between 0.8s and 3s

          const cycle = () => {
            if (stopped) return;
            const playFor = randInt(PLAY_MS[0], PLAY_MS[1]);
            streamer.resumeStreaming();
            setTimeout(() => {
              if (stopped) return;
              streamer.pauseStreaming();
              const pauseFor = randInt(PAUSE_MS[0], PAUSE_MS[1]);
              setTimeout(cycle, pauseFor);
            }, playFor);
          };
          cycle();

          // Periodic buffer snapshot so the user can see the running state.
          const monitor = setInterval(() => {
            const p = streamer.getStreamProgress();
            console.log(
              `🧪 buffer: pos=${p.position}/${p.total} (${p.percent}%), ` +
                `sent=${p.bytesSent}B (~${p.playbackSeconds.toFixed(1)}s), ` +
                `state=${p.paused ? "PAUSED" : "playing"}`,
            );
          }, 1000);

          const stop = () => {
            stopped = true;
            clearInterval(monitor);
          };
          if (hangupAfter > 0) {
            setTimeout(() => {
              stop();
              streamer.hangup();
            }, hangupAfter * 1000);
          }
        }
      });
    },
  },

  "play-buffer": {
    name: "play-buffer",
    description:
      "Loop-stream with a custom buffer size; interval auto-fits 8kHz PCM realtime.",
    run: ({ streamer, audioFile, bufferBytes, hangupAfter }) => {
      streamer.readAudioFile(audioFile);
      streamer.configureBuffer(bufferBytes);
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status);
        if (status.status === "Connected") {
          console.log(
            `▶️  Streaming ${audioFile} with ${bufferBytes}B buffer ` +
              `(${streamer.interval}ms interval)...`,
          );
          streamer.startStreaming("pcm16", false);

          // Interactive controls while the stream is running.
          console.log("⌨️  Press [i] to send interruption (Ctrl+C to quit)");
          const disableKeys = enableKeyboard({
            i: () => {
              const p = streamer.getStreamProgress();
              console.log(
                `⚡ INTERRUPTION @ pos=${p.position}/${p.total} (${p.percent}%), ` +
                  `sent=${p.bytesSent}B (~${p.playbackSeconds.toFixed(1)}s)`,
              );
              streamer.interruption();
            },
          });

          // Periodic buffer snapshot so timing/throughput is observable.
          const monitor = setInterval(() => {
            const p = streamer.getStreamProgress();
            console.log(
              `🧪 buffer: chunk=${streamer.chunkSize}B/${streamer.interval}ms, ` +
                `pos=${p.position}/${p.total} (${p.percent}%), ` +
                `sent=${p.bytesSent}B (~${p.playbackSeconds.toFixed(1)}s)`,
            );
          }, 1000);
          streamer.io?.on("disconnect", () => {
            clearInterval(monitor);
            disableKeys();
          });

          scheduleHangup(streamer, hangupAfter);
        }
      });
    },
  },

  "play-once": {
    name: "play-once",
    description: "Stream a .pcm file once, then hang up.",
    run: ({ streamer, audioFile }) => {
      streamer.readAudioFile(audioFile);
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status);
        if (status.status === "Connected") {
          console.log(`▶️  Streaming (once) ${audioFile}...`);
          streamer.startStreaming("pcm16", true);
          // Give the single pass time to finish, then hang up.
          const seconds = streamer.estimatedDurationSeconds() + 2;
          console.log(`⏳ Will hang up in ~${seconds}s`);
          setTimeout(() => streamer.hangup(), seconds * 1000);
        }
      });
    },
  },

  "ring-hangup": {
    name: "ring-hangup",
    description:
      "Place the call, wait for ringing, then hang up (signalling test).",
    run: ({ streamer, hangupAfter }) => {
      const delay = hangupAfter > 0 ? hangupAfter : 4;
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status);
        if (status.status === "Ringing") {
          console.log(`🔔 Ringing — hanging up in ${delay}s`);
          setTimeout(() => streamer.hangup(), delay * 1000);
        }
      });
    },
  },

  dtmf: {
    name: "dtmf",
    description: "On connect, send a sequence of DTMF digits.",
    run: ({ streamer, dtmfDigits, hangupAfter }) => {
      streamer.onDialStatus((status) => {
        console.log("📡 dialStatus:", status.status);
        if (status.status === "Connected") {
          console.log(`▶️  Sending DTMF: ${dtmfDigits}`);
          streamer.sendDtmf(dtmfDigits);
          scheduleHangup(streamer, hangupAfter);
        }
      });
    },
  },
};

function scheduleHangup(
  streamer: { hangup: () => void },
  seconds: number,
): void {
  if (seconds > 0) {
    console.log(`⏳ Auto-hangup in ${seconds}s`);
    setTimeout(() => streamer.hangup(), seconds * 1000);
  }
}

/** Random integer in [min, max]. */
function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
