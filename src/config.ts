import "dotenv/config";

export interface AppConfig {
  socketServer: string;
  apiKey: string;
  audioFormat: string;
}

export function loadConfig(): AppConfig {
  const socketServer = process.env.SOCKET_SERVER;
  const apiKey = process.env.API_KEY;

  if (!socketServer) {
    throw new Error("SOCKET_SERVER is not set. Copy .env.example to .env.");
  }
  if (!apiKey) {
    throw new Error("API_KEY is not set. Copy .env.example to .env.");
  }

  return {
    socketServer,
    apiKey,
    audioFormat: process.env.AUDIO_FORMAT || "pcm16",
  };
}

/** Convert a ws:// or wss:// URL to its http(s):// REST equivalent. */
export function toHttpUrl(wsUrl: string): string {
  if (/^wss/i.test(wsUrl)) return wsUrl.replace(/^wss/i, "https");
  if (/^ws/i.test(wsUrl)) return wsUrl.replace(/^ws/i, "http");
  return wsUrl;
}
