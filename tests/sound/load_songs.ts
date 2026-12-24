import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
    type BasicMIDI,
    InterpolationTypes,
    MIDIMessageTypes
} from "../../src";
import { getRenderSettings, SOUND_GROUPS, type SoundGroup } from "./groups";
import type { Cue } from "./loudness";
import type { MIDITestMaker } from "./midi_test_maker";
import type { RenderSettings } from "./render_song";

/**
 * What a song file exports.
 */
interface SongFile {
    song: MIDITestMaker;
    customVibrato?: boolean;
    /**
     * If the song is played once with every interpolation type.
     */
    everyInterpolation?: boolean;
}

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
 * Loads the songs of a group, together with their text events and the settings to play them with.
 * @param group The name of the group.
 */
export async function loadSongs(group: SoundGroup) {
    const folder = path.join(import.meta.dirname, "songs", group);
    const settings = getRenderSettings(SOUND_GROUPS[group]);
    const songs = await Promise.all(
        readdirSync(folder).map(async (file) => {
            const { song, customVibrato, everyInterpolation } = (await import(
                pathToFileURL(path.join(folder, file)).href
            )) as SongFile;
            const loaded = {
                name: path.basename(file, ".ts"),
                song,
                settings: { ...settings, customVibrato } as RenderSettings,
                cues: getCues(song)
            };
            if (!everyInterpolation) return loaded;
            return Object.entries(InterpolationTypes).map(
                ([type, interpolationType]) => ({
                    ...loaded,
                    name: `${loaded.name}_${type}`,
                    settings: { ...loaded.settings, interpolationType }
                })
            );
        })
    );
    return songs.flat();
}
