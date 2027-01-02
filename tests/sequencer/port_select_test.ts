// Assertion tests for the F5 port select, which Falcosoft MIDI Player sends in front of the messages for a port.
// It only moves the live input (processMessage). The sequencer's channels include their port already
import { beforeEach, describe, expect, test } from "vitest";
import {
    BasicMIDI,
    MIDIMessageTypes,
    SpessaLog,
    SpessaSynthProcessor,
    type SpessaSynthSequencer
} from "../../src";
import { bankOfPatches } from "../utils/bank_of_patches";
import { addNote, midiFile } from "../utils/midi_file";
import { makeSequencer, playAndSeek, playFor } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

const bank = bankOfPatches([[0, 0, 0, false]]);
const PORT_C = [0xf0, 0xf5, 0x02, 0xf7];

// The channels of the notes that play from now on
function noteChannelsOf(synth: SpessaSynthProcessor) {
    const channels = new Array<number>();
    synth.onEventCall = (e) => {
        if (e.type === "noteOn") channels.push(e.data.channel);
    };
    return channels;
}

// Resets keep the port, and a direct call isn't live input
test("a port select moves the live notes", () => {
    const synth = new SpessaSynthProcessor(44_100);
    synth.soundBankManager.addSoundBank(bank, "main");
    const channels = noteChannelsOf(synth);
    synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
    synth.processMessage([0x90, 60, 100]);
    synth.reset();
    synth.processMessage([0x91, 60, 100]);
    synth.systemExclusive([0xf5, 0x03, 0xf7]);
    synth.processMessage([0x92, 60, 100]);
    synth.noteOn(3, 60, 100);
    expect(channels).toEqual([16, 17, 18, 3]);
});

describe("a live port select while a song plays", () => {
    const song = midiFile([0], (m) => {
        addNote(m, 0, 240, 1, 0);
        addNote(m, 480, 960, 1, 0);
    });
    let seq: SpessaSynthSequencer;
    beforeEach(() => {
        seq = makeSequencer(song);
        seq.synth.soundBankManager.addSoundBank(bank, "main");
        seq.play();
        playFor(seq, 0.1);
        seq.synth.processMessage(PORT_C);
    });

    test("doesn't move the song", () => {
        const channels = noteChannelsOf(seq.synth);
        playFor(seq, 0.5);
        expect(channels).toEqual([0]);
    });

    test("doesn't stop it from pausing", () => {
        expect(() => {
            seq.pause();
        }).not.toThrow();
    });

    for (const [name, next] of [
        ["another song", song],
        ["a song with a duration of 0", midiFile([0])]
    ] as const)
        test(`doesn't stop it from loading ${name}`, () => {
            expect(() => {
                seq.loadNewSongList([next]);
            }).not.toThrow();
        });

    test("doesn't change the error of a refused sound bank", () => {
        const refused = BasicMIDI.copyFrom(song);
        refused.embeddedSoundBank = new ArrayBuffer(100);
        expect(() => {
            seq.loadNewSongList([refused]);
        }).toThrow("Expected 'RIFF'");
    });
});

describe("the port select of a file", () => {
    // Once as a System Exclusive and once in an escape
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, [0xf5, 0x02, 0xf7]);
        m.programChange(10, 1, 3, 6);
        addNote(m, 20, 240, 1, 3);
        m.addEvent(
            480,
            1,
            MIDIMessageTypes.systemExclusiveEscape,
            [0xf0, 0xf5, 0x03, 0xf7]
        );
        m.programChange(490, 1, 4, 7);
        addNote(m, 500, 960, 1, 4);
    });

    test("doesn't move its messages, in playback and in a seek", () => {
        for (const [how, { synth }] of playAndSeek(midi)) {
            expect(synth.midiChannels, how).toHaveLength(16);
            expect(synth.midiChannels[3].patch.program, how).toBe(6);
            expect(synth.midiChannels[4].patch.program, how).toBe(7);
        }
    });

    test("doesn't move its notes, also after a seek", () => {
        const seq = makeSequencer(midi);
        seq.synth.soundBankManager.addSoundBank(bank, "main");
        const channels = noteChannelsOf(seq.synth);
        seq.play();
        playFor(seq, 0.1);
        seq.currentTime = 0.505;
        playFor(seq, 0.1);
        expect(channels).toEqual([3, 4]);
    });
});
