import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { MIDITestMaker } from "../../sound/midi_test_maker";
import { loadConfig } from "./config";

const renderTestsConfig = await loadConfig();

const SONGS_DIR = path.resolve(import.meta.dirname, "../../sound/songs");
const OUT_DIR = renderTestsConfig.paths.midiDir;

console.info("Cleaning the current output");
await fs.rm(OUT_DIR, {
    force: true,
    recursive: true
});
await fs.mkdir(OUT_DIR, { recursive: true });

const entries = await fs.readdir(SONGS_DIR, { recursive: true });
const files = entries.filter((entry) => entry.endsWith(".ts"));
console.info(`Found ${files.length} songs`);

let generated = 0;

for (const file of files) {
    try {
        const { song } = (await import(
            pathToFileURL(path.join(SONGS_DIR, file)).href
        )) as { song: MIDITestMaker };
        await fs.writeFile(
            path.join(OUT_DIR, `${song.fileName}.mid`),
            new Uint8Array(song.writeMIDI())
        );
        console.info(`${file} written as ${song.fileName}.mid`);
        generated++;
    } catch (error: unknown) {
        console.warn(`Failed to generate ${file}`, error);
    }
}

console.info();
console.info(`Done: ${generated} test MIDI files generated.`);
