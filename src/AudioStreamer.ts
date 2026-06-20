import fs from "node:fs";
import https from "node:https";
import axios from "axios";
import { io, type Socket } from "socket.io-client";
import { type AppConfig, toHttpUrl } from "./config.js";
import type {
  AudioPacket,
  Codec,
  DialStatus,
  StreamerOptions,
} from "./types.js";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });

/**
 * Drives a single test call: places it over REST, connects the socket.io
 * media channel, and exposes the primitives the scenarios build on
 * (stream a file, echo, send DTMF, hang up).
 */
export class AudioStreamer {
  private readonly config: AppConfig;
  chunkSize: number;
  interval: number;
  readonly audioFormat: string;

  io: Socket | null = null;
  sessionId: string | null = null;
  endpointUrl: string | null = null;

  private audioBuffer: Buffer | null = null;
  private filePath: string | null = null;
  private currentPosition = 0;
  private isStreaming = false;
  private isPaused = false;
  private bytesSent = 0;
  private streamTimer: NodeJS.Timeout | null = null;
  private saveStream: fs.WriteStream | null = null;

  constructor(config: AppConfig, options: StreamerOptions = {}) {
    this.config = config;
    this.chunkSize = options.chunkSize ?? 2560;
    this.interval = options.interval ?? 160;
    this.audioFormat = options.audioFormat ?? config.audioFormat;
  }

  /** Load a raw audio file (e.g. an 8kHz PCM16 .pcm) into memory for streaming. */
  readAudioFile(filePath: string): boolean {
    try {
      this.filePath = filePath;
      this.audioBuffer = fs.readFileSync(filePath);
      this.currentPosition = 0;
      console.log(`📂 Loaded ${filePath} (${this.audioBuffer.length} bytes)`);
      return true;
    } catch (error) {
      console.error("❌ Error reading audio file:", error);
      return false;
    }
  }

  /** Place the outbound call via the PBX REST endpoint. */
  async call(phoneNumber: string): Promise<void> {
    const server = toHttpUrl(this.config.socketServer);

    const res = await axios.post(
      `${server}/pbx/call`,
      {
        phoneNumber: String(phoneNumber),
        audioFormat: this.audioFormat,
      },
      {
        httpsAgent,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
      },
    );

    const data = res.data?.data;
    if (data?.sessionId) {
      this.sessionId = data.sessionId;
      this.endpointUrl = data.endpointUrl || this.config.socketServer;
      console.log(`📞 Call initiated: ${this.sessionId} -> ${phoneNumber}`);
    } else {
      throw new Error(`Unexpected /pbx/call response: ${JSON.stringify(res.data)}`);
    }
  }

  /** Connect the socket.io media channel and join the call's room. */
  connectWebSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.io = io(this.endpointUrl ?? this.config.socketServer, {
        reconnectionDelayMax: 10000,
        transports: ["websocket"],
        rejectUnauthorized: false,
        auth: { token: this.config.apiKey },
      });

      this.io.on("connect", () => {
        console.log("🔗 Socket connected:", this.io?.id);
        this.io?.emit("joinRoom", { sessionId: this.sessionId });
        resolve();
      });

      this.io.on("roomJoined", (room) => console.log("🚪 Room joined:", room));
      this.io.on("dtmf", (dtmf) => console.log("🔢 DTMF received:", dtmf));
      this.io.on("cdr", (cdr) => console.log("📊 CDR received:", cdr));

      this.io.on("hangup", (status) => {
        console.log("📴 Call hangup:", status);
        this.saveStream?.end();
        this.stopStreaming();
      });

      this.io.on("disconnect", () => {
        console.log("🔌 Socket disconnected");
        this.isStreaming = false;
      });

