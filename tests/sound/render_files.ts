// Plays every song in a folder with the code next to this script and writes the sound as raw numbers.
// Usage: tsx render_files.ts <input folder> <output folder>
// The compare_commits.ts script runs it for the older commit too, with the version of this file in that commit
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SongLoader, SoundBankLoader } from "../../src";
import type { RenderSettings } from "./render_song";

const [input, output] = process.argv.slice(2);
const read = (file: string) =>
    new Uint8Array(readFileSync(path.join(input, file))).buffer;

const songs = JSON.parse(
    readFileSync(path.join(input, "settings.json"), "utf8")
) as Record<string, RenderSettings>;
for (const [song, settings] of Object.entries(songs)) {
    try {
        // Imported here, so that an older commit without one of these reports it like any other error
        const core: Record<string, unknown> = await import("../../src");
        // Before 4.5.0 BasicMIDI loaded the songs
        const { fromArrayBuffer } = (core.SongLoader ??
            core.BasicMIDI) as typeof SongLoader;
        const { renderSong } = await import("./render_song");
        const [left, right] = await renderSong(
            fromArrayBuffer(read(`${song}.mid`), `${song}.mid`),
            (core.SoundBankLoader as typeof SoundBankLoader).fromArrayBuffer(
                read("bank.sfe")
            ),
            settings
        );
        const sound = new Float32Array(left.length + right.length);
        sound.set(left);
        sound.set(right, left.length);
        writeFileSync(path.join(output, `${song}.f32`), sound);
    } catch (error) {
        writeFileSync(path.join(output, `${song}_error.txt`), String(error));
    }
}
