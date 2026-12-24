import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { MIDIControllers, MIDIMessageTypes, MIDIUtils } from "../../src";
import { DelayMemory } from "../../src/synthesizer/audio_engine/effects/dsp/delay_memory";
import { GS_EFFECT_LIST } from "../../src/synthesizer/audio_engine/effects/gs/implementation/dsp/effect_list";
import { XG_EFFECT_TYPES } from "../../src/synthesizer/audio_engine/effects/xg/implementation/dsp/effect_list";
import {
    EFFECTS_OFF,
    getRenderSettings,
    SOUND_GROUPS,
    type SoundEffect,
    type SoundGroup
} from "./groups";
import { loadSongs } from "./load_songs";
import { MIDITestMaker } from "./midi_test_maker";
import { renderSong, type RenderSettings } from "./render_song";
import { makeTestBank } from "./test_bank";

const bank = await makeTestBank();

// What a song sends to use each effect, and the same without it
const USE_EFFECT: Record<
    SoundEffect,
    (song: MIDITestMaker, isUsed: boolean) => void
> = {
    gsReverb: (song, isUsed) =>
        song.cc(MIDIControllers.reverbDepth, isUsed ? 127 : 0),
    gsChorus: (song, isUsed) =>
        song.cc(MIDIControllers.chorusDepth, isUsed ? 127 : 0),
    gsDelay: (song, isUsed) =>
        song.cc(MIDIControllers.variationDepth, isUsed ? 127 : 0),
    // Overdrive or Thru, which is a bit quieter than no insertion effect
    gsInsertion: (song, isUsed) =>
        isUsed ? song.efx(0x01, 0x10) : song.efx(0x00, 0x00),
    xgReverb: (song, isUsed) =>
        song.cc(MIDIControllers.reverbDepth, isUsed ? 127 : 0),
    xgChorus: (song, isUsed) =>
        song.cc(MIDIControllers.chorusDepth, isUsed ? 127 : 0),
    // Connected as a system effect
    xgVariation: (song, isUsed) =>
        song
            .xg(0x02, 0x01, 0x5a, [1])
            .cc(MIDIControllers.variationDepth, isUsed ? 127 : 0),
    // Distortion or Thru on the first part
    xgInsertion: (song, isUsed) =>
        song
            .xg(0x03, 0x00, 0x00, [isUsed ? 0x49 : 0x40, 0x00])
            .xg(0x03, 0x00, 0x0c, [0])
};

function play(effect: SoundEffect, isUsed: boolean, settings: RenderSettings) {
    const song = new MIDITestMaker(effect, {
        system: effect.startsWith("gs") ? "gs" : "xg"
    });
    song.init(0, 0, 0);
    USE_EFFECT[effect](song, isUsed);
    return renderSong(song.note(60, 100).make(), bank, settings);
}

const isSame = (a: Float32Array[], b: Float32Array[]) =>
    a.every((samples, channel) =>
        samples.every((sample, i) => sample === b[channel][i])
    );

test("every folder of songs is a group with a test file", () => {
    const folders = readdirSync(path.join(import.meta.dirname, "songs"));
    expect(new Set(folders)).toEqual(new Set(Object.keys(SOUND_GROUPS)));
    expect(readdirSync(import.meta.dirname)).toEqual(
        expect.arrayContaining(folders.map((folder) => `${folder}_test.ts`))
    );
});

test("every stored text has its song", () => {
    const getNames = (folder: string, ending: string) =>
        readdirSync(path.join(import.meta.dirname, folder), { recursive: true })
            .map(String)
            .filter((file) => file.endsWith(ending))
            .map((file) => file.slice(0, -ending.length));
    expect(getNames("songs", ".ts")).toEqual(
        expect.arrayContaining(getNames("expected", ".txt"))
    );
});

// The System Exclusive messages of all songs
const groups = Object.keys(SOUND_GROUPS) as SoundGroup[];
const songs = await Promise.all(groups.map((group) => loadSongs(group)));
const messages = songs
    .flat()
    .flatMap(({ song }) => song.tracks.flatMap((track) => track.events))
    .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
    .flatMap((e) => MIDIUtils.analyzeSysEx(e.data));

// The effect types that no song plays, as the MIDI bytes
const getMissing = (types: number[], played: Set<number>) =>
    types
        .filter((type) => !played.has(type))
        .map((type) => type.toString(16).padStart(4, "0"));

test("a song plays every GS insertion effect", () => {
    const played = messages
        .filter((m) => m.type === "GS Insertion Param")
        .filter((m) => m.parameter === "type")
        .map((m) => m.value);
    const types = GS_EFFECT_LIST.map(
        (Effect) => new Effect(44_100, new DelayMemory()).type
    );
    expect(getMissing(types, new Set(played))).toEqual([]);
});

test("a song plays every XG effect", () => {
    const played = messages
        .filter(
            (m) =>
                m.type === "XG Reverb Param" ||
                m.type === "XG Chorus Param" ||
                m.type === "XG Variation Param" ||
                m.type === "XG Insertion Param"
        )
        .filter((m) => m.parameter === "type")
        .map((m) => m.value);
    // The blocks share most types, so one of them is enough
    const types = Object.values(XG_EFFECT_TYPES).flatMap((block) => [
        ...block.keys()
    ]);
    expect(getMissing([...new Set(types)], new Set(played))).toEqual([]);
});

test.each(Object.keys(EFFECTS_OFF) as SoundEffect[])(
    "%s can be turned off",
    async (effect) => {
        const dry = await play(effect, false, { messages: [], locks: [] });
        const on = await play(effect, true, getRenderSettings([effect]));
        const off = await play(effect, true, getRenderSettings([]));
        expect(isSame(on, dry)).toBe(false);
        expect(isSame(off, dry)).toBe(true);
    }
);
