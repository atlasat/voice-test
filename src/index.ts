import { parseArgs } from "node:util";
import { AudioStreamer } from "./AudioStreamer.js";
import { loadConfig } from "./config.js";
import { scenarios } from "./scenarios.js";
import type { ScenarioName } from "./types.js";

function printHelp(): void {
  console.log(`
Voice Tester — place a test call and run a chosen scenario.

Usage:
  npm run call -- --to <number> --scenario <name> [options]
  tsx src/index.ts --to <number> --scenario <name> [options]

Options:
  -t, --to <number>        Destination phone/extension (required)
  -s, --scenario <name>    Test variation (default: echo)
  -f, --file <path>        Audio file for play scenarios (default: samples/chandra.pcm)
  -d, --digits <string>    DTMF digits for the dtmf scenario (default: 1)
      --hangup <seconds>   Auto-hangup after N seconds (0 = wait for remote)
      --chunk <bytes>      Chunk size while streaming (default: 2560)
      --interval <ms>      Interval between chunks (default: 160)
      --buffer <bytes>     Custom buffer for play-buffer scenario (default: 1280)
  -h, --help               Show this help

Scenarios:
${Object.values(scenarios)
  .map((s) => `  ${s.name.padEnd(12)} ${s.description}`)
  .join("\n")}

Examples:
  npm run call -- --to 5000 --scenario echo
  npm run call -- --to 5000 --scenario play --file samples/chandra.pcm
  npm run call -- --to 5000 --scenario dtmf --digits 123#
  npm run call -- --to 5000 --scenario play-buffer --buffer 1280
  npm run call -- --to 081234567890 --scenario ring-hangup --hangup 5
`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      to: { type: "string", short: "t" },
      scenario: { type: "string", short: "s", default: "echo" },
      file: { type: "string", short: "f", default: "samples/chandra.pcm" },
      digits: { type: "string", short: "d", default: "1" },
      hangup: { type: "string", default: "0" },
      chunk: { type: "string", default: "2560" },
      interval: { type: "string", default: "160" },
      buffer: { type: "string", default: "1280" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }
  if (!values.to) {
    printHelp();
    console.error("\n❌ Missing required --to <number>");
    process.exit(1);
  }

  const scenarioName = values.scenario as ScenarioName;
  const scenario = scenarios[scenarioName];
  if (!scenario) {
    console.error(`❌ Unknown scenario: ${values.scenario}`);
    console.error(`   Available: ${Object.keys(scenarios).join(", ")}`);
    process.exit(1);
  }

  const config = loadConfig();
  const streamer = new AudioStreamer(config, {
    chunkSize: Number(values.chunk),
    interval: Number(values.interval),
  });

  console.log(`\n🎬 Scenario: ${scenario.name} — ${scenario.description}`);
  console.log(`📞 Calling ${values.to} via ${config.socketServer}\n`);

  // Graceful shutdown on Ctrl+C.
  const shutdown = () => {
    console.log("\n🛑 Shutting down...");
    streamer.hangup();
    setTimeout(() => {
      streamer.close();
      process.exit(0);
    }, 500);
  };
  process.on("SIGINT", shutdown);

  try {
    await streamer.call(values.to!);
    await streamer.connectWebSocket();

    scenario.run({
      streamer,
      audioFile: values.file!,
      dtmfDigits: values.digits!,
      hangupAfter: Number(values.hangup),
      bufferBytes: Number(values.buffer),
    });

    console.log("✅ Connected. Waiting for dial status...\n");
  } catch (error) {
    console.error(
      "❌ Call failed:",
      error instanceof Error ? error.message : error,
    );

    streamer.close();
    process.exit(1);
  }
}

main();
