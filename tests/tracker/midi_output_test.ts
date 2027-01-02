// Assertion tests for the MIDI file that the reader makes from a module, played by the sequencer and the synthesizer.
import { expect, test } from "vitest";
import { SongLoader } from "../../src";
import { frequency } from "../utils/measure_audio";
import { QUANTUM, SAMPLE_RATE } from "../utils/render_bank";
import { makeSequencer, playFor } from "../utils/run_sequencer";
import { itFile } from "../utils/tracker_files/it_file";
import { modFile } from "../utils/tracker_files/mod_file";
import { playModule } from "../utils/tracker_files/play_module";
import { s3mFile } from "../utils/tracker_files/s3m_file";
import { xmFile } from "../utils/tracker_files/xm_file";

function start(file: Uint8Array<ArrayBuffer>) {
    const seq = makeSequencer(SongLoader.fromArrayBuffer(file.buffer));
    seq.play();
    return seq;
}

// The samples have 64 points in each period, their middle C has 8363 points in a second (8287 on the Amiga)
test.each([
    ["C-2 of a MOD file", modFile([["C-2 01"]]), 8287 / 64],
    ["C-4 of an S3M file", s3mFile([["C-4 01"]]), 8363 / 64],
    ["C-4 of an XM file", xmFile([["C-4 01", "...", "...", "..."]]), 8363 / 64],
    ["C-5 of an IT file", itFile([["C-5 01"]]), 8363 / 64]
])("%s sounds at the right pitch", (_, file, hertz) => {
    const seq = start(file);
    const left = new Float32Array(QUANTUM * 150);
    const right = new Float32Array(left.length);
    for (let i = 0; i < left.length; i += QUANTUM) {
        seq.processTick();
        seq.synth.process(left, right, i, QUANTUM);
    }
    expect(frequency(left, 0.1, left.length / SAMPLE_RATE)).toBeNear(
        hertz,
        0.1
    );
});

/**
 * The names of the presets that play, one for each voice in the order of the MIDI channels.
 */
const playingPresets = ({ synth }: ReturnType<typeof start>) =>
    synth.midiChannels.flatMap(({ preset, voiceCount }) =>
        new Array<string | undefined>(voiceCount).fill(preset?.name)
    );

// Channel 10 must not play drums, and the channel after 16 is on the next port
test("all channels play their own sample", () => {
    const numbers = Array.from({ length: 17 }, (_, i) => i + 1);
    const seq = start(
        modFile([[numbers.map((n) => `C-2 ${n}`).join(" | ")]], {
            tag: "17CH",
            channels: 17,
            samples: numbers.map(() => ({}))
        })
    );
    playFor(seq, 0.05);
    expect(playingPresets(seq)).toEqual(numbers.map((n) => `Sample ${n}`));
});

test("there can be more than 128 samples", () => {
    const rows = [0, 1, 2].map((row) =>
        Array.from({ length: 43 }, (_, i) => 43 * row + i + 1)
    );
    const seq = start(
        itFile([rows.map((row) => row.map((n) => `C-5 ${n}`).join(" | "))], {
            samples: rows.flat().map((n) => ({ name: `Number ${n}` }))
        })
    );
    // The third row is from 0.24 to 0.36 seconds
    playFor(seq, 0.3);
    expect(playingPresets(seq)).toEqual(rows[2].map((n) => `Number ${n}`));
});

// The data of the only sample is at the end of the file
test.each([
    [
        "MOD",
        (length: number) => modFile([["C-2 01"]], { samples: [{ length }] })
    ],
    [
        "S3M",
        (length: number) => s3mFile([["C-4 01"]], { samples: [{ length }] })
    ],
    [
        "XM",
        (length: number) =>
            xmFile([["C-4 01"]], { instruments: [{ samples: [{ length }] }] })
    ],
    ["IT", (length: number) => itFile([["C-5 01"]], { samples: [{ length }] })]
])("a cut-off %s file has the start of the sample", (_, make) => {
    const whole = make(640);
    const [cut] = playModule(whole.slice(0, -128)).samples.values();
    expect(cut.getAudioData()).toEqual(
        [...playModule(whole).samples.values()][0].getAudioData().slice(0, 512)
    );
    expect([cut.loopStart, cut.loopEnd]).toEqual([0, 512]);
});
