// Checks for the MIDI tools: reading the tempo, User Drum Set bulk dumps in the MIDI editor,
// Songs exported with the User Drum lock and with a transposition, getUsedProgramsAndKeys and cut off System Exclusives.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    MIDIBuilder,
    MIDIMessageTypes,
    MIDIUtils,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer,
    snapshotToModification
} from "../../src";
import { frequency } from "../utils/measure_audio";
import { addNote, GS_RESET, midiFile } from "../utils/midi_file";
import {
    makeBank,
    QUANTUM,
    SAMPLE_RATE,
    sineSample,
    synthWith
} from "../utils/render_bank";
import { playFor } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

afterEach(() => {
    vi.restoreAllMocks();
});

const newFile = () => {
    const midi = new MIDIBuilder({ name: "test", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    return midi;
};

// The User Drum entries of every System Exclusive, track by track
const userDrumEntries = (midi: MIDIBuilder) =>
    midi.tracks.flatMap((t) =>
        t.events
            .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
            .flatMap((e) => MIDIUtils.analyzeSysEx(e.data))
            .filter((x) => x.type === "User Drum Setup")
    );

test("the tempo of a Set Tempo message", () => {
    const midi = newFile();
    midi.setTempo(480, 150);
    const [initial, faster] = midi.tracks[0].events.filter(
        (e) => e.statusByte === MIDIMessageTypes.setTempo
    );
    expect(MIDIUtils.getTempo(initial)).toBe(120);
    expect(MIDIUtils.getTempo(faster)).toBe(150);
    expect(() => MIDIUtils.getTempo(MIDIUtils.reset(0, "gs"))).toThrow(
        "Not a Set Tempo message"
    );
});

test("a User Drum Set bulk dump with one locked key becomes its other keys, in the dump's place", () => {
    const midi = newFile();
    // Set 1, level packet, keys 0 to 39 at levels 50 to 89
    const levels = Array.from({ length: 40 }, (_, i) => 50 + i);
    midi.tracks[0].pushEvents([MIDIUtils.gsMessage(0, 0x29, 0x01, 0, levels)]);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    midi.modify([
        {
            ticks: 0,
            change: {
                userDrumParams: new Map([[0, new Map([[38, { level: 100 }]])]])
            }
        }
    ]);
    const entries = userDrumEntries(midi);
    const levelsOf = (key: number) =>
        entries
            .filter((x) => x.midiNote === key && x.parameter === "level")
            .map((x) => x.value);
    expect(levelsOf(0)).toEqual([50]);
    expect(levelsOf(36)).toEqual([86]);
    expect(levelsOf(38)).toEqual([100]);
    expect(levelsOf(39)).toEqual([89]);
    const events = midi.tracks[0].events;
    const reset = events.findIndex(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (x) =>
                    x.type === "Global MIDI Param" && x.parameter === "system"
            )
    );
    const firstUserDrum = events.findIndex(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (x) => x.type === "User Drum Setup"
            )
    );
    expect(reset).not.toBe(-1);
    expect(reset).toBeLessThan(firstUserDrum);
    const keptKeys = entries.map((x) => x.midiNote).filter((key) => key !== 38);
    expect(keptKeys).toEqual(
        Array.from({ length: 40 }, (_, key) => key).filter((key) => key !== 38)
    );
});

test("a song exported with the User Drum lock gets the locked keys and loses its own", async () => {
    const midi = newFile();
    // The song binds key 36 to key 38 and changes the level of key 40
    midi.tracks[0].pushEvents([
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "User Drum Setup",
                drumSet: 0,
                midiNote: 36,
                parameter: "sourceNoteNumber",
                value: 38
            },
            { ticks: 0 }
        ),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "User Drum Setup",
                drumSet: 0,
                midiNote: 40,
                parameter: "level",
                value: 20
            },
            { ticks: 0 }
        )
    ]);
    midi.programChange(0, 1, 9, 64);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    await synth.ready;
    // The locked set has key 40 at level 70, the rest is default
    synth.systemExclusive(MIDIUtils.gs(0x21, 0x02, 40, [70]));
    synth.setSystemParameter("userDrumLock", true);
    midi.modify([snapshotToModification(synth.getSnapshot())]);
    const entries = userDrumEntries(midi);
    expect(entries.map((x) => x.midiNote)).not.toContain(36);
    const levels = entries.filter(
        (x) => x.midiNote === 40 && x.parameter === "level"
    );
    expect(levels.map((x) => x.value)).toEqual([70]);
});

