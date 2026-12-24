// Checks for the MIDI tools: reading the tempo, User Drum Set bulk dumps in the MIDI editor,
// Songs exported with the User Drum lock, getUsedProgramsAndKeys and cut off System Exclusives.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
    BasicSoundBank,
    MIDIBuilder,
    MIDIMessageTypes,
    MIDIUtils,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";

SpessaLog.setLogLevel(false, false, false);

afterEach(() => {
    vi.restoreAllMocks();
});

const newFile = () => {
    const midi = new MIDIBuilder({ name: "test", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    midi.tracks[0].pushEvents(MIDIUtils.gsMessage(0, 0x29, 0x01, 0, levels));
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
    midi.tracks[0].pushEvents(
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
    );
    midi.programChange(0, 1, 9, 64);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    await synth.ready;
    // The locked set has key 40 at level 70, the rest is default
    synth.systemExclusive(MIDIUtils.gs(0x21, 0x02, 40, [70]));
    synth.setSystemParameter("userDrumLock", true);
    midi.applySnapshot(synth.getSnapshot());
    const entries = userDrumEntries(midi);
    expect(entries.map((x) => x.midiNote)).not.toContain(36);
    const levels = entries.filter(
        (x) => x.midiNote === 40 && x.parameter === "level"
    );
    expect(levels.map((x) => x.value)).toEqual([70]);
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
            ...MIDIUtils.fromAnalyzedMessage(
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
