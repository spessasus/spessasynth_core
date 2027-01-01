// Assertion tests for the RMIDI bank offset correction (BasicMIDI.writeRMIDI with correctBankOffset).
import { describe, expect, test } from "vitest";
import {
    BasicMIDI,
    type BasicSoundBank,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils,
    SongLoader,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";
import {
    bankOfPatches,
    COMMON_PATCHES,
    type TestPatch
} from "../utils/bank_of_patches";
import { describeMessage, eventsOf, hex } from "../utils/describe_message";
import {
    addNote,
    addPort,
    dropPortEvents,
    GM2_ON,
    GM_ON,
    GS_RESET,
    midiFile,
    XG_ON
} from "../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const bank = bankOfPatches(COMMON_PATCHES);

// Writes the RMIDI with the embedded bank and reads it back
function writeAndRead(midi: BasicMIDI, bankOffset = 1, soundBank = bank) {
    const bytes = midi.writeRMIDI(soundBank.writeSFe(), {
        soundBank,
        bankOffset
    });
    return SongLoader.fromArrayBuffer(bytes);
}

// Plays a song and returns what each note plays with, in playing order
function play(midi: BasicMIDI, main: BasicSoundBank) {
    const synth = new SpessaSynthProcessor(11_025, {
        effectsEnabled: false,
        maxBufferSize: 1024
    });
    synth.soundBankManager.addSoundBank(main, "main");
    const notes = new Array<{ preset: string }>();
    const original = synth.getVoices.bind(synth);
    synth.getVoices = (channel, midiNote, velocity) => {
        const part = synth.midiChannels[channel];
        notes.push({
            preset: `part ${channel}: ${part.preset?.name}`,
            ...structuredClone({
                isDrum: part.drumChannel,
                midiParameters: part.midiParameters,
                // The NRPN part parameters are in these
                soundControllers: part.midiControllers.slice(70, 80),
                drumParameters: part.drumParams[midiNote]
            })
        });
        return original(channel, midiNote, velocity);
    };
    const seq = new SpessaSynthSequencer(synth);
    seq.preload = false;
    seq.loadNewSongList([midi]);
    seq.play();
    const l = new Float32Array(1024);
    const r = new Float32Array(1024);
    // With a limit, as nothing stops a test that never ends
    for (let i = 0; i < 10_000 && !seq.paused; i++) {
        seq.processTick();
        synth.process(l, r, 0, 1024);
    }
    expect(seq.paused, "the song ends").toBe(true);
    return notes;
}

const playedPresets = (midi: BasicMIDI, main: BasicSoundBank) =>
    play(midi, main).map((note) => note.preset);

// The written file has to sound like the original one with the embedded bank as its main bank.
// It gets a main bank with the same patches here, so a part that misses the embedded bank plays a decoy preset
function expectSamePlayback(
    midi: BasicMIDI,
    written: BasicMIDI,
    soundBank = bank
) {
    const decoy = bankOfPatches(
        soundBank.presets.map((p): TestPatch => [
            p.bankMSB,
            p.bankLSB,
            p.program,
            p.isGMGSDrum
        ]),
        "decoy "
    );
    const notes = play(midi, soundBank);
    expect(notes).not.toEqual([]);
    expect(play(written, decoy)).toEqual(notes);
}

describe("a program change", () => {
    test("gets its own bank select when it needs another bank than the one before it", () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(0, 1, 0, 0);
            addNote(m, 10, 100, 1, 0);
            // Bank 8 has no program 16, so it plays the one of bank 0
            m.programChange(480, 1, 0, 16);
            addNote(m, 490, 600, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: cc0 ch0=9",
            "0: program ch0=0",
            "10: note 60 ch0",
            "480: cc0 ch0=1",
            "480: program ch0=16",
            "490: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    test("uses the bank select from before a note that still plays the preset of the reset", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.controllerChange(1, 1, 0, MIDIControllers.bankSelect, 8);
            addNote(m, 10, 100, 1, 0);
            m.programChange(480, 1, 0, 0);
            addNote(m, 490, 600, 1, 0);
        });
        const written = writeAndRead(midi, 8);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "0: cc0 ch0=8",
            "0: program ch0=0",
            "1: cc0 ch0=16",
            "10: note 60 ch0",
            "480: program ch0=0",
            "490: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    // A data byte ends at 127
    test("stays as it is when its preset has a bank LSB of 200", () => {
        const wideLSB = bankOfPatches([[0, 200, 0, false]]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.programChange(5, 1, 0, 0);
            addNote(m, 20, 100, 1, 0);
            addNote(m, 20, 100, 1, 1);
        });
        expect(eventsOf(writeAndRead(midi, 1, wideLSB), 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "5: program ch0=0",
            "20: note 60 ch0",
            "20: note 60 ch1"
        ]);
    });
});

describe("a file that is written again", () => {
    const midi = midiFile([0], (m) => {
        m.controllerChange(0, 1, 0, MIDIControllers.bankSelect, 8);
        m.programChange(0, 1, 0, 0);
        addNote(m, 10, 100, 1, 0);
    });

    // Its own offset is taken off before the presets are looked up
    test("gets the new offset instead of the old one", () => {
        const first = writeAndRead(midi, 1);
        const second = writeAndRead(first, 2);
        expect(first.bankOffset).toBe(1);
        expect(second.bankOffset).toBe(2);
        expect(eventsOf(second, 1)).toContain("0: cc0 ch0=10");
        expectSamePlayback(midi, second);
    });

    test("keeps its own offset when it isn't corrected and none is given", () => {
        const first = writeAndRead(midi, 1);
        const second = SongLoader.fromArrayBuffer(
            first.writeRMIDI(bank.writeSFe(), { correctBankOffset: false })
        );
        expect(second.bankOffset).toBe(1);
        expect(eventsOf(second, 1)).toEqual(eventsOf(first, 1));
        expectSamePlayback(midi, second);
    });

    test("gets offset 0 when it is corrected and none is given", () => {
        const second = SongLoader.fromArrayBuffer(
            writeAndRead(midi, 1).writeRMIDI(bank.writeSFe(), {
                soundBank: bank
            })
        );
        expect(second.bankOffset).toBe(0);
        expectSamePlayback(midi, second);
    });
});

