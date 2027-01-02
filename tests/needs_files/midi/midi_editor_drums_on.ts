import fs from "node:fs/promises";
import type { ChannelModification, ClearableParameter } from "../../../src";
import { SongLoader, SpessaLog } from "../../../src";

const args = process.argv.slice(2);
if (args.length !== 2) {
    console.info("Usage: tsx index.ts <mid input path> <mid output path>");
    process.exit();
}

const mid = await fs.readFile(args[0]);
const midi = SongLoader.fromArrayBuffer(mid.buffer);

SpessaLog.setLogLevel(true, true, true);

const channels = new Map<number, ClearableParameter<ChannelModification>>([
    [
        0,
        {
            patch: {
                program: 8,
                bankMSB: 0,
                bankLSB: 3,
                isGMGSDrum: true
            }
        }
    ]
]);

midi.modify([
    {
        ticks: 0,
        change: {
            channels
        }
    }
]);

await fs.writeFile(args[1], new Uint8Array(midi.writeMIDI()));
