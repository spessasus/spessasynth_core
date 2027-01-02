// Assertion tests for songs that fail to load: a refused sound bank, a preload or a listener that throws.
import { describe, expect, test, vi } from "vitest";
import {
    type BasicMIDI,
    BasicSoundBank,
    MIDIMessageTypes,
    SpessaLog
} from "../../src";
import { makeBank, sineSample } from "../utils/render_bank";
import { addMarker, addNote, midiFile } from "../utils/midi_file";
import { makeSequencer, playFor, renderFor } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

const song = () => midiFile([0], (m) => addNote(m, 0, 960, 1, 0));

function refusedSong() {
    const midi = song();
    midi.embeddedSoundBank = new ArrayBuffer(100);
    return midi;
}

function songWithBank() {
    const midi = song();
    midi.embeddedSoundBank = BasicSoundBank.getSampleSoundBankFile();
    return midi;
}

function songWithFailingPreload(midi: BasicMIDI) {
    midi.getUsedProgramsAndKeys = () => {
        throw new Error("Failed to preload");
    };
    return midi;
}

describe("a song with a refused sound bank", () => {
    test("throws while loading and doesn't play", () => {
        const seq = makeSequencer(song());
        seq.play();
        playFor(seq, 0.1);
        expect(() => {
            seq.loadNewSongList([refusedSong()]);
        }).toThrow("Expected 'RIFF'");
        expect(seq.midiData).toBeUndefined();
        // Apps call play right after loading
        seq.pause();
        seq.play();
        expect(seq.paused).toBe(true);
    });

    test("doesn't stop the next song from playing", () => {
        const seq = makeSequencer(song());
        expect(() => {
            seq.loadNewSongList([refusedSong()]);
        }).toThrow("Expected 'RIFF'");
        seq.loadNewSongList([song()]);
        seq.play();
        playFor(seq, 0.1);
        expect(seq.currentTime).toBeNear(0.1, 0.01);
    });

    test("throws once and ends the playback when a list gets to it", () => {
        const seq = makeSequencer(song(), refusedSong());
        seq.play();
        expect(() => {
            playFor(seq, 2);
        }).toThrow("Expected 'RIFF'");
        playFor(seq, 2);
        expect(seq.isFinished).toBe(true);
        expect(seq.paused).toBe(true);
        expect(seq.currentTime).toBe(0);
    });

    // The marker and the note after it are at the same tick
    test("doesn't break the tick of a listener that loads it", () => {
        const midi = midiFile([0], (m) => {
            addMarker(m, 480, 1, "now");
            addNote(m, 480, 960, 1, 0);
        });
        const seq = makeSequencer(midi);
        const errors = new Array<unknown>();
        seq.onEventCall = (e) => {
            if (
                e.type !== "metaEvent" ||
                e.data.event.statusByte !== MIDIMessageTypes.marker
            )
                return;
            try {
                seq.loadNewSongList([refusedSong()]);
            } catch (error) {
                errors.push(error);
            }
        };
        seq.play();
        playFor(seq, 1);
        expect(errors).toHaveLength(1);
        expect(seq.midiData).toBeUndefined();
        expect(seq.paused).toBe(true);
    });
});

describe("a song that fails to preload", () => {
    test("doesn't leave its sound bank in the synthesizer", () => {
        const seq = makeSequencer(song());
        expect(() => {
            seq.loadNewSongList([songWithFailingPreload(songWithBank())]);
        }).toThrow("Failed to preload");
        expect(seq.synth.soundBankManager.soundBankList).toEqual([]);
    });

    test("unloads the old song", () => {
        const seq = makeSequencer(song());
        seq.play();
        playFor(seq, 0.1);
        const failing = songWithFailingPreload(song());
        expect(() => {
            seq.loadNewSongList([failing]);
        }).toThrow("Failed to preload");
        expect(seq.midiData).toBeUndefined();
        expect(seq.songs).toEqual([failing]);
        expect(seq.paused).toBe(true);
    });
});

test("a song is preloaded without the embedded sound bank of the song before it", () => {
    const seq = makeSequencer(songWithBank());
    expect(seq.synth.soundBankManager.soundBankList).toHaveLength(1);
    const next = song();
    let bankCount = -1;
    vi.spyOn(seq.synth, "preload").mockImplementation(() => {
        bankCount = seq.synth.soundBankManager.soundBankList.length;
    });
    seq.loadNewSongList([next]);
    expect(bankCount).toBe(0);
});

test("a presetListChange listener that throws stops the old song and unloads the new one", () => {
    const seq = makeSequencer(song());
    seq.synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
    seq.play();
    playFor(seq, 0.1);
    expect(seq.synth.voiceCount).toBe(1);
    seq.synth.onEventCall = (e) => {
        if (e.type === "presetListChange") throw new Error("Listener error");
    };
    expect(() => {
        seq.loadNewSongList([songWithBank()]);
    }).toThrow("Listener error");
    seq.synth.onEventCall = undefined;
    renderFor(seq.synth, 0.3);
    expect(seq.synth.voiceCount).toBe(0);
    expect(seq.midiData).toBeUndefined();
    expect(seq.paused).toBe(true);
    expect(seq.synth.soundBankManager.soundBankList.map((b) => b.id)).toEqual([
        "main"
    ]);
});