// The embedded bank has only the preset on bank 1, the player's own bank plays the rest
test("a song that is not corrected can use the player's own bank next to the embedded one", () => {
    const own = bankOfPatches([[0, 0, 5, false]], "embedded ");
    const midi = midiFile([0], (m) => {
        m.programChange(0, 1, 0, 0);
        addNote(m, 10, 20, 1, 0);
        m.controllerChange(30, 1, 0, MIDIControllers.bankSelect, 1);
        m.programChange(30, 1, 0, 5);
        addNote(m, 40, 50, 1, 0);
    });
    const written = SongLoader.fromArrayBuffer(
        midi.writeRMIDI(own.writeSFe(), {
            soundBank: own,
            bankOffset: 1,
            correctBankOffset: false
        })
    );
    expect(eventsOf(written, 1)).toEqual(eventsOf(midi, 1));
    expect(playedPresets(written, bank)).toEqual([
        playedPresets(midi, bank)[0],
        expect.stringContaining("embedded ")
    ]);
});

test("writing an RMIDI doesn't change the song", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GM_ON);
        m.programChange(5, 1, 0, 0);
        addNote(m, 20, 100, 1, 0);
    });
    const before = BasicMIDI.copyFrom(midi);
    midi.writeRMIDI(bank.writeSFe(), {
        soundBank: bank,
        bankOffset: 1,
        metadata: { name: "Another name" }
    });
    expect(midi).toEqual(before);
});

// GM ignores the bank selects, so a GM System On becomes a GS reset when the presets need another bank
describe("a GM section", () => {
    test("becomes GS, its bank select gives way to the preset GM plays", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GM_ON);
            m.controllerChange(5, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(5, 1, 0, 0);
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "5: cc0 ch0=1",
            "5: program ch0=0",
            "20: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    describe("before a GS reset", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GM_ON);
            m.programChange(5, 1, 0, 16);
            addNote(m, 10, 100, 1, 0);
            m.systemExclusive(200, 1, GS_RESET);
            m.programChange(205, 1, 0, 16);
            addNote(m, 210, 300, 1, 0);
        });

        test("becomes GS too", () => {
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "5: cc0 ch0=1",
                "5: program ch0=16",
                "10: note 60 ch0",
                "200: GS reset",
                "205: cc0 ch0=1",
                "205: program ch0=16",
                "210: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        test("stays GM at offset 0", () => {
            expect(eventsOf(writeAndRead(midi, 0), 1)).toEqual(
                eventsOf(midi, 1)
            );
        });
    });

    test("after notes of its own puts another GS reset at the start", () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(0, 1, 0, 0);
            addNote(m, 10, 100, 1, 0);
            m.systemExclusive(200, 1, GM_ON);
            addNote(m, 210, 300, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 0)).toEqual(["0: GS reset", "0: port 0"]);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: cc0 ch0=9",
            "0: program ch0=0",
            "10: note 60 ch0",
            "200: GS reset",
            "200: cc0 ch0=1",
            "200: program ch0=0",
            "210: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    // GM receives GS messages too
    test("keeps its GS part messages, here a key shift", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GM_ON);
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x11, 0x16, [0x45]));
            m.programChange(10, 1, 0, 16);
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "5: gs 40 11 16 45",
            "10: cc0 ch0=1",
            "10: program ch0=16",
            "20: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    test("corrects the bank select GM ignored for all parts that receive it", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, GM_ON);
            // Part 16 listens to port A
            m.systemExclusive(1, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
            m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(20, 1, 0, 16);
            addNote(m, 30, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "2: cc0 ch0=1",
            "20: program ch0=16",
            "30: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });
});

describe("a reset", () => {
    test("clears the selections, so the notes after it need new ones", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.controllerChange(5, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(5, 1, 0, 0);
            addNote(m, 20, 100, 1, 0);
            m.systemExclusive(200, 1, GS_RESET);
            addNote(m, 220, 300, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "5: cc0 ch0=9",
            "5: program ch0=0",
            "20: note 60 ch0",
            "200: GS reset",
            "200: cc0 ch0=1",
            "200: program ch0=0",
            "220: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    test("after the first notes puts a GS reset at the start", () => {
        const midi = midiFile([0], (m) => {
            m.programChange(0, 1, 0, 16);
            addNote(m, 10, 100, 1, 0);
            m.systemExclusive(200, 1, XG_ON);
            addNote(m, 210, 300, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 0)).toEqual(["0: GS reset", "0: port 0"]);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: cc0 ch0=1",
            "0: program ch0=16",
            "10: note 60 ch0",
            "200: XG on",
            "200: cc0 ch0=1",
            "200: program ch0=0",
            "210: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    test("at the start comes first, also when the track name comes later", () => {
        const midi = new MIDIBuilder({ name: "late name", format: 0 });
        midi.programChange(0, 0, 0, 16);
        addNote(midi, 10, 100, 0, 0);
        const { events } = midi.tracks[0];
        const name = events.find(
            (e) => e.statusByte === MIDIMessageTypes.trackName
        )!;
        name.ticks = 5;
        events.sort((a, b) => a.ticks - b.ticks);
        midi.flush();
        expect(writeAndRead(midi).tracks[0].events[0]).toMatchObject({
            ticks: 0,
            statusByte: MIDIMessageTypes.systemExclusive
        });
    });

    // A program change resets the drum parameters, so the corrected one has to come before them
    describe("gets its selection before a drum edit", () => {
        test("with NRPN", () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                // Pan of key 36
                m.nonRegisteredParameter(5, 1, 9, (0x1c << 7) | 36, 100 << 7);
                addNote(m, 20, 100, 1, 9, 36);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1).slice(0, 5)).toEqual([
                "0: port 0",
                "0: GS reset",
                "0: cc0 ch9=1",
                "0: program ch9=0",
                "5: cc99 ch9=28"
            ]);
            expectSamePlayback(midi, written);
        });

        test("with a drum setup System Exclusive", () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(5, 1, MIDIUtils.gs(0x41, 0x04, 36, [100]));
                addNote(m, 20, 100, 1, 9, 36);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "0: cc0 ch9=1",
                "0: program ch9=0",
                "5: gs 41 04 24 64",
                "20: note 36 ch9"
            ]);
            expectSamePlayback(midi, written);
        });

        // The setup from port A also reaches the drum part of port C, which port A can't address
        test("on another port", () => {
            const midi = midiFile([0, 2], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(5, 1, MIDIUtils.gs(0x41, 0x04, 36, [100]));
                addNote(m, 20, 100, 2, 9, 36);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "0: port 2",
                "0: cc0 ch9=1",
                "0: program ch9=0",
                "0: port 0",
                "5: gs 41 04 24 64"
            ]);
            expectSamePlayback(midi, written);
        });
    });
});