      this.io.on("connect_error", (error) => {
        console.error("❌ Connection error:", error.message);
        reject(error);
      });
    });
  }

  /** Register a callback for dial status updates (Ringing, Connected, ...). */
  onDialStatus(callback: (status: DialStatus, socket: Socket) => void): void {
    this.io?.on("dialStatus", (status: DialStatus) => {
      if (this.io) callback(status, this.io);
    });
  }

  /** Record inbound audio to a .raw file for later inspection. */
  recordAudio(dir = "recordings"): void {
    fs.mkdirSync(dir, { recursive: true });
    const path = `${dir}/${Date.now()}.raw`;
    this.saveStream = fs.createWriteStream(path);
    this.io?.on("audio", (audio: AudioPacket) => {
      this.saveStream?.write(audio.audioData);
    });
    console.log(`💾 Recording inbound audio to ${path}`);
  }

  /** Estimated seconds for one full streaming pass of the loaded buffer. */
  estimatedDurationSeconds(): number {
    if (!this.audioBuffer) return 0;
    const chunks = Math.ceil(this.audioBuffer.length / this.chunkSize);
    return Math.ceil((chunks * this.interval) / 1000);
  }

  /**
   * Set a custom send buffer (chunk) size and derive the interval so playback
   * stays realtime. Defaults assume 8kHz, 16-bit mono PCM (16000 bytes/sec),
   * e.g. 1280 bytes -> 80ms, 2560 bytes -> 160ms.
   */
  configureBuffer(
    bufferBytes: number,
    sampleRate = 8000,
    bytesPerSample = 2,
  ): void {
    const bytesPerSecond = sampleRate * bytesPerSample;
    this.chunkSize = bufferBytes;
    this.interval = Math.round((bufferBytes / bytesPerSecond) * 1000);
    console.log(
      `📦 Buffer configured: ${bufferBytes} bytes -> interval ${this.interval}ms ` +
        `(${sampleRate}Hz/${bytesPerSample * 8}-bit, ${bytesPerSecond} B/s, ` +
        `${(bufferBytes / bytesPerSecond) * 1000}ms of audio per chunk)`,
    );
  }

  /** Stream the loaded audio buffer to the PBX. Loops unless `once` is true. */
  startStreaming(codec: Codec = "pcm16", once = false): void {
    if (!this.audioBuffer || !this.io?.connected) {
      console.error("❌ Audio buffer or socket not ready");
      return;
    }

    this.isStreaming = true;
    this.isPaused = false;
    this.currentPosition = 0;
    this.bytesSent = 0;

    // ── Drift-compensated pacing ──────────────────────────────────────────
    // Node's setInterval/setTimeout fire late and unevenly, so a naive
    // "send one chunk per fire" under-delivers (≈30ms effective for a 20ms
    // target) and starves the far-end jitter buffer. Instead we anchor to a
    // monotonic wall-clock deadline and, on every fire, send as many chunks
    // as *should* have gone out by now. The long-term rate then matches
    // realtime exactly regardless of timer jitter — any small catch-up burst
    // is absorbed by the server-side jitter buffer.
    const startTime = performance.now();
    let chunksSent = 0; // chunks emitted since startTime
    let pausedAccumMs = 0; // total time spent paused (excluded from schedule)
    let pauseStartedAt: number | null = null;
    // Cap a single catch-up burst so a long event-loop stall can't flood the
    // socket; beyond this we drop the backlog and re-anchor to "now".
    const MAX_CATCHUP = Math.max(1, Math.round(1000 / this.interval)); // ~1s

    const sendOneChunk = (): boolean => {
      if (this.currentPosition >= this.audioBuffer!.length) {
        this.io!.emit("checkPoint", {
          sessionId: this.sessionId,
          name: `stream end ${this.sessionId}`,
        });
        if (once) return false; // signal: stop
        this.currentPosition = 0; // loop
      }

      const end = Math.min(
        this.currentPosition + this.chunkSize,
        this.audioBuffer!.length,
      );
      const chunk = this.audioBuffer!.subarray(this.currentPosition, end);

      this.io!.emit(
        "audio",
        { sessionId: this.sessionId, audioData: chunk, audioFormat: codec },
        (ack: unknown) => {
          // The PBX ack often carries buffer/queue info — surface it so the
          // user can see how the far-end buffer reacts to play/pause.
          if (ack && typeof ack === "object") {
            const a = ack as Record<string, unknown>;
            if (a.bufferSize !== undefined || a.queued !== undefined) {
              console.log("   ↩️  ack buffer:", a);
            }
          }
        },
      );

      this.bytesSent += chunk.length;
      this.currentPosition = end;
      return true;
    };

    const tick = () => {
      if (!this.isStreaming || !this.io?.connected) {
        this.stopStreaming();
        return;
      }

      // While paused we keep the loop alive but stop feeding audio, so the
      // server-side jitter buffer drains and the caller hears the gap. Paused
      // time is excluded from the schedule so we don't burst-catch-up on resume.
      if (this.isPaused) {
        if (pauseStartedAt === null) pauseStartedAt = performance.now();
        this.streamTimer = setTimeout(tick, 5);
        return;
      }
      if (pauseStartedAt !== null) {
        pausedAccumMs += performance.now() - pauseStartedAt;
        pauseStartedAt = null;
      }

      const elapsed = performance.now() - startTime - pausedAccumMs;
      const expectedChunks = Math.floor(elapsed / this.interval) + 1;
      let behind = expectedChunks - chunksSent;

      // Long stall: drop the backlog instead of flooding the socket.
      if (behind > MAX_CATCHUP) {
        chunksSent += behind - MAX_CATCHUP;
        behind = MAX_CATCHUP;
      }

      while (behind-- > 0) {
        if (!sendOneChunk()) {
          this.stopStreaming();
          return;
        }
        chunksSent++;
      }

      // Aim the next fire at the next chunk's deadline (self-correcting).
      const nextDeadline = startTime + pausedAccumMs + chunksSent * this.interval;
      const delay = Math.max(0, nextDeadline - performance.now());
      this.streamTimer = setTimeout(tick, delay);
    };

    tick();
  }

  /** Pause sending audio without losing position (keeps the call up). */
  pauseStreaming(): void {
    if (!this.isStreaming || this.isPaused) return;
    this.isPaused = true;
    const p = this.getStreamProgress();
    console.log(
      `⏸️  PAUSE  @ ${p.position}/${p.total} bytes (${p.percent}%, ` +
        `~${p.playbackSeconds.toFixed(1)}s of audio sent)`,
    );
  }

  /** Resume sending audio from where it was paused. */
  resumeStreaming(): void {
    if (!this.isStreaming || !this.isPaused) return;
    this.isPaused = false;
    const p = this.getStreamProgress();
    console.log(
      `▶️  RESUME @ ${p.position}/${p.total} bytes (${p.percent}%)`,
    );
  }

  /** Snapshot of where streaming currently is — useful for buffer inspection. */
  getStreamProgress(): {
    position: number;
    total: number;
    percent: number;
    bytesSent: number;
    paused: boolean;
    playbackSeconds: number;
  } {
    const total = this.audioBuffer?.length ?? 0;
    // 8kHz, 16-bit mono => 16000 bytes per second of audio.
    const playbackSeconds = this.bytesSent / 16000;
    return {
      position: this.currentPosition,
      total,
      percent: total ? Math.round((this.currentPosition / total) * 100) : 0,
      bytesSent: this.bytesSent,
      paused: this.isPaused,
      playbackSeconds,
    };
  }

  /** Echo inbound audio straight back to the PBX and report timing stats. */
  sendEcho(): void {
    if (!this.io) return;

    let packetCount = 0;
    let lastPacketTime: number | null = null;
    let intervals: number[] = [];
    const startTime = Date.now();

    const statsTimer = setInterval(() => {
      if (packetCount === 0 || intervals.length === 0) return;
      const elapsed = (Date.now() - startTime) / 1000;
      const rate = packetCount / elapsed;
      const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      console.log(
        `📊 echo: received=${packetCount}, rate=${rate.toFixed(1)} pkt/s, ` +
          `avgInterval=${avg.toFixed(1)}ms (min=${Math.min(...intervals)}, max=${Math.max(...intervals)})`,
      );
      intervals = [];
    }, 5000);

    this.io.on("disconnect", () => clearInterval(statsTimer));

    this.io.on("audio", (audio: AudioPacket) => {
      this.io?.emit("audio", audio);
      const now = Date.now();
      packetCount++;
      if (lastPacketTime !== null) intervals.push(now - lastPacketTime);
      lastPacketTime = now;
    });
  }

  /** Send a sequence of DTMF digits, spaced by `gapMs`. */
  sendDtmf(digits: string, durationMs = 250, gapMs = 500): void {
    [...digits].forEach((digit, i) => {
      setTimeout(() => {
        console.log(`🔢 Sending DTMF: ${digit}`);
        this.io?.emit("dtmf", {
          sessionId: this.sessionId,
          digit,
          duration: durationMs,
        });
      }, i * (durationMs + gapMs));
    });
  }

  interruption(): void {
    this.io?.emit("interruption", { sessionId: this.sessionId });
  }

  stopStreaming(): void {
    this.isStreaming = false;
    this.isPaused = false;
    if (this.streamTimer) {
      clearTimeout(this.streamTimer);
      this.streamTimer = null;
    }
  }

  hangup(): void {
    console.log("📴 Hanging up...");
    if (this.io?.connected) {
      this.io.emit("hangup", { sessionId: this.sessionId });
    }
  }

  close(): void {
    this.stopStreaming();
    this.saveStream?.end();
    this.io?.disconnect();
  }
}
