import { describe, expect, test } from "vitest";
import {
    BasicInstrument,
    BasicPreset,
    BasicSample,
    BasicSoundBank,
    SampleTypes,
    SpessaLog
} from "../../src";
import { renderSong } from "../sound/render_song";
import { song as gsSong } from "../sound/songs/mixes/mix_gs";
import { song as drumSetSong } from "../sound/songs/mixes/gs_user_drum_set";
import { song as xgSong } from "../sound/songs/mixes/mix_xg";
import { makeTestBank } from "../sound/test_bank";

// Checks BasicSoundBank.trim, which removes everything that a song doesn't play

SpessaLog.setLogLevel(false, false, false);
await BasicSoundBank.ready;

const makeSample = (name: string) => {
    const sample = new BasicSample(
        name,
        44_100,
        60,
        0,
        SampleTypes.monoSample,
        0,
        10
    );
    sample.setAudioData(new Float32Array(20).fill(0.5), 44_100);
    return sample;
};

/**
 * Two presets share an instrument with a low, a high and a loud sample, and a third one has its own.
 */
const makeBank = () => {
    const bank = new BasicSoundBank();
    const [low, high, loud, other] = ["low", "high", "loud", "other"].map((n) =>
        makeSample(n)
    );
    const shared = new BasicInstrument();
    shared.name = "shared";
    shared.createZone(low).keyRange = { min: 0, max: 59 };
    shared.createZone(high).keyRange = { min: 60, max: 127 };
    const loudZone = shared.createZone(loud);
    loudZone.velRange = { min: 100, max: 127 };
    const own = new BasicInstrument();
    own.name = "own";
    own.createZone(other);
    const presets = [shared, shared, own].map((instrument, program) => {
        const preset = new BasicPreset(bank);
        preset.name = `preset ${program}`;
        preset.program = program;
        preset.createZone(instrument);
        return preset;
    });
    bank.addSamples([low, high, loud, other]);
    bank.addInstruments([shared, own]);
    bank.addPresets(presets);
    bank.flush();
    return { bank, presets };
};

const names = (elements: readonly { name: string }[]) =>
    elements.map((e) => e.name);

describe("a trimmed sound bank keeps", () => {
    test("the presets that are played, with their instruments and samples", () => {
        const { bank, presets } = makeBank();
        bank.trim(new Map([[presets[2], new Map([[60, new Set([64])]])]]));
        expect(names(bank.presets)).toEqual(["preset 2"]);
        expect(names(bank.instruments)).toEqual(["own"]);
        expect(names(bank.samples)).toEqual(["other"]);
    });

    test("the samples of the keys and velocities that are played", () => {
        const { bank, presets } = makeBank();
        bank.trim(new Map([[presets[0], new Map([[59, new Set([99])]])]]));
        expect(names(bank.samples)).toEqual(["low"]);
    });

    test("a sample that only one velocity of a key needs", () => {
        const { bank, presets } = makeBank();
        bank.trim(new Map([[presets[0], new Map([[60, new Set([1, 100])]])]]));
        expect(names(bank.samples)).toEqual(["high", "loud"]);
    });

    test("what each of two presets plays from the instrument they share", () => {
        const { bank, presets } = makeBank();
        bank.trim(
            new Map([
                [presets[0], new Map([[40, new Set([64])]])],
                [presets[1], new Map([[80, new Set([64])]])]
            ])
        );
        expect(names(bank.instruments)).toEqual(["shared"]);
        expect(names(bank.samples)).toEqual(["low", "high"]);
    });
});

test.each([
    ["GS", gsSong],
    ["User Drum Set", drumSetSong],
    ["XG", xgSong]
])("a %s song sounds the same with the trimmed sound bank", async (_, song) => {
    const settings = { messages: [], locks: [] };
    const full = await makeTestBank();
    const trimmed = await makeTestBank();
    trimmed.trim(song.getUsedProgramsAndKeys(trimmed));
    expect(trimmed.presets.length).toBeLessThan(full.presets.length);
    expect(await renderSong(song, trimmed, settings)).toEqual(
        await renderSong(song, full, settings)
    );
});