describe("a part System Exclusive", () => {
    // Port B isn't the port of part 0, so a channel message there can't reach it
    test("with an XG bank from another port keeps its place and gets the corrected bank", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(5, 2, MIDIUtils.xg(0x08, 0x00, 0x01, [8]));
            m.programChange(10, 1, 0, 0);
            addNote(m, 20, 100, 1, 0);
            addNote(m, 20, 100, 2, 3);
        });
        const written = writeAndRead(midi);
        // Part 19 gets its selection at the reset
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: XG on",
            "0: xg 08 13 01 01",
            "0: xg 08 13 03 00",
            "10: program ch0=0",
            "20: note 60 ch0"
        ]);
        expect(eventsOf(written, 2)).toEqual([
            "0: port 1",
            "5: xg 08 00 01 09",
            "20: note 60 ch3"
        ]);
        expectSamePlayback(midi, written);
    });

    test("with a second XG program after one bank select gets its own bank select", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(5, 2, MIDIUtils.xg(0x08, 0x00, 0x01, [8]));
            m.systemExclusive(10, 2, MIDIUtils.xg(0x08, 0x00, 0x03, [0]));
            addNote(m, 20, 100, 1, 0);
            m.systemExclusive(200, 2, MIDIUtils.xg(0x08, 0x00, 0x03, [16]));
            addNote(m, 220, 300, 1, 0);
            addNote(m, 20, 100, 2, 3);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 2)).toEqual([
            "0: port 1",
            "5: xg 08 00 01 09",
            "10: xg 08 00 03 00",
            "20: note 60 ch3",
            "200: xg 08 00 01 01",
            "200: xg 08 00 03 10"
        ]);
        expectSamePlayback(midi, written);
    });

    // The part is the only one on its channel
    test("with a GS tone number becomes a bank select and a program change", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x00, [8, 16]));
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "10: cc0 ch0=1",
            "10: program ch0=16",
            "20: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    // Block 50 from port B reaches parts 0 and 1 of port A
    test("with a GS tone number from another port stays one message", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(10, 2, MIDIUtils.gs(0x50, 0x11, 0x00, [8, 16]));
            m.systemExclusive(10, 2, MIDIUtils.gs(0x50, 0x12, 0x00, [0, 0]));
            addNote(m, 20, 100, 1, 0);
            addNote(m, 20, 100, 2, 5);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 2)).toEqual([
            "0: port 1",
            "10: gs 50 11 00 01 10",
            "10: gs 50 12 00 01 00",
            "20: note 60 ch5"
        ]);
        expectSamePlayback(midi, written);
    });

    // The GM section stays GM at offset 0, so nothing has to be corrected
    describe("that stays keeps every byte", () => {
        const tone = MIDIUtils.gs(0x40, 0x11, 0x00, [1, 5]);
        const wrongChecksum = [...tone];
        wrongChecksum[tone.length - 2] ^= 0x01;
        for (const [name, syx] of [
            ["a second F7", [...tone, 0xf7]],
            ["a wrong checksum", wrongChecksum]
        ] satisfies [string, number[]][]) {
            test(`with ${name}`, () => {
                const midi = midiFile([0], (m) => {
                    m.systemExclusive(0, 1, GM_ON);
                    m.systemExclusive(5, 1, syx);
                    addNote(m, 10, 50, 1, 0);
                    m.systemExclusive(100, 1, GS_RESET);
                    addNote(m, 110, 150, 1, 0);
                });
                expect(eventsOf(writeAndRead(midi, 0), 1)).toContain(
                    `5: syx ${hex(syx)}`
                );
            });
        }
    });

    // Part 1 turns into a drum part through port B, so its selection goes in there as a part message too
    test("that goes in uses the GS device ID of the file", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [0], 0x11));
            m.programChange(10, 1, 1, 16);
            m.systemExclusive(15, 2, MIDIUtils.gs(0x50, 0x12, 0x15, [1], 0x11));
            addNote(m, 20, 100, 1, 1);
            addNote(m, 20, 100, 2, 5);
        });
        const written = writeAndRead(midi);
        const toneNumber = MIDIUtils.gs(0x50, 0x12, 0x00, [1, 0], 0x11);
        expect(eventsOf(written, 2)).toContain(`15: syx ${hex(toneNumber)}`);
        expectSamePlayback(midi, written);
    });
});

