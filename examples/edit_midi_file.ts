// Process arguments
import * as fs from "node:fs/promises";
import {
    type ChannelModification,
    MIDI_DRUM_CHANNEL,
    MIDIControllers,
    MIDIUtils,
    SongLoader
} from "../src";

const args = process.argv.slice(2);
if (args.length !== 2) {
    console.info(
        "Usage: tsx index.ts <midi/rmi/xmf input path> <mid output path>"
    );
    process.exit();
}

const file = await fs.readFile(args[0]);
const midi = SongLoader.fromArrayBuffer(file.buffer, args[0]);

// Transpose the song by 2 semitones, without the drums.
// A port has 16 channels and its channel 10 (9 when counted from 0) plays drums
const transposed = new Map<number, ChannelModification>();
for (const channel of midi.usedParts)
    if (channel % 16 !== MIDI_DRUM_CHANNEL)
        transposed.set(channel, { keyShift: 2 });

// The second half of the song is quieter and has no reverb on the first channel
const middle = Math.round(midi.lastVoiceEventTick / 2);

midi.modify([
    { ticks: 0, change: { channels: transposed } },
    {
        ticks: middle,
        change: {
            midiParams: { volume: 0.7 },
            channels: new Map([
                [
                    0,
                    { controllers: new Map([[MIDIControllers.reverbDepth, 0]]) }
                ]
            ])
        }
    }
]);

// Add a message of your own: from the middle on the GS reverb is the "Hall 2" one.
// The events of a track are sorted by their ticks, so the message goes before the first later one
for (const track of midi.tracks) {
    const index = track.events.findIndex((e) => e.ticks > middle);
    // This track ends before the middle
    if (index === -1) continue;
    track.addEvents(
        index,
        MIDIUtils.fromAnalyzedMessage(
            { type: "GS Reverb Param", parameter: "macro", value: 4 },
            { ticks: middle, preferredSystem: "gs" }
        )
    );
    break;
}
// Update the duration, the loop and the other values that come from the events
midi.flush();

await fs.writeFile(args[1], new Uint8Array(midi.writeMIDI()));
console.info(`File written to ${args[1]}`);
