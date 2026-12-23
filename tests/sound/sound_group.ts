import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, type MatcherState, Snapshots, test } from "vitest";
import { type BasicMIDI, MIDIMessageTypes } from "../../src";
import type { SoundGroup } from "./groups";
import {
    compareLoudness,
    type Cue,
    describeChanges,
    type Loudness,
    measureLoudness,
    readLoudness,
    writeLoudness
} from "./loudness";
import { renderSong, SAMPLE_RATE } from "./render_song";
import { loadSongs } from "./load_songs";
import { makeTestBank } from "./test_bank";

declare module "vitest" {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Has to be the same as in Vitest
    interface Matchers<R extends void | Promise<void>, T> {
        /**
         * Compares the loudness of a song with the stored one, with a tolerance.
         * @param file The path of the stored loudness.
         * @param cues The text events of the song, to say where it changed.
         */
        toMatchLoudness: (file: string, cues: Cue[]) => Promise<void>;
    }
}

expect.extend({
    async toMatchLoudness(
        this: MatcherState,
        received: Loudness,
        file: string,
        cues: Cue[]
    ) {
        const changes = existsSync(file)
            ? compareLoudness(
                  received,
                  readLoudness(readFileSync(file, "utf8"))
              )
            : undefined;
        // Vitest would also store the songs that are within the tolerance,
        // And then every accepted change would come with many tiny ones
        if (changes?.length === 0) return { pass: true, message: () => "" };

        const result = await Snapshots.toMatchFileSnapshot.call(
            this,
            writeLoudness(received),
            file
        );
        if (result.pass) return result;
        const { dir, name } = path.parse(file);
        const group = path.basename(dir);
        return {
            pass: false,
            message: () =>
                [
                    ...(changes
                        ? describeChanges(name, changes, cues)
                        : [`${name} has no stored loudness yet`]),
                    `Listen to it:  npm run test:sound -- --group ${group}`,
                    `Accept it:     npx vitest run tests/sound/${group}_test.ts -u`
                ].join("\n")
        };
    }
});

function getCues(song: BasicMIDI): Cue[] {
    const decoder = new TextDecoder();
    return song.tracks
        .flatMap((track) => track.events)
        .filter((event) => event.statusByte === MIDIMessageTypes.text)
        .map((event) => ({
            seconds: song.midiTicksToSeconds(event.ticks),
            text: decoder.decode(event.data).trim()
        }));
}

/**
 * Makes one test for each song of a group, which compares its sound with the stored one.
 * @param group The name of the group.
 */
export async function testSoundGroup(group: SoundGroup) {
    const bank = await makeTestBank();
    const songs = await loadSongs(group);
    const folder = path.join(import.meta.dirname, "expected", group);

    test.each(songs)("$name", async ({ name, song, settings }) => {
        const audio = await renderSong(song, bank, settings);
        const loudness = measureLoudness(audio, SAMPLE_RATE);
        // Silence and NaN must never be stored as the expected sound
        expect(Math.max(...loudness.flat())).toBeGreaterThan(-40);
        await expect(loudness).toMatchLoudness(
            path.join(folder, `${name}.txt`),
            getCues(song)
        );
    });
}