// A dump is received as if its parameters came one by one, and only a single parameter can be corrected.
// So a dump with a bank that has to change is written as single messages
describe("bulk dumps", () => {
    const xgDump = (address: number[], data: number[]) => {
        const body = [0x00, data.length, ...address, ...data];
        const sum = body.reduce((a, b) => a + b, 0);
        return [0x43, 0x00, 0x4c, ...body, -sum & 0x7f, 0xf7];
    };
    // The MULTI PART defaults for part 1
    const multiPart = xgDump(
        [0x08, 0x01, 0x00],
        [
            0x02, 0x00, 0x00, 0x00, 0x01, 0x01, 0x01, 0x00, 0x40, 0x08, 0x00,
            0x64, 0x40, 0x40, 0x40, 0x00, 0x7f, 0x7f, 0x00, 0x28, 0x00, 0x40,
            0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x0a,
            0x00, 0x00, 0x42, 0x40, 0x40, 0x00, 0x00, 0x00
        ]
    );
    // The second MULTI PART block, it has no bank or program
    const receive = xgDump([0x08, 0x01, 0x30], new Array<number>(0x3f).fill(1));
    // The part's record in a GS SYSTEM/PATCH dump, at decoded offset B8 and with two nibbles per byte
    const record = new Array<number>(0x38).fill(0x40);
    record[0x00] = 8;
    record[0x01] = 0;
    record[0x02] = 0xff;
    record[0x03] = 0xff;
    record[0x04] = 0x00;
    record[0x05] = 0x81;
    record[0x07] = 0x80;
    record[0x08] = 100;
    record[0x18] = 0x00;
    record[0x2b] = 0x00;
    record[0x37] = 0x00;
    const nibbles = record.flatMap((b) => [b >> 4, b & 0x0f]);
    const gsPacket = MIDIUtils.gs(0x48, 0x02, 0x70, nibbles);

    // The part is the only one on its channel, but a message of a dump never becomes a channel message
    for (const [name, reset, dump, channel, corrected] of [
        ["an XG dump of a part", XG_ON, multiPart, 1, "xg 08 01 01 01"],
        // S-YXG50 receives these two as well, although their byte count and checksum are wrong
        [
            "an XG dump from the middle of the block",
            XG_ON,
            [
                0x43, 0x00, 0x4c, 0x00, 0x7f, 0x08, 0x01, 0x01, 0, 0, 0, 1, 0,
                0xf7
            ],
            1,
            "xg 08 01 01 01"
        ],
        [
            "an XG dump that is too short",
            XG_ON,
            [
                0x43, 0x00, 0x4c, 0x00, 0x7f, 0x08, 0x01, 0x00, 2, 0, 0, 0, 0,
                0xf7
            ],
            1,
            "xg 08 01 01 01"
        ],
        ["a GS packet with a part", GS_RESET, gsPacket, 0, "gs 40 11 00 09 00"]
    ] satisfies [string, number[], number[], number, string][]) {
        describe(name, () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, reset);
                m.systemExclusive(5, 1, dump);
                addNote(m, 20, 100, 1, channel);
            });

            test("stays as it is at offset 0", () => {
                expect(eventsOf(writeAndRead(midi, 0), 1)).toEqual(
                    eventsOf(midi, 1)
                );
            });

            test("is split up and gets the corrected bank at offset 1", () => {
                const written = writeAndRead(midi);
                const events = eventsOf(written, 1);
                const dumpText = describeMessage([0xf0, ...dump]);
                expect(events).not.toContain(`5: ${dumpText}`);
                expect(events).toContain(`5: ${corrected}`);
                expect(events).not.toContainEqual(
                    expect.stringMatching(/cc|program/)
                );
                expectSamePlayback(midi, written);
            });
        });
    }

    test("a dump from another port is only split up when it has a bank", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(5, 2, multiPart);
            m.systemExclusive(5, 2, receive);
            addNote(m, 20, 100, 1, 1);
            addNote(m, 20, 100, 2, 3);
        });
        const written = writeAndRead(midi);
        const events = eventsOf(written, 2);
        expect(events).not.toContain(`5: syx ${hex(multiPart)}`);
        expect(events).toContain("5: xg 08 01 01 01");
        expect(events).toContain("5: xg 08 01 03 00");
        expect(events).toContain(`5: syx ${hex(receive)}`);
        expectSamePlayback(midi, written);
        // Nothing needs another bank at offset 0
        expect(eventsOf(writeAndRead(midi, 0), 2)).toEqual(eventsOf(midi, 2));
    });
});

describe("a drum part", () => {
    test("made by a part mode message selects its kit, which needs the corrected bank", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [1]));
            addNote(m, 20, 100, 1, 10);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "5: gs 40 1a 15 01",
            "5: cc0 ch10=1",
            "5: program ch10=0",
            "20: note 60 ch10"
        ]);
        expectSamePlayback(midi, written);
    });

    // The drum bank is the only way to a GS kit in XG, so the file's bank has to stay
    test("of an XG part mode message keeps the drum bank when only a GS kit is there", () => {
        const kitOnly = bankOfPatches([
            [0, 0, 0, false],
            [0, 0, 0, true]
        ]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0x02]));
            addNote(m, 20, 100, 1, 3);
        });
        expect(eventsOf(writeAndRead(midi, 1, kitOnly), 1)).toEqual(
            eventsOf(midi, 1)
        );
    });

    // Channel 10 of XG refuses a melodic bank
    test("that is protected keeps the file's program change when the bank has no kit", () => {
        const melodicOnly = bankOfPatches([[0, 0, 0, false]]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.programChange(10, 1, 9, 25);
            addNote(m, 20, 100, 1, 9, 36);
        });
        expect(eventsOf(writeAndRead(midi, 1, melodicOnly), 1)).toEqual(
            eventsOf(midi, 1)
        );
    });

    // The SFX kit bank (126) also makes it a drum setup part. The bank has no such kit, so a melodic preset plays,
    // And the bank of that one would take the part out of its drum setup
    test("keeps its drum setup when the bank doesn't have its kit", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.controllerChange(5, 1, 1, MIDIControllers.bankSelect, 126);
            m.programChange(5, 1, 1, 0);
            addNote(m, 20, 100, 1, 1);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual(eventsOf(midi, 1));
        expect(play(written, bank)).toEqual(play(midi, bank));
    });

    test("keeps its kit when the bank has an SFX kit too", () => {
        const kits = bankOfPatches([...COMMON_PATCHES, [126, 0, 0, false]]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            addNote(m, 20, 100, 1, 9);
            m.controllerChange(200, 1, 9, MIDIControllers.bankSelect, 126);
            m.programChange(200, 1, 9, 0);
            addNote(m, 210, 300, 1, 9);
        });
        expect(playedPresets(midi, kits)).toEqual([
            "part 9: 127:0:0",
            "part 9: 126:0:0"
        ]);
        const written = writeAndRead(midi, 1, kits);
        expect(eventsOf(written, 1)).toEqual(eventsOf(midi, 1));
        expectSamePlayback(midi, written, kits);
    });

    // The program change became the one of the fallback kit, but the part keeps program 25 for the melodic mode
    test("that turns melodic gets its own program again", () => {
        const embedded = bankOfPatches([
            [0, 0, 0, false],
            [0, 0, 25, false],
            [127, 0, 0, false]
        ]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.controllerChange(5, 1, 3, MIDIControllers.bankSelect, 127);
            m.programChange(5, 1, 3, 25);
            addNote(m, 10, 100, 1, 3);
            m.systemExclusive(200, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0x00]));
            addNote(m, 210, 300, 1, 3);
        });
        const written = writeAndRead(midi, 0, embedded);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: XG on",
            "5: cc0 ch3=127",
            "5: program ch3=0",
            "10: note 60 ch3",
            "200: xg 08 03 07 00",
            "200: program ch3=25",
            "210: note 60 ch3"
        ]);
        expectSamePlayback(midi, written, embedded);
    });

    // A part on a drum bank that plays a melodic preset isn't a drum part, so its part mode change selects program 0
    test("is only one when its kit is there", () => {
        const melodicOnly = bankOfPatches([
            [0, 0, 0, false],
            [0, 0, 16, false]
        ]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.controllerChange(5, 1, 3, MIDIControllers.bankSelect, 127);
            m.programChange(5, 1, 3, 0);
            m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0x01]));
            m.systemExclusive(100, 1, XG_ON);
            addNote(m, 120, 200, 1, 3);
        });
        const written = writeAndRead(midi, 1, melodicOnly);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: XG on",
            "5: cc0 ch3=127",
            "5: program ch3=0",
            "10: xg 08 03 07 01",
            "100: XG on",
            "100: cc0 ch3=1",
            "100: program ch3=0",
            "120: note 60 ch3"
        ]);
        expectSamePlayback(midi, written, melodicOnly);
    });
});