// Drums ignore the global key shift and fine tune, and only the song knows when a part plays drums
describe("a song exported with a global key shift and fine tune has the pitches of the synthesizer, with the snapshot", () => {
    const bank = makeBank(sineSample());
    const kit = new BasicPreset(bank);
    kit.isGMGSDrum = true;
    kit.createZone(bank.instruments[0]);
    bank.addPresets([kit]);

    // One note every half a second. Channel 3 plays drums in the middle and channel 10 is melodic at the end
    const NOTES = [
        [2, 60],
        [2, 62],
        [2, 64],
        [9, 65],
        [9, 67]
    ] as const;
    const song = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GS_RESET);
        m.systemExclusive(470, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [1]));
        m.systemExclusive(950, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0]));
        m.systemExclusive(1910, 1, MIDIUtils.gs(0x40, 0x10, 0x15, [0]));
        for (const [i, [channel, key]] of NOTES.entries())
            addNote(m, i * 480, i * 480 + 460, 1, channel, key);
    });

    // In cents above key 0
    function pitchesIn(synth: SpessaSynthProcessor, midi: BasicMIDI) {
        const seq = new SpessaSynthSequencer(synth);
        seq.loadNewSongList([midi]);
        seq.play();
        const left = new Float32Array((NOTES.length * SAMPLE_RATE) / 2);
        const right = new Float32Array(left.length);
        for (let i = 0; i + QUANTUM <= left.length; i += QUANTUM) {
            seq.processTick();
            synth.process(left, right, i, QUANTUM);
        }
        return NOTES.map((_, i) => {
            const pitch = frequency(left, i / 2 + 0.1, i / 2 + 0.4);
            return Math.round(6900 + 1200 * Math.log2(pitch / 440));
        });
    }

    for (const [name, playsSong] of [
        ["from before the song", false],
        ["from after it", true]
    ] as const)
        test(name, () => {
            const synth = synthWith(bank);
            synth.setSystemParameter("keyShift", 2);
            synth.setSystemParameter("fineTune", 30);
            synth.midiChannels[2].setSystemParameter("keyShift", 3);
            if (playsSong) pitchesIn(synth, song);
            const exported = BasicMIDI.copyFrom(song);
            exported.modify([snapshotToModification(synth.getSnapshot())]);
            const wanted = [6530, 6500, 6930, 6500, 6930];
            expect(pitchesIn(synth, song)).toEqual(wanted);
            expect(pitchesIn(synthWith(bank), exported)).toEqual(wanted);
            // Our synthesizer ignores the fine tune of a drum part, other players may not
            const player = synthWith(bank);
            const seq = new SpessaSynthSequencer(player);
            seq.loadNewSongList([exported]);
            seq.play();
            const fineTunes = NOTES.map(([channel], i) => {
                playFor(seq, i / 2 + 0.1 - seq.currentTime);
                const { midiParameters } = player.midiChannels[channel];
                return Math.round(midiParameters.fineTune);
            });
            expect(fineTunes).toEqual([30, 0, 30, 0, 30]);
        });
});

test("the log group of getUsedProgramsAndKeys closes when the search throws", () => {
    let depth = 0;
    const { logFunctions } = SpessaLog;
    vi.spyOn(logFunctions, "group").mockImplementation(() => depth++);
    vi.spyOn(logFunctions, "groupCollapsed").mockImplementation(() => depth++);
    vi.spyOn(logFunctions, "groupEnd").mockImplementation(() => depth--);
    SpessaLog.setLogLevel(false, false, true);
    const midi = newFile();
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(480, 1, 0, 60);
    midi.flush();
    expect(() => {
        // A bank without presets can't select anything
        midi.getUsedProgramsAndKeys(new BasicSoundBank());
    }).toThrow("No presets");
    SpessaLog.setLogLevel(false, false, false);
    expect(logFunctions.groupCollapsed).toHaveBeenCalled();
    expect(depth).toBe(0);
});

// A User Drum change after the program change that selects the set is heard only from the next one,
// So the used keys are those of the set as it was committed
test("a User Drum change after the program change doesn't change the used keys", () => {
    const midi = newFile();
    const bindKey36To = (key: number, ticks: number) => {
        midi.tracks[1].pushEvents(
            MIDIUtils.fromAnalyzedMessage(
                {
                    type: "User Drum Setup",
                    drumSet: 0,
                    midiNote: 36,
                    parameter: "sourceNoteNumber",
                    value: key
                },
                { ticks }
            )
        );
    };
    bindKey36To(40, 10);
    midi.programChange(20, 1, 9, 64);
    bindKey36To(50, 30);
    midi.noteOn(40, 1, 9, 36, 100);
    midi.noteOff(100, 1, 9, 36);
    midi.flush();
    const used = midi.getUsedProgramsAndKeys(
        SoundBankLoader.fromArrayBuffer(BasicSoundBank.getSampleSoundBankFile())
    );
    const notes = [...used.values()].flatMap((keys) => [...keys.keys()]);
    expect(notes).toEqual([40]);
});

// The checksum and F7 may be missing, a message cut off before its data is not a parameter change
describe("the analyzer reads GS and XG messages like the synthesizer", () => {
    const type = (syx: number[]) => MIDIUtils.analyzeSysEx(syx)[0].type;
    const masterVolume = [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04];

    test("a GS message without the checksum and F7 is a parameter", () => {
        expect(type([...masterVolume, 100])).toBe("Global MIDI Param");
    });

    test("a GS message without the checksum is a parameter", () => {
        expect(type([...masterVolume, 100, 0xf7])).toBe("Global MIDI Param");
    });

    for (const [name, syx] of [
        ["a GS message cut off before the data", [...masterVolume, 0xf7]],
        [
            "an XG message cut off before the data",
            [0x43, 0x10, 0x4c, 0x00, 0x00, 0x04, 0xf7]
        ],
        [
            "an XG parameter request with a byte where the data would be",
            [0x43, 0x30, 0x4c, 0x00, 0x00, 0x04, 100]
        ]
    ] as const) {
        test(`${name} is none`, () => {
            expect(type([...syx])).toBe("Other With Data");
        });
    }
});
