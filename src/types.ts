/** Audio packet exchanged with the PBX over socket.io. */
export interface AudioPacket {
  sessionId: string;
  audioData: Buffer;
  audioFormat: string;
}

/** Dial status updates pushed by the PBX during a call. */
export interface DialStatus {
  sessionId: string;
  status: "Initiated" | "Ringing" | "Connected" | "Hangup" | string;
  [key: string]: unknown;
}

export type Codec = "pcm16" | "alaw" | "ulaw";

export interface StreamerOptions {
  /** Bytes per audio chunk sent to the PBX. 2560 ≈ 160ms of 8kHz PCM16. */
  chunkSize?: number;
  /** Milliseconds between chunks while streaming a file. */
  interval?: number;
  /** Audio format negotiated with the PBX. */
  audioFormat?: string;
}

/** The available test-call variations. */
export type ScenarioName =
  | "echo"
  | "play"
  | "play-once"
  | "play-pause"
  | "play-buffer"
  | "ring-hangup"
  | "dtmf";