describe("a file that moves parts to other channels", () => {
    test("gets corrections only for the program changes a part receives", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            // Part 1 listens to channel 0, nothing listens to channel 1 any more
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.programChange(10, 1, 1, 16);
            m.programChange(11, 1, 0, 16);
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "5: gs 40 12 02 00",
            "10: program ch1=16",
            "11: cc0 ch0=1",
            "11: program ch0=16",
            "20: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    test("gets nothing for a part with Rx OFF", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x10]));
            m.programChange(10, 1, 1, 16);
            addNote(m, 20, 100, 1, 0);
            addNote(m, 30, 100, 1, 1);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "0: cc0 ch0=1",
            "0: program ch0=0",
            "5: gs 40 12 02 10",
            "10: program ch1=16",
            "20: note 60 ch0",
            "30: note 60 ch1"
        ]);
        expectSamePlayback(midi, written);
    });

    // Part 1's reverb send as CC 91 on channel 1 would reach nothing
    test("keeps its part System Exclusives", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x12, 0x22, [100]));
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "0: cc0 ch0=1",
            "0: program ch0=0",
            "0: cc0 ch1=1",
            "0: program ch1=0",
            "5: gs 40 12 02 00",
            "6: gs 40 12 22 64",
            "20: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });

    test("gets the selection of a moved part before the move, on the part's own channel", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.programChange(5, 1, 0, 16);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "0: cc0 ch1=1",
            "0: program ch1=0",
            "5: cc0 ch0=1",
            "5: program ch0=16",
            "10: gs 40 12 02 00",
            "20: note 60 ch0"
        ]);
        expectSamePlayback(midi, written);
    });
});

