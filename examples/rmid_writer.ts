// Process arguments
import * as fs from "node:fs/promises";
import {
    AudioFiles,
    BasicSoundBank,
    SongLoader,
    SoundBankLoader,
    SpessaLog
} from "../src";

const args = process.argv.slice(2);
if (args.length !== 3) {
    console.info(
        "Usage: tsx index.ts <sf2/sf3/dls input path> <mid input path> <rmi output path>"
    );
    process.exit();
}

const sfPath = args[0];
const midPath = args[1];
const outPath = args[2];

// Await sf3 decoder
await BasicSoundBank.ready;

SpessaLog.setLogLevel(true, true, true);

// Load bank and MIDI
const bankFile = await fs.readFile(sfPath);
const bank = SoundBankLoader.fromArrayBuffer(bankFile.buffer);
const midiFile = await fs.readFile(midPath);
const midi = SongLoader.fromArrayBuffer(midiFile.buffer);
console.info("Loaded bank and MIDI!");

// Trim sf2 for midi
bank.trim(midi.getUsedProgramsAndKeys(bank));

// Write rmid. SF3 keeps the compressed samples, SF2 would decode them.
// FLAC and A-law count as compressed, although only Ogg Vorbis is official in SF3
const rmidi = midi.writeRMIDI(
    bank.samples.some((s) => AudioFiles.isCompressed(s.getRawData()))
        ? bank.writeSF3()
        : bank.writeSF2(),
    { soundBank: bank }
);
await fs.writeFile(outPath, new Uint8Array(rmidi));
console.info(`File written to ${outPath}`);
