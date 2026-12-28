// Assertion tests for the resonant filter of Impulse Tracker modules.
// The bank has another kind of filter, so its values are chosen to sound like the one in OpenMPT.
import { describe, expect, test } from "vitest";
import { itFile } from "../utils/tracker_files/it_file";
import {
    playModule,
    type PlayingVoice
} from "../utils/tracker_files/play_module";

type Options = NonNullable<Parameters<typeof itFile>[1]>;
type Instrument = NonNullable<Options["instruments"]>[number];

const play = (rows: string[], options?: Options) =>
    playModule(itFile([rows], options)).first;
const playInstrument = (instrument: Instrument) =>
    play(["C-5 01"], { instruments: [instrument] });

/**
 * Checks the filter of a voice for a cutoff and a resonance from 0 to 127.
 */
function expectFilter(
    voice: PlayingVoice | undefined,
    cutoff: number,
    resonance: number
) {
    // OpenMPT: the frequency is 110 Hz * 2 ^ (0.25 + cutoff / 24), and the resonance goes up to 24 dB
    const cents = 1200 * Math.log2(110 / 8.176) + 300 + cutoff * 50;
    expect(voice!.cutoff, "the cutoff").toBeNear(13_500 - cents, 120);
    // The synthesizer starts 3 dB lower. The peak of this filter isn't as high as the formula says
    expect(voice!.resonance, "the resonance").toBeNear(
        resonance === 0 ? 0 : 30 + (resonance / 128) * 240,
        25
    );
}

test("an instrument sets the cutoff and the resonance", () => {
    expectFilter(playInstrument({ cutoff: 64, resonance: 64 })[0], 64, 64);
    expectFilter(playInstrument({ cutoff: 30, resonance: 100 })[0], 30, 100);
});

test("there is no filter when it's open and has no resonance", () => {
    expect(playInstrument({ cutoff: 127, resonance: 0 })[0]!.cutoff).toBe(0);
});

describe("Zxx", () => {
    test("sets the cutoff, and Z80 to Z8F the resonance", () => {
        const channel = play(["C-5 01 ... Z40", "... .. ... Z88"]);
        expectFilter(channel[6], 64, 64);
    });

    test("stays for the next notes", () => {
        const channel = play(["C-5 01 ... Z88", "... .. ... Z40", "C-5 01"]);
        expectFilter(channel[12], 64, 64);
    });

    test("can have other macros in the file", () => {
        const macros: Options["macros"] = ["F0F001z", "F0F00040"];
        // SF0 is for the resonance here, and Z80 for the cutoff
        const channel = play(["C-5 01 ... Z40", "... .. ... Z80"], { macros });
        expectFilter(channel[6], 64, 64);
    });
});

test("the pitch envelope can move the cutoff, from nothing to all of it", () => {
    const channel = playInstrument({
        cutoff: 100,
        resonance: 64,
        filterEnvelope: {
            points: [
                [0, 32],
                [4, -32],
                [5, 0]
            ]
        }
    });
    for (const [tick, cutoff] of [
        [0, 100],
        [1, 75],
        [2, 50],
        [5, 50]
    ])
        expectFilter(channel[tick], cutoff, 64);
    expect(channel[1]!.hertz).toBeNear(8363, 1);
});