// Several parts that receive one channel
describe("a layer", () => {
    test("of parts from two ports keeps the part messages for the part without its own channel", () => {
        const midi = midiFile([0, 1], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            // Part 16 listens to port A
            m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
            m.systemExclusive(15, 2, MIDIUtils.gs(0x40, 0x11, 0x19, [90]));
            addNote(m, 20, 100, 1, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "0: cc0 ch0=1",
            "0: program ch0=0",
            "0: gs 50 11 00 01 00",
            "20: note 60 ch0"
        ]);
        expect(eventsOf(written, 2)).toEqual([
            "0: port 1",
            "10: gs 00 01 11 00",
            "15: gs 40 11 19 5a"
        ]);
        expectSamePlayback(midi, written);
    });

    // Bank 8, program 0 is 8:0:0 for the melodic part 0 and kit 0 for the drum part 16
    describe("whose parts need different banks", () => {
        test("keeps the file's program change, each part gets a tone number after it", () => {
            const midi = midiFile([0, 1], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
                m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
                m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
                m.programChange(20, 1, 0, 0);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "20: cc0 ch0=8",
                "20: program ch0=0",
                "20: gs 40 11 00 09 00",
                "20: gs 50 11 00 01 00",
                "30: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Part 0's later program change must not write them again
        test("leaves a part its selection when it goes back to its own port", () => {
            const midi = midiFile([0, 1], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
                m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
                m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
                m.programChange(20, 1, 0, 0);
                addNote(m, 30, 100, 1, 0);
                m.systemExclusive(200, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
                m.programChange(300, 1, 0, 16);
                addNote(m, 310, 400, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1).slice(-3)).toEqual([
                "300: cc0 ch0=1",
                "300: program ch0=16",
                "310: note 60 ch0"
            ]);
            expect(eventsOf(written, 2)).toEqual([
                "0: port 1",
                "10: gs 00 01 11 00",
                "12: gs 40 11 15 01",
                "200: gs 00 01 11 01"
            ]);
            expectSamePlayback(midi, written);
        });

        test("gets them when a part turns into a drum part", () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                m.programChange(10, 1, 0, 16);
                m.systemExclusive(15, 1, MIDIUtils.gs(0x40, 0x12, 0x15, [1]));
                addNote(m, 20, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "5: gs 40 12 02 00",
                "10: cc0 ch0=1",
                "10: program ch0=16",
                "15: gs 40 12 15 01",
                "15: gs 40 12 00 01 00",
                "20: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Part 1 is on the drum bank, so only the melodic part 0 needs another bank
        test("gets XG part messages in XG", () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, XG_ON);
                m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x01, 0x04, [0]));
                m.systemExclusive(6, 1, MIDIUtils.xg(0x08, 0x01, 0x01, [127]));
                m.programChange(21, 1, 0, 0);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: XG on",
                "5: xg 08 01 04 00",
                "6: xg 08 01 01 7f",
                "21: program ch0=0",
                "21: xg 08 00 01 01",
                "21: xg 08 00 03 00",
                "30: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // XG part numbers reach every part of the group, so part 16 can be corrected from port A
        test("gets XG part messages for a part on a port without a track", () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, XG_ON);
                m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x10, 0x04, [0]));
                m.systemExclusive(6, 1, MIDIUtils.xg(0x08, 0x00, 0x01, [127]));
                m.programChange(21, 1, 0, 0);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(written.midiChannelCount).toBe(32);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: XG on",
                "5: xg 08 10 04 00",
                "6: xg 08 00 01 7f",
                "21: program ch0=0",
                "21: xg 08 10 01 01",
                "21: xg 08 10 03 00",
                "30: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });
    });

    // GS has no block for port C on port A.
    // So the selection of part 32 goes in from port C, between two MIDI Port events right after the program change
    describe("with a part that the port of the program change can't address", () => {
        const layer = (m: MIDIBuilder, trackC: number) => {
            m.systemExclusive(0, 1, GS_RESET);
            // Part 32 is a drum part and listens to port A
            m.systemExclusive(10, trackC, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
            m.systemExclusive(12, trackC, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
            m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(20, 1, 0, 0);
            // Port C only counts with a note
            addNote(m, 40, 100, trackC, 5);
        };
        const corrected = [
            "20: cc0 ch0=8",
            "20: program ch0=0",
            "20: gs 40 11 00 09 00",
            "20: port 2",
            "20: gs 40 11 00 01 00",
            "20: port 0"
        ];
        const eventsFrom20 = (midi: BasicMIDI, track: number) =>
            eventsOf(midi, track).filter((e) => !/^\d:/.test(e));

        test("switches to its port and back", () => {
            const midi = midiFile([0, 2], (m) => {
                layer(m, 2);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsFrom20(written, 1)).toEqual([
                ...corrected,
                "30: note 60 ch0"
            ]);
            expect(eventsOf(written, 2)).toEqual(eventsOf(midi, 2));
            expectSamePlayback(midi, written);
        });

        test("does so before a drum note at the same tick", () => {
            const midi = midiFile([0, 2], (m) => {
                layer(m, 2);
                addNote(m, 20, 25, 1, 9, 36);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsFrom20(written, 1)).toEqual([
                ...corrected,
                "20: note 36 ch9",
                "30: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // It corrects the part again, a tone number on the track of port C would undo that
        test("does so before a program change of another track at the same tick", () => {
            const midi = midiFile([0, 0, 2], (m) => {
                layer(m, 3);
                m.programChange(20, 2, 0, 16);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsFrom20(written, 1)).toEqual([
                ...corrected,
                "30: note 60 ch0"
            ]);
            expect(eventsFrom20(written, 2)).toEqual([
                "20: cc0 ch0=1",
                "20: program ch0=16"
            ]);
            expect(eventsOf(written, 3)).toEqual(eventsOf(midi, 3));
            expectSamePlayback(midi, written);
        });

        test("does so before the note of a track that switches to port A at the same tick", () => {
            const midi = midiFile([0, 1, 2], (m) => {
                layer(m, 3);
                addPort(m, 20, 2, 0);
                addNote(m, 20, 60, 2, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsFrom20(written, 1)).toEqual(corrected);
            expect(eventsFrom20(written, 2)).toEqual([
                "20: port 0",
                "20: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Part 32 uses drum map 1
        test("does so before a drum setup for another map at the same tick", () => {
            const midi = midiFile([0, 2], (m) => {
                layer(m, 2);
                m.systemExclusive(20, 1, MIDIUtils.gs(0x41, 0x14, 36, [100]));
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsFrom20(written, 1)).toEqual([
                ...corrected,
                "20: gs 41 14 24 64",
                "30: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Track B switches to port C and resets, which moves part 32 back and makes it melodic.
        // The selection after the reset has to be the last one for the part
        test("gives the part its last selection after a reset at the same tick", () => {
            const embedded = bankOfPatches([
                ...COMMON_PATCHES,
                [8, 0, 16, false]
            ]);
            const midi = midiFile([0, 1, 2], (m) => {
                addPort(m, 20, 2, 2);
                m.systemExclusive(20, 2, GS_RESET);
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(10, 3, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
                m.systemExclusive(12, 3, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
                m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
                m.programChange(20, 1, 0, 16);
                addNote(m, 30, 100, 1, 0);
                addNote(m, 40, 100, 3, 0);
            });
            expectSamePlayback(midi, writeAndRead(midi, 1, embedded), embedded);
        });

        // A track with notes and no port event can't get one, so nothing on it can reach part 32.
        // The selection waits for the next event that reaches the part, here its volume at tick 100
        describe("and no port event on the track", () => {
            for (const noteTicks of [20, 30]) {
                test(`waits for the part's next event, with a note at tick ${noteTicks}`, () => {
                    const midi = midiFile([0, 2, 0], (m) => {
                        m.systemExclusive(0, 1, GS_RESET);
                        m.systemExclusive(
                            10,
                            2,
                            MIDIUtils.gs(0x00, 0x01, 0x21, [0])
                        );
                        m.systemExclusive(
                            12,
                            2,
                            MIDIUtils.gs(0x40, 0x11, 0x15, [1])
                        );
                        m.controllerChange(
                            20,
                            1,
                            0,
                            MIDIControllers.bankSelect,
                            8
                        );
                        m.programChange(20, 1, 0, 0);
                        addNote(m, noteTicks, 60, 1, 0);
                        m.systemExclusive(
                            100,
                            2,
                            MIDIUtils.gs(0x40, 0x11, 0x19, [90])
                        );
                        addNote(m, 110, 150, 2, 5);
                        // A note on port A, so track 1 gets that port
                        addNote(m, 1, 5, 3, 3);
                        dropPortEvents(m, 1);
                    });
                    expect(eventsOf(writeAndRead(midi), 2)).toEqual([
                        "0: port 2",
                        "10: gs 00 01 21 00",
                        "12: gs 40 11 15 01",
                        "100: gs 40 11 00 01 00",
                        "100: gs 40 11 19 5a",
                        "110: cc0 ch5=1",
                        "110: program ch5=0",
                        "110: note 60 ch5"
                    ]);
                });
            }
        });
    });

    describe("that shares a bank select", () => {
        // Part 0's program change gets its own bank select, and part 16's uses the shared one
        test("keeps it for a part that has left the channel since", () => {
            const midi = midiFile([0, 1], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(1, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
                m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
                m.systemExclusive(3, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
                m.programChange(20, 1, 0, 0);
                addNote(m, 30, 100, 1, 0);
                m.programChange(110, 2, 0, 16);
                addNote(m, 120, 200, 2, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "2: cc0 ch0=1",
                "20: cc0 ch0=9",
                "20: program ch0=0",
                "30: note 60 ch0"
            ]);
            expect(eventsOf(written, 2)).toEqual([
                "0: port 1",
                "1: gs 00 01 11 00",
                "3: gs 00 01 11 01",
                "110: program ch0=16",
                "120: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Bank LSB 1 has the kit of part 1, but no program 5 for part 0
        test("keeps it for a part that got its kit with it from a part mode message", () => {
            const midi = midiFile([0], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                m.controllerChange(6, 1, 0, MIDIControllers.bankSelectLSB, 1);
                m.systemExclusive(7, 1, MIDIUtils.gs(0x40, 0x12, 0x15, [1]));
                m.systemExclusive(8, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [1]));
                m.programChange(10, 1, 0, 5);
                addNote(m, 20, 100, 1, 0);
                addNote(m, 20, 100, 1, 1);
            });
            const withKit = bankOfPatches([
                ...COMMON_PATCHES,
                [0, 0, 5, false],
                [0, 1, 0, true]
            ]);
            const written = writeAndRead(midi, 1, withKit);
            expect(eventsOf(written, 1)).toContain("6: cc32 ch0=1");
            expectSamePlayback(midi, written, withKit);
        });

        test("doesn't share it with a part that joins the channel later", () => {
            const midi = midiFile([0, 1], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
                m.systemExclusive(3, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
                m.programChange(20, 1, 0, 0);
                addNote(m, 30, 100, 1, 0);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 1)).toEqual([
                "0: port 0",
                "0: GS reset",
                "2: cc0 ch0=8",
                "20: program ch0=0",
                "20: gs 40 11 00 09 00",
                "20: gs 50 11 00 01 00",
                "30: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });
    });
});

// The reset comes from port A, and the part is on a port that only another track plays on
describe("the selection after a reset for a part of another port", () => {
    // Track 2 plays on port A first, so track 1 gets that port without a port event.
    // Port E is in another group of 4 ports, no block address reaches it from port A
    const switchToPortE = (
        m: MIDIBuilder,
        beforeTheNote?: (m: MIDIBuilder) => void
    ) => {
        m.systemExclusive(0, 1, GS_RESET);
        addNote(m, 10, 100, 1, 0);
        addNote(m, 1, 5, 2, 3);
        addPort(m, 10, 2, 4);
        beforeTheNote?.(m);
        addNote(m, 20, 100, 2, 0);
    };
    const selectionsOnPortA = [
        "0: GS reset",
        "0: cc0 ch0=1",
        "0: program ch0=0",
        "0: cc0 ch3=1",
        "0: program ch3=0"
    ];

    test("goes in right after the reset, on that port", () => {
        const midi = midiFile([0, 0], (m) => switchToPortE(m));
        const written = writeAndRead(midi);
        expect(written.midiChannelCount).toBe(80);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            ...selectionsOnPortA,
            "0: port 4",
            "0: cc0 ch0=1",
            "0: program ch0=0",
            "0: port 0",
            "10: note 60 ch0"
        ]);
        expect(eventsOf(written, 2)).toEqual(eventsOf(midi, 2));
        expectSamePlayback(midi, written);
    });

    test("comes before the changes of another track at the tick of the reset", () => {
        const midi = midiFile([0, 0, 2], (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            addNote(m, 10, 50, 3, 0);
            m.systemExclusive(200, 1, GS_RESET);
            // Part 1 listens to channel 0 of port C from here on
            m.systemExclusive(200, 2, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.systemExclusive(200, 2, MIDIUtils.gs(0x00, 0x01, 0x01, [2]));
            addNote(m, 210, 300, 3, 0);
        });
        const written = writeAndRead(midi);
        expect(eventsOf(written, 1)).toEqual([
            "0: port 0",
            "0: GS reset",
            "0: port 2",
            "0: cc0 ch0=1",
            "0: program ch0=0",
            "0: port 0",
            "200: GS reset",
            "200: cc0 ch0=1",
            "200: program ch0=0",
            "200: port 2",
            "200: cc0 ch0=1",
            "200: program ch0=0",
            "200: port 0"
        ]);
        expect(eventsOf(written, 2)).toEqual(eventsOf(midi, 2));
        expect(eventsOf(written, 3)).toEqual(eventsOf(midi, 3));
        expectSamePlayback(midi, written);
    });

    // Such a track can't get a port event, so the selection waits for the first event that reaches the part
    describe("when the track of the reset has notes and no port event", () => {
        test("goes in before the first note of the part", () => {
            const midi = midiFile([0, 0], (m) => {
                switchToPortE(m);
                dropPortEvents(m, 1);
            });
            const written = writeAndRead(midi);
            expect(written.midiChannelCount).toBe(80);
            expect(eventsOf(written, 1)).toEqual([
                ...selectionsOnPortA,
                "10: note 60 ch0"
            ]);
            expect(eventsOf(written, 2)).toEqual([
                "0: port 0",
                "1: note 60 ch3",
                "10: port 4",
                "20: cc0 ch0=1",
                "20: program ch0=0",
                "20: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Part 65 joins channel 0 of port E as a drum part, so no channel reaches only one of the two
        test("goes in as part tone numbers for the parts of a layer", () => {
            const midi = midiFile([0, 0], (m) => {
                switchToPortE(m, () => {
                    m.systemExclusive(
                        12,
                        2,
                        MIDIUtils.gs(0x40, 0x12, 0x02, [0])
                    );
                    m.systemExclusive(
                        13,
                        2,
                        MIDIUtils.gs(0x40, 0x12, 0x15, [1])
                    );
                });
                dropPortEvents(m, 1);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 2)).toEqual([
                "0: port 0",
                "1: note 60 ch3",
                "10: port 4",
                "12: gs 40 12 02 00",
                "13: gs 40 12 15 01",
                "13: gs 40 12 00 01 00",
                "20: gs 40 11 00 01 00",
                "20: note 60 ch0"
            ]);
            expectSamePlayback(midi, written);
        });

        // Channel 0 still reaches only this part there, and channel 1 none after part 33 is off
        test("goes in before the part moves to another channel", () => {
            const midi = midiFile([0, 0], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                addNote(m, 20, 100, 1, 0);
                addNote(m, 1, 5, 2, 3);
                addPort(m, 10, 2, 2);
                m.systemExclusive(
                    12,
                    2,
                    MIDIUtils.gs(0x40, 0x12, 0x02, [0x10])
                );
                m.systemExclusive(14, 2, MIDIUtils.gs(0x40, 0x11, 0x02, [1]));
                addNote(m, 20, 100, 2, 1);
                dropPortEvents(m, 1);
            });
            const written = writeAndRead(midi);
            expect(eventsOf(written, 2)).toEqual([
                "0: port 0",
                "1: note 60 ch3",
                "10: port 2",
                "12: gs 40 12 02 10",
                "14: cc0 ch0=1",
                "14: program ch0=0",
                "14: gs 40 11 02 01",
                "20: note 60 ch1"
            ]);
            expectSamePlayback(midi, written);
        });
    });
});

// The writer selects the embedded preset by its own bank LSB.
// A map left in the file would send that selection to another map of the main bank
describe("the TONE MAP-0 NUMBER (40 4x 01)", () => {
    const patches: TestPatch[] = [
        [0, 0, 0, false],
        [0, 0, 33, false],
        [0, 0, 0, true]
    ];
    const embedded = bankOfPatches(patches);
    const main = bankOfPatches(
        [
            ...patches,
            [0, 1, 0, false],
            [0, 1, 33, false],
            [1, 1, 33, false],
            [0, 1, 0, true]
        ],
        "decoy "
    );
    const toneMap = MIDIUtils.gs(0x40, 0x41, 0x01, [1]);
    // The second byte of part 1's extension record in a dump, which starts at decoded offset 7A8
    const nibble = 0x7_a9 * 2;
    const packet = MIDIUtils.gs(0x48, nibble >> 7, nibble & 0x7f, [0, 1]);
    for (const [name, build] of [
        ["on its own", (m) => m.systemExclusive(5, 1, toneMap)],
        [
            "between two program changes",
            (m) => {
                m.programChange(5, 1, 0, 0);
                m.systemExclusive(6, 1, toneMap);
            }
        ],
        [
            "with a bank LSB after it",
            (m) => {
                m.systemExclusive(5, 1, toneMap);
                m.controllerChange(6, 1, 0, MIDIControllers.bankSelectLSB, 2);
            }
        ],
        ["in a part dump packet", (m) => m.systemExclusive(5, 1, packet)]
    ] satisfies [string, (m: MIDIBuilder) => void][])
        for (const offset of [0, 1])
            test(`${name} doesn't move the preset at offset ${offset}`, () => {
                const midi = midiFile([0], (m) => {
                    m.systemExclusive(0, 1, GS_RESET);
                    build(m);
                    m.programChange(10, 1, 0, 33);
                    addNote(m, 20, 100, 1, 0);
                });
                const written = writeAndRead(midi, offset, embedded);
                expect(eventsOf(written, 1)).toContainEqual(
                    expect.stringContaining("gs 40 41 01 00")
                );
                expect(playedPresets(written, main)).toEqual([
                    "part 0: 0:0:33"
                ]);
            });
});

// GM ignores the bank selects of a corrected selection, so the section becomes GS at offset 0 too.
// The reset after it keeps the map in effect
describe("a TONE MAP-0 NUMBER in a GM section before another reset", () => {
    const patches: TestPatch[] = [
        [0, 0, 0, false],
        [0, 0, 5, false],
        [0, 0, 0, true]
    ];
    const maps: TestPatch[] = [
        [0, 3, 0, false],
        [0, 3, 5, false]
    ];
    const main = bankOfPatches([...patches, ...maps], "decoy ");
    // Map 3 for the first part of the port
    const toneMap = (deviceID = 0x10) =>
        MIDIUtils.gs(0x40, 0x41, 0x01, [3], deviceID);
    const songs: [string, BasicMIDI][] = [
        ...[0x10, 0x90].flatMap((deviceID): typeof songs =>
            [false, true].map((selects) => [
                `for device ${deviceID}, with ${selects ? "a program change" : "the program of the reset"} after it`,
                midiFile([0], (m) => {
                    m.systemExclusive(0, 1, GM_ON);
                    m.systemExclusive(5, 1, toneMap(deviceID));
                    m.programChange(10, 1, 0, 5);
                    addNote(m, 20, 70, 1, 0);
                    m.systemExclusive(200, 1, GS_RESET);
                    if (selects) m.programChange(210, 1, 0, 0);
                    addNote(m, 220, 270, 1, 0);
                })
            ])
        ),
        [
            "that comes from a GS section before it",
            midiFile([0], (m) => {
                m.systemExclusive(0, 1, GS_RESET);
                m.systemExclusive(5, 1, toneMap());
                m.programChange(10, 1, 0, 5);
                addNote(m, 20, 70, 1, 0);
                m.systemExclusive(100, 1, GM_ON);
                m.programChange(110, 1, 0, 5);
                addNote(m, 120, 170, 1, 0);
                m.systemExclusive(200, 1, GS_RESET);
                m.programChange(210, 1, 0, 5);
                addNote(m, 220, 270, 1, 0);
            })
        ],
        [
            "for a part of port C, with the resets on a track without a port",
            midiFile([0, 1, 2], (m) => {
                m.systemExclusive(0, 1, GM_ON);
                addNote(m, 20, 70, 1, 1);
                addNote(m, 20, 70, 2, 1);
                m.systemExclusive(5, 3, toneMap());
                m.programChange(10, 3, 0, 5);
                addNote(m, 20, 70, 3, 0);
                m.systemExclusive(200, 1, GS_RESET);
                m.programChange(210, 3, 0, 5);
                addNote(m, 220, 270, 3, 0);
                dropPortEvents(m, 1);
            })
        ]
    ];
    for (const [name, midi] of songs) {
        test(`${name} plays the presets of the map`, () => {
            const embedded = bankOfPatches([...patches, ...maps]);
            const presets = playedPresets(midi, embedded);
            const written = writeAndRead(midi, 0, embedded);
            expect(presets).toContainEqual(expect.stringContaining("0:3:"));
            expect(playedPresets(written, main)).toEqual(presets);
        });

        test(`${name} plays map 0 when the bank doesn't have the map`, () => {
            const embedded = bankOfPatches(patches);
            const presets = playedPresets(midi, embedded);
            const written = writeAndRead(midi, 0, embedded);
            expect(presets).not.toContainEqual(expect.stringContaining("0:3:"));
            expect(playedPresets(written, main)).toEqual(presets);
        });
    }
});

// The song selects the bank with the offset, and the bank itself doesn't have it
test("the presets that an RMIDI uses are found in its own bank", () => {
    const own = bankOfPatches([
        [0, 0, 0, false],
        [0, 0, 5, false],
        [1, 0, 5, false]
    ]);
    const midi = writeAndRead(
        midiFile([0], (m) => {
            m.programChange(0, 1, 0, 5);
            addNote(m, 10, 100, 1, 0);
        }),
        1,
        own
    );
    const embedded = SoundBankLoader.fromArrayBuffer(midi.embeddedSoundBank!);
    const used = [...midi.getUsedProgramsAndKeys(embedded).keys()];
    expect(used.map((p) => p.name)).toEqual(["0:0:5"]);
});

// GM2 starts with bank 121, and one below it are its drums
test("a GM2 song without a bank select uses no drums at a bank offset of 1", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GM2_ON);
        m.programChange(5, 1, 0, 5);
        addNote(m, 10, 100, 1, 0);
    });
    const own = bankOfPatches([
        [0, 0, 5, false],
        [120, 0, 0, false]
    ]);
    const used = [...midi.getUsedProgramsAndKeys(own, 1).keys()];
    expect(used.map((p) => p.name)).toEqual(["0:0:5"]);
});
