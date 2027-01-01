// Assertion tests for single cases of the MIDI editor, one block per case.
import { describe, expect, test } from "vitest";
import {
    type BasicMIDI,
    BasicSoundBank,
    MIDIBuilder,
    MIDIControllers,
    type MIDIController,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    NonRegisteredParameterTypesMSB,
    SongLoader,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer,
    type ChannelModification,
    type ModifyMIDIOptions,
    type UserDrumModification,
    snapshotToModification
} from "../../../src";
import type { MIDISystem } from "../../../src/midi/types";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { scanEdit } from "../../../src/midi/midi_tools/midi_editor/edit_scan";
import { parseModifications } from "../../../src/midi/midi_tools/midi_editor/edit_steps";
import { openUnit } from "../../../src/midi/midi_tools/midi_editor/open_units";
import type { LockUnit } from "../../../src/midi/midi_tools/midi_editor/lock_units";
import type { EditContext } from "../../../src/midi/midi_tools/midi_editor/types";
import { computingTime } from "../../utils/computing_time";
import { warningsOf } from "../../utils/warnings_of";

SpessaLog.setLogLevel(false, false, false);

/**
 * Edits the whole song.
 */
const modify = (midi: BasicMIDI, change: ModifyMIDIOptions) => {
    midi.modify([{ ticks: 0, change }]);
};
const isCC = (e: MIDIMessage, cc: number) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
    e.data[0] === cc;
const isNoteOn = (e: MIDIMessage) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn && e.data[1] > 0;
const sysExResults = (midi: BasicMIDI) =>
    midi.tracks.flatMap((t) =>
        t.events
            .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
            .map((e) => ({ e, results: MIDIUtils.analyzeSysEx(e.data) }))
    );

/**
 * The events of a track (track 0 by default, where the tests put the part SysEx) with the port each one plays on,
 * following the MIDI Port events from the track's port.
 */
function withPorts(midi: BasicMIDI, track = 0) {
    let port = midi.tracks[track].port;
    return midi.tracks[track].events.map((e) => {
        if (e.statusByte === MIDIMessageTypes.midiPort) port = e.data[0];
        return { e, port };
    });
}
const isPort = (e: MIDIMessage) => e.statusByte === MIDIMessageTypes.midiPort;

/**
 * Plays the first 0.75 seconds of a file (720 ticks) in the synthesizer and returns it, without a sound bank by default.
 */
function playStart(midi: BasicMIDI, bank?: BasicSoundBank) {
    const synth = new SpessaSynthProcessor(44_100);
    if (bank) synth.soundBankManager.addSoundBank(bank, "main");
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < Math.ceil((0.75 * 44_100) / 128); i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    return synth;
}

/**
 * A GS part message from port A.
 */
const gsPartMessage = (
    entry: Parameters<typeof MIDIUtils.fromAnalyzedMessage>[0],
    ticks: number
) =>
    MIDIUtils.fromAnalyzedMessage(entry, {
        ticks,
        port: 0,
        preferredSystem: "gs"
    })[0];

const u32 = (n: number) => [
    n >>> 24,
    (n >> 16) & 0xff,
    (n >> 8) & 0xff,
    n & 0xff
];

/**
 * A format 2 file from raw track bodies, 96 ticks per quarter note.
 */
function formatTwo(tracks: number[][]) {
    const bytes = [
        0x4d,
        0x54,
        0x68,
        0x64,
        ...u32(6),
        0,
        2,
        0,
        tracks.length,
        0,
        96
    ];
    for (const t of tracks)
        bytes.push(0x4d, 0x54, 0x72, 0x6b, ...u32(t.length), ...t);
    return SongLoader.fromArrayBuffer(new Uint8Array(bytes).buffer);
}

function newFile() {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    return midi;
}

// The track starts on its first port (0), so port 0 gets offset 0 and port 1 gets 16.
test("each port's locked controller goes before its first note, on a port that no track starts on too", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.addEvent(480, 1, MIDIMessageTypes.midiPort, [1]);
    midi.noteOn(960, 1, 0, 62, 100);
    midi.noteOff(1200, 1, 0, 62);
    midi.flush();
    expect(() => {
        modify(midi, {
            channels: new Map([
                [
                    0,
                    { controllers: new Map([[MIDIControllers.mainVolume, 40]]) }
                ],
                [
                    16,
                    { controllers: new Map([[MIDIControllers.mainVolume, 50]]) }
                ]
            ])
        });
    }).not.toThrow();

    const events = midi.tracks[1].events;
    const volumeBefore = (ticks: number) => {
        const note = events.findIndex((e) => isNoteOn(e) && e.ticks === ticks);
        const previous = events[note - 1];
        return isCC(previous, MIDIControllers.mainVolume)
            ? previous.data[1]
            : undefined;
    };
    expect(volumeBefore(0)).toBe(40);
    expect(volumeBefore(960)).toBe(50);
});

// The rewritten relative fine tune goes where the file's RPN was.
test("replacement RPN stays after the note on the same tick", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    // A note on, then a fine tune RPN on the same tick
    midi.noteOn(480, 1, 0, 64, 100);
    midi.registeredParameter(480, 1, 0, 1, 8192 + 2048);
    midi.noteOff(720, 1, 0, 64);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const at480 = midi.tracks[1].events.filter((e) => e.ticks === 480);
    const note = at480.findIndex((e) => isNoteOn(e));
    const rpn = at480.findIndex((e) =>
        isCC(e, MIDIControllers.registeredParameterMSB)
    );
    expect(note).not.toBe(-1);
    expect(rpn).toBeGreaterThan(note);
});
// The RPN group is the first thing in its track, so deleting it moves the index to -1
test("a replacement RPN at the start of a track keeps its order", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.addTrack("track 2");
    midi.registeredParameter(480, 2, 0, 1, 8192 + 2048);
    midi.noteOn(480, 2, 0, 67, 100);
    midi.noteOff(720, 2, 0, 67);
    // Remove the track name and port events, so the RPN starts the track
    midi.tracks[2].deleteEvent(0);
    midi.tracks[2].deleteEvent(0);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const ccs = midi.tracks[2].events
        .filter(
            (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
        )
        .map((e) => e.data[0]);
    expect(ccs).toEqual([
        MIDIControllers.registeredParameterMSB,
        MIDIControllers.registeredParameterLSB,
        MIDIControllers.dataEntryMSB,
        MIDIControllers.dataEntryLSB
    ]);
    const note = midi.tracks[2].events.find((e) => isNoteOn(e));
    // The event after it is still processed
    expect(note?.data[0]).toBe(67);
});

// A file whose only reset comes after the notes.
test("requested reverb is written before the notes", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.tracks[0].pushEvents([MIDIUtils.reset(960, "gs")]);
    midi.flush();
    modify(midi, {
        gsReverbParams: {
            level: 100,
            character: 1,
            delayFeedback: 45,
            preDelayTime: 76,
            preLowpass: 2,
            time: 64
        }
    });
    const reverb = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "GS Reverb Param")
    );
    expect(reverb.map((r) => r.e.ticks)).toEqual([0, 0, 0, 0, 0, 0]);
});

// A melodic channel given a GS drum patch tracks the drum map: after its first note a map 1 edit reaches it.
// Part 10 is on map 1 too and keeps the edit, part 4 gets its locked value back after it
test("a map 1 drum edit of a locked parameter stays for part 10, part 4 gets its lock back", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 3, 38, 100);
    midi.noteOff(240, 1, 3, 38);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "pitchCoarse",
                value: 5
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    midi.noteOn(960, 1, 3, 38, 100);
    midi.noteOff(1200, 1, 3, 38);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                3,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    },
                    drumParams: new Map([[38, { pitchCoarse: 2 }]])
                }
            ]
        ])
    });
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    // Past the map edit, before the next note
    const synth = playStart(midi);
    const locked = synth.midiChannels[3].drumParams[38].pitchCoarse;
    const file = synth.midiChannels[9].drumParams[38].pitchCoarse;
    // The steps are half semitones on the SC-88 maps
    expect(mapEdits).toHaveLength(1);
    expect(locked).toBe(1);
    expect(file).toBe(2.5);
});

test("a User Drum Set bulk dump with one locked note is split, the others keep their level", () => {
    const midi = newFile();
    const levels = Array.from({ length: 40 }, (_, i) => 50 + i);
    // Set 0, level (address 0x01 in the bulk dump), notes 0 to 39
    midi.tracks[0].pushEvents([MIDIUtils.gsMessage(0, 0x29, 0x01, 0, levels)]);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    modify(midi, {
        userDrumParams: new Map([[0, new Map([[38, { level: 100 }]])]])
    });
    const all = sysExResults(midi);
    // The bulk dump packet is gone
    expect(all.filter((r) => r.results.length !== 1)).toHaveLength(0);
    const levelOf = (note: number) =>
        all
            .flatMap((r) => r.results)
            .flatMap((x) =>
                x.type === "User Drum Setup" &&
                x.drumSet === 0 &&
                x.midiNote === note &&
                x.parameter === "level"
                    ? x.value
                    : []
            );
    // Unlocked notes keep their level
    expect(levelOf(36)).toEqual([86]);
    expect(levelOf(0)).toEqual([50]);
    expect(levelOf(38)).toEqual([100]);
});

// An oversized bulk dump with one locked note.
test("notes above 127 in a bulk dump do not throw", () => {
    const midi = newFile();
    midi.tracks[0].pushEvents([
        MIDIUtils.gsMessage(
            0,
            0x29,
            0x01,
            0,
            Array.from({ length: 140 }, () => 60)
        )
    ]);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.flush();
    expect(() => {
        modify(midi, {
            userDrumParams: new Map([[0, new Map([[38, { level: 100 }]])]])
        });
    }).not.toThrow();
});

// A locked drum map is tracked, the deleted file's one is not: the map 1 edit reaches part 3.
// Part 10 is on map 1 too and keeps the edit, part 3 gets its locked value back after it
test("a map 1 drum edit reaches a part locked to map 1, it gets its lock back", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "drumMap",
                value: 0
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    midi.noteOn(0, 1, 2, 36, 100);
    midi.noteOff(240, 1, 2, 36);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 36,
                parameter: "level",
                value: 20
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    midi.noteOn(960, 1, 2, 36, 100);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                2,
                {
                    midiParams: { drumMap: 1 },
                    drumParams: new Map([[36, { level: 120 }]])
                }
            ]
        ])
    });
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    const synth = playStart(midi);
    const locked = synth.midiChannels[2].drumParams[36].level;
    const file = synth.midiChannels[9].drumParams[36].level;
    expect(mapEdits).toHaveLength(1);
    expect(locked).toBe(120);
    expect(file).toBe(20);
});

// A file without a reset, with only XG effects requested and a drum patch.
test("channel setup uses XG drums when an XG reset gets added", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 1, 36, 100);
    midi.noteOff(240, 1, 1, 36);
    midi.flush();
    const snapshot = new SpessaSynthProcessor(44_100).getSnapshot()
        .xgReverbBlock;
    modify(midi, {
        xgReverbParams: snapshot,
        channels: new Map([
            [
                1,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    const bank = midi.tracks[1].events.find((e) =>
        isCC(e, MIDIControllers.bankSelect)
    );
    expect(bank?.data[1]).toBe(127);
});

test("a drum kit lock on part 10 removes the file's message that turns its drums off", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 9,
                parameter: "drumMap",
                value: 0
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    midi.noteOn(0, 1, 9, 36, 100);
    midi.noteOff(240, 1, 9, 36);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                9,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    // The locked patch owns the drum mode, so the file's drums off goes away and the channel keeps its default drum map
    expect(
        sysExResults(midi).filter((r) =>
            r.results.some(
                (x) =>
                    x.type === "Channel MIDI Param" &&
                    x.parameter === "drumMap" &&
                    x.value === 0
            )
        )
    ).toHaveLength(0);
});

// A setup file: a reset and no notes.
test("no extra reset is added, the setup goes after the file's reset", () => {
    const midi = newFile();
    midi.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 100);
    midi.flush();
    modify(midi, {
        gsReverbParams: {
            level: 100,
            character: 1,
            delayFeedback: 45,
            preDelayTime: 76,
            preLowpass: 2,
            time: 64
        }
    });
    const all = sysExResults(midi);
    const resets = all.filter((r) =>
        r.results.some(
            (x) => x.type === "Global MIDI Param" && x.parameter === "system"
        )
    );
    const events = midi.tracks[0].events;
    const resetIndex = events.indexOf(resets[0]?.e);
    const firstReverb = events.findIndex((e) =>
        all.some(
            (r) =>
                r.e === e && r.results.some((x) => x.type === "GS Reverb Param")
        )
    );
    expect(resets).toHaveLength(1);
    expect(firstReverb).toBeGreaterThan(resetIndex);
});

// A drum map edit counts for the channels of every port, like in the synth.
// Part 10 keeps port 0's map 1 edit, part 17 on port 1 gets its locked value back after it
test("port 0's map 1 edit stays for part 10, a drum lock on port 1 gets its value back", () => {
    const midi = newFile();
    midi.addTrack("port 1", 1);
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.noteOn(0, 2, 0, 38, 100);
    midi.noteOff(240, 2, 0, 38);
    // Map 1 edit sent on port 0
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "level",
                value: 20
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    // After the last note the lock would stay out
    midi.noteOn(600, 1, 9, 38, 100);
    midi.noteOff(720, 1, 9, 38);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                16,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    },
                    drumParams: new Map([[38, { level: 120 }]])
                }
            ]
        ])
    });
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    const synth = playStart(midi);
    const locked = synth.midiChannels[16].drumParams[38].level;
    const file = synth.midiChannels[9].drumParams[38].level;
    expect(mapEdits).toHaveLength(1);
    expect(locked).toBe(120);
    expect(file).toBe(20);
});

// A GM reset that gets replaced with an XG fallback.
test("setups after a replaced GM reset use the fallback system", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gm")]);
    midi.noteOn(0, 1, 2, 36, 100);
    midi.noteOff(240, 1, 2, 36);
    midi.flush();
    modify(midi, {
        fallbackReset: "xg",
        channels: new Map([
            [
                2,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    const bank = midi.tracks[1].events.find((e) =>
        isCC(e, MIDIControllers.bankSelect)
    );
    expect(bank?.data[1]).toBe(127);
});

// A locked patch owns the drum mode.
test("the file's drum mode change is removed, only the setup's stays", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 2, 36, 100);
    midi.noteOff(240, 1, 2, 36);
    // The file turns the drums off later
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "drumMap",
                value: 0
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    midi.noteOn(960, 1, 2, 36, 100);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                2,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    const drumMaps = sysExResults(midi).flatMap((r) =>
        r.results.filter(
            (x) => x.type === "Channel MIDI Param" && x.parameter === "drumMap"
        )
    );
    expect(drumMaps).toMatchObject([{ value: 1 }]);
});

test("a file without tracks doesn't throw", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks.length = 0;
    expect(() => {
        modify(midi, { midiParams: { system: "gs" } });
    }).not.toThrow();
});

// A GM setup file (a GM reset and no notes) gets its GM reset replaced like a meaningful one.
// The synth ignores GS and XG setups in GM mode.
test("the GM reset of a setup file becomes GS, followed by the reverb", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gm")]);
    midi.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 100);
    midi.flush();
    modify(midi, {
        gsReverbParams: {
            level: 100,
            character: 1,
            delayFeedback: 45,
            preDelayTime: 76,
            preLowpass: 2,
            time: 64
        }
    });
    const results = sysExResults(midi).flatMap((r) => r.results);
    const systems = results
        .filter((x) => x.type === "Global MIDI Param")
        .filter((x) => x.parameter === "system")
        .map((x) => x.value);
    const reverb = results.findIndex((x) => x.type === "GS Reverb Param");
    expect(systems).toEqual(["gs"]);
    expect(reverb).toBeGreaterThan(0);
});
test("GM can't be requested as the system", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gm")]);
    midi.flush();
    // The types exclude GM, this is what a JavaScript caller gets
    expect(() => {
        modify(midi, {
            midiParams: { system: "gm" as "gs", volume: 0.5 }
        });
    }).toThrow("GM can't be requested");
});

test("clearing the patch only removes program changes, not the drum mode", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 10,
                parameter: "drumMap",
                value: 2
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    midi.noteOn(0, 1, 10, 36, 100);
    midi.flush();
    modify(midi, { channels: new Map([[10, { patch: "clear" }]]) });
    const drumMaps = sysExResults(midi).filter((r) =>
        r.results.some(
            (x) => x.type === "Channel MIDI Param" && x.parameter === "drumMap"
        )
    );
    expect(drumMaps).toHaveLength(1);
});

test("only XG effects requested in a file with a GS reset after the first note: the drum patch is written for GS", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 3, 36, 100);
    midi.noteOff(240, 1, 3, 36);
    midi.tracks[0].pushEvents([MIDIUtils.reset(480, "gs")]);
    midi.noteOn(960, 1, 3, 36, 100);
    midi.flush();
    modify(midi, {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock,
        channels: new Map([
            [
                3,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    const firstBank = midi.tracks[1].events.find((e) =>
        isCC(e, MIDIControllers.bankSelect)
    );
    expect(firstBank?.ticks).toBe(0);
    expect(firstBank?.data[1]).toBe(0);
});

test("XG effects are written in a file whose only reset comes after its notes", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.tracks[0].pushEvents([MIDIUtils.reset(960, "xg")]);
    midi.flush();
    modify(midi, {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock
    });
    const all = sysExResults(midi).flatMap((r) => r.results);
    const systems = all
        .filter((x) => x.type === "Global MIDI Param")
        .filter((x) => x.parameter === "system")
        .map((x) => x.value);
    expect(systems[0]).toBe("xg");
    expect(all.map((x) => x.type)).toContain("XG Reverb Param");
});

// Only clearing user drum sets does not add a reset.
test("no reset is added for a removal", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    modify(midi, { userDrumParams: new Map([[0, "clear"]]) });
    expect(sysExResults(midi)).toHaveLength(0);
});

test("XG effects are written when the notes after the reset are all on a cleared channel", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 1, 60, 100);
    midi.noteOff(240, 1, 1, 60);
    // Move the reset after the first note, then only channel 3 plays
    midi.tracks[0].deleteEvent(midi.tracks[0].events.length - 1);
    midi.tracks[0].pushEvents([MIDIUtils.reset(480, "gs")]);
    midi.noteOn(960, 1, 3, 60, 100);
    midi.noteOff(1200, 1, 3, 60);
    midi.flush();
    modify(midi, {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock,
        channels: new Map([[3, "clear"]])
    });
    const all = sysExResults(midi).flatMap((r) => r.results);
    expect(all.map((x) => x.type)).toContain("XG Reverb Param");
});

// Every entry but the locked one stays, written with the dump's device ID.
describe("a bulk dump with a locked entry is split", () => {
    // 0x11 sets both Rx flags in the flags packet
    const values = Array.from({ length: 40 }, () => 0x11);
    for (const [name, a2, device, parameters, expected] of [
        ["the flags packet", 0x06, 0x10, ["rxNoteOff", "rxNoteOn"], 79],
        ["a dump for another device ID", 0x01, 0x11, ["level"], 39]
    ] as const) {
        test(name, () => {
            const midi = newFile();
            const dump = MIDIUtils.gsMessage(0, 0x29, a2, 0, values);
            dump.data[1] = device;
            midi.tracks[0].pushEvents([dump]);
            midi.noteOn(480, 1, 9, 36, 100);
            midi.flush();
            modify(midi, {
                userDrumParams: new Map([
                    [0, new Map([[38, { level: 100, rxNoteOff: "clear" }]])]
                ])
            });
            const all = sysExResults(midi);
            // The dump's entries, not the locked level 100 the setup writes
            const fromDump = all
                .filter((r) => r.e.data[1] === device)
                .flatMap((r) => r.results)
                .filter(
                    (x) =>
                        x.type === "User Drum Setup" &&
                        (parameters as readonly string[]).includes(
                            x.parameter
                        ) &&
                        x.value !== 100
                );
            const lockedLeft = fromDump.filter(
                (x) =>
                    x.type === "User Drum Setup" &&
                    x.midiNote === 38 &&
                    x.parameter !== "rxNoteOn"
            );
            expect(all.filter((r) => r.results.length !== 1)).toHaveLength(0);
            expect(fromDump).toHaveLength(expected);
            expect(lockedLeft).toHaveLength(0);
        });
    }
});

// Only XG effects on a file with a GM reset followed by notes.
test("the GM reset becomes XG and the XG reverb is written", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gm")]);
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    modify(midi, {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock
    });
    const all = sysExResults(midi).flatMap((r) => r.results);
    const systems = all
        .filter((x) => x.type === "Global MIDI Param")
        .filter((x) => x.parameter === "system")
        .map((x) => x.value);
    expect(systems).toEqual(["xg"]);
    expect(all.map((x) => x.type)).toContain("XG Reverb Param");
});

// Clearing single user drum notes does not add a reset.
test("no reset is added for note level removals", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    const notes: UserDrumModification = new Map<
        number,
        Parameters<UserDrumModification["set"]>[1]
    >([
        [36, "clear"],
        [38, { level: "clear" }]
    ]);
    modify(midi, { userDrumParams: new Map([[0, notes]]) });
    expect(sysExResults(midi)).toHaveLength(0);
});

// A setup file with only XG effects keeps its own reset.
test("no XG reset is added to a GS setup file", () => {
    const midi = newFile();
    midi.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 100);
    midi.flush();
    modify(midi, {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock
    });
    const systems = sysExResults(midi)
        .flatMap((r) => r.results)
        .filter((x) => x.type === "Global MIDI Param")
        .filter((x) => x.parameter === "system")
        .map((x) => x.value);
    expect(systems).toEqual(["gs"]);
});

// A user drum change that only sets pitchFine (not a GS parameter) adds no reset.
test("no reset is added when nothing can be written", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    modify(midi, {
        userDrumParams: new Map([[0, new Map([[36, { pitchFine: 10 }]])]])
    });
    expect(sysExResults(midi)).toHaveLength(0);
});

// A locked global parameter on a file without a reset adds one, so it is written.
test("a reset is added and the key shift follows it", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    modify(midi, { midiParams: { keyShift: 2 } });
    const results = sysExResults(midi).flatMap((r) => r.results);
    const reset = results.findIndex(
        (x) => x.type === "Global MIDI Param" && x.parameter === "system"
    );
    const keyShift = results.findIndex(
        (x) => x.type === "Global MIDI Param" && x.parameter === "keyShift"
    );
    expect(reset).not.toBe(-1);
    expect(keyShift).toBeGreaterThan(reset);
});

// Without a reset the synth stays in GS, so a cleared system writes everything for GS.
// A locked drum patch uses the GS drum part message, not the XG drum bank, even with only XG effects.
test("a cleared system writes a locked drum patch for GS, no XG setup", () => {
    const midi = newFile();
    midi.noteOn(0, 1, 3, 38, 100);
    midi.noteOff(240, 1, 3, 38);
    midi.flush();
    modify(midi, {
        midiParams: { system: "clear" },
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock,
        channels: new Map([
            [
                3,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    const results = sysExResults(midi).flatMap((r) => r.results);
    const gsDrumPart = results.some(
        (x) => x.type === "Channel MIDI Param" && x.parameter === "drumMap"
    );
    const xgDrumBank = midi.tracks[1].events.some(
        (e) => isCC(e, MIDIControllers.bankSelect) && e.data[1] === 127
    );
    const xgReverb = results.some((x) => x.type === "XG Reverb Param");
    expect(gsDrumPart).toBe(true);
    expect(xgDrumBank).toBe(false);
    expect(xgReverb).toBe(false);
});

// Verified on hardware
describe("User Drum Set bulk dump decoding", () => {
    // A level dump starting at key 16
    const dump = MIDIUtils.gsMessage(0, 0x29, 0x01, 16, [90, 91, 92, 93]);

    test("a dump that starts at key 16 is for the keys from 16 on", () => {
        expect(MIDIUtils.analyzeSysEx(dump.data)).toMatchObject(
            [16, 17, 18, 19].map((midiNote, i) => ({
                type: "User Drum Setup",
                parameter: "level",
                midiNote,
                value: 90 + i
            }))
        );
    });

    // Bit 0 is Rx NOTE OFF, bit 4 Rx NOTE ON, bit 3 internal
    test("flags with the internal bit set decode both Rx flags", () => {
        const flags = MIDIUtils.analyzeSysEx(
            MIDIUtils.gsMessage(0, 0x29, 0x06, 0, [0x19, 0x08]).data
        );
        expect(flags).toMatchObject([
            { parameter: "rxNoteOff", value: true },
            { parameter: "rxNoteOn", value: true },
            { parameter: "rxNoteOff", value: false },
            { parameter: "rxNoteOn", value: false }
        ]);
    });

    test("the name packet is a single message, not one per key", () => {
        const name = MIDIUtils.analyzeSysEx(
            MIDIUtils.gsMessage(0, 0x29, 0x0b, 0, [
                ...Array.from("USER DRUMS  ", (c) => c.charCodeAt(0)),
                0,
                0,
                0,
                0
            ]).data
        );
        expect(name).toMatchObject([{ type: "Display Data" }]);
    });

    test("the synth decodes the start key and the flag bits the same way", () => {
        const synth = new SpessaSynthProcessor(44_100);
        const changes = new Array<string>();
        synth.onEventCall = (e) => {
            if (e.type !== "userDrumSetChange") return;
            changes.push(
                `${e.data.midiNote}:${e.data.parameter}=${String(e.data.value)}`
            );
        };
        synth.systemExclusive(dump.data);
        expect(changes).toEqual([
            "16:level=90",
            "17:level=91",
            "18:level=92",
            "19:level=93"
        ]);
        // Bit 0 set (Rx NOTE OFF on) with the internal bit 3, bit 4 clear
        changes.length = 0;
        synth.systemExclusive(
            MIDIUtils.gsMessage(0, 0x29, 0x06, 40, [0x09]).data
        );
        expect(changes).toEqual(["40:rxNoteOff=true", "40:rxNoteOn=false"]);
    });
});

// XG: a part switched to drums with bank 127 uses Drum Setup 2 (verified on hardware).
// The file's later Drum Setup 2 edits for a key locked on that channel get removed.
for (const lockPatch of [false, true]) {
    test(`the file's Drum Setup 2 edit is removed (${lockPatch ? "locked patch" : "the file's bank 127"})`, () => {
        const midi = new MIDIBuilder({ name: "fixes", format: 1 });
        midi.addTrack("track 1");
        midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
        midi.controllerChange(0, 1, 1, MIDIControllers.bankSelect, 127);
        midi.programChange(0, 1, 1, 0);
        midi.noteOn(480, 1, 1, 38, 100);
        midi.noteOff(720, 1, 1, 38);
        // Drum Setup 2, key 38 pitch coarse, after the first note (where a locked patch is written)
        midi.tracks[0].pushEvents([
            MIDIMessage.systemExclusive(
                600,
                [0x43, 0x10, 0x4c, 0x31, 38, 0x00, 0x45, 0xf7]
            )
        ]);
        midi.flush();
        modify(midi, {
            channels: new Map([
                [
                    1,
                    {
                        ...(lockPatch && {
                            patch: {
                                program: 0,
                                bankMSB: 0,
                                bankLSB: 0,
                                isGMGSDrum: true
                            }
                        }),
                        drumParams: new Map([[38, { pitchCoarse: 2 }]])
                    }
                ]
            ])
        });
        const setup2 = sysExResults(midi).filter((r) =>
            r.results.some(
                (x) => x.type === "Map Drum Setup" && x.drumMap === 3
            )
        );
        expect(setup2).toHaveLength(0);
    });
}

// A locked drum map stays locked on XG, even when the file switches the part to a drum bank later.
test("the synth keeps the locked melodic map after the file's bank 127 program change", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.noteOn(0, 1, 3, 60, 100);
    midi.noteOff(240, 1, 3, 60);
    midi.controllerChange(480, 1, 3, MIDIControllers.bankSelect, 127);
    midi.programChange(480, 1, 3, 0);
    midi.noteOn(600, 1, 3, 38, 100);
    midi.noteOff(720, 1, 3, 38);
    midi.flush();
    modify(midi, {
        channels: new Map([[3, { midiParams: { drumMap: 0 } }]])
    });
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    // Play past the drum bank program change (about 0.6 s)
    for (let i = 0; i < 230; i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    expect(synth.midiChannels[3].midiParameters.drumMap).toBe(0);
});

// A locked receive channel on the second port is written relative to the port, like the channel.
// The synth adds the port offset to the received channel, so channel 20 receiving on 20 is written as 4.
test("the locked receive channel is written once, relative to the port", () => {
    const midi = newFile();
    midi.noteOn(480, 1, 4, 60, 100);
    midi.noteOff(720, 1, 4, 60);
    midi.addTrack("port 1", 1);
    midi.noteOn(480, 2, 4, 60, 100);
    midi.noteOff(720, 2, 4, 60);
    midi.flush();
    modify(midi, {
        channels: new Map([[20, { midiParams: { rxChannel: 20 } }]])
    });
    const rx = sysExResults(midi)
        .flatMap(({ results }) => results)
        .filter(
            (r) =>
                r.type === "Channel MIDI Param" && r.parameter === "rxChannel"
        );
    expect(rx).toMatchObject([{ type: "Channel MIDI Param", value: 4 }]);
});

// A GS tone number (bank select + program change) with only the bank select locked.
// The program change stays, written as a standard one.
test("the tone number keeps its program change without the locked bank select", () => {
    const midi = newFile();
    // Part 1 is channel 0
    midi.tracks[0].pushEvents([
        MIDIUtils.gsMessage(10, 0x40, 0x11, 0x00, [5, 33])
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [0, { controllers: new Map([[MIDIControllers.bankSelect, 8]]) }]
        ])
    });
    const events = midi.tracks.flatMap((t) => t.events);
    const program = events.filter(
        (e) =>
            e.statusByte === MIDIMessageTypes.programChange && e.data[0] === 33
    );
    const fileBank = events.filter(
        (e) => isCC(e, MIDIControllers.bankSelect) && e.data[1] === 5
    );
    expect(program).toMatchObject([{ ticks: 10 }]);
    expect(fileBank).toHaveLength(0);
    expect(
        sysExResults(midi).filter((r) =>
            r.results.some((x) => x.type === "Program Change")
        )
    ).toHaveLength(0);
});

/**
 * RX PORT A for a part at tick 0, from port A.
 */
const rxPortA = (part: number) =>
    gsPartMessage(
        { type: "Channel MIDI Param", part, parameter: "rxPort", value: 0 },
        0
    );

/**
 * The MIDI Port events, the part SysEx after tick 0 (a lock) and the pans of track 1, with their ticks.
 */
const wrapSummary = (midi: BasicMIDI) =>
    midi.tracks[1].events
        .filter(
            (e) =>
                isPort(e) ||
                isCC(e, MIDIControllers.pan) ||
                (e.statusByte === MIDIMessageTypes.systemExclusive &&
                    e.ticks > 0)
        )
        .map(
            (e) =>
                `${isPort(e) ? `port ${e.data[0]}` : isCC(e, MIDIControllers.pan) ? "pan" : "lock"}@${e.ticks}`
        )
        .join(", ");

// The same on block B (channel 16), which a channel message on this track can't reach.
// The locked bank goes in before the program change.
// The program change goes back as a GS tone number from port A with part 16's bank in the output.
// That writes the bank too, so the lock comes again after it. No MIDI Port event, track 0 has none and stays on port A
test("a block B tone number with a locked bank select keeps its program as a tone number from port A", () => {
    const midi = newFile();
    midi.tracks[0].pushEvents([
        MIDIUtils.gsMessage(10, 0x50, 0x11, 0x00, [5, 33])
    ]);
    midi.tracks[0].events = midi.tracks[0].events.filter((e) => !isPort(e));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(480, 2, 0, 62, 100);
    midi.noteOff(720, 2, 0, 62);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [16, { controllers: new Map([[MIDIControllers.bankSelect, 8]]) }]
        ])
    });

    const at10 = sysExResults(midi)
        .filter(({ e }) => e.ticks === 10)
        .map(({ results }) =>
            results
                .map((r) =>
                    r.type === "Program Change"
                        ? `program ${r.part} ${r.value}`
                        : r.type === "Controller Change"
                          ? `bank ${r.part} ${r.value}`
                          : r.type
                )
                .join(" + ")
        )
        .join(", ");
    const programs = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => e.statusByte === MIDIMessageTypes.programChange);
    expect(at10).toBe("bank 16 8, bank 16 8 + program 16 33, bank 16 8");
    expect(programs).toHaveLength(0);
    expect(midi.tracks[0].events.filter((e) => isPort(e))).toHaveLength(0);
    expect(midi.tracks[0].port).toBe(0);
    expect(midi.getPortOffset(1)).toBe(16);
});

// A relative fine tune replaces the file's fine tune RPN with a corrected one.
// The next data entry uses the same RPN MSB.
// It must not get a redundant MSB restore, the corrected RPN already put the selection back.
test("no redundant RPN MSB before the data entry after a corrected fine tune", () => {
    const midi = newFile();
    const cc = (ticks: number, controller: number, value: number) =>
        midi.addEvent(ticks, 1, MIDIMessageTypes.controllerChange, [
            controller,
            value
        ]);
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(120, 1, 0, 60);
    cc(240, MIDIControllers.registeredParameterMSB, 0);
    cc(240, MIDIControllers.registeredParameterLSB, 1);
    cc(240, MIDIControllers.dataEntryMSB, 70);
    cc(360, MIDIControllers.registeredParameterLSB, 0);
    cc(360, MIDIControllers.dataEntryMSB, 12);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: -56 }]]) });
    const events = midi.tracks[1].events;
    const range = events.findIndex(
        (e) => isCC(e, MIDIControllers.dataEntryMSB) && e.data[1] === 12
    );
    const before = events[range - 1];
    expect(range).toBeGreaterThan(0);
    expect(isCC(before, MIDIControllers.registeredParameterLSB)).toBe(true);
});

// A GS tone number with a single data byte only sets the bank, its next byte is the checksum.
// With the bank select locked, nothing is left of it, no program change is made up from the checksum.
// The part gets program 0 with the locked bank at its first note, since the file has no program change
test("a one-byte tone number does not turn its checksum into a program change", () => {
    const midi = newFile();
    midi.tracks[0].pushEvents([MIDIUtils.gsMessage(10, 0x40, 0x11, 0x00, [5])]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [0, { controllers: new Map([[MIDIControllers.bankSelect, 8]]) }]
        ])
    });
    const programs = midi.tracks.flatMap((t) =>
        t.events.filter((e) => e.statusByte === MIDIMessageTypes.programChange)
    );
    expect(programs.map((e) => `${e.data[0]}@${e.ticks}`)).toEqual(["0@480"]);
});

// A synth locked to GM counts as not locked when applying its snapshot.
// The editor can't write GM, so the file's GM reset gets the usual GS fallback instead of throwing.
test("a snapshot locked to GM applies, the GM reset gets the GS fallback", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gm")]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.flush();
    const synth = new SpessaSynthProcessor(44_100);
    synth.processMessage(MIDIUtils.reset(0, "gm"));
    synth.lockMIDIParameter("system", true);
    midi.modify([snapshotToModification(synth.getSnapshot())]);

    const systems = sysExResults(midi)
        .flatMap((r) => r.results)
        .filter((x) => x.type === "Global MIDI Param")
        .filter((x) => x.parameter === "system")
        .map((x) => x.value);
    expect(synth.midiParameters.system).toBe("gm");
    expect(systems).toEqual(["gs"]);
});

// It is a part SysEx from port A like the file's (no RPN on port B).
// So the channel's NRPN selection stays and the file's next data entry needs no selection back.
test("a relative fine tune on block B: the file's GS part fine tune is written again with the relative tune added", () => {
    const midi = newFile();
    midi.addTrack("port B", 1);
    const cc = (ticks: number, controller: number, value: number) =>
        midi.addEvent(ticks, 2, MIDIMessageTypes.controllerChange, [
            controller,
            value
        ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.noteOn(480, 2, 0, 62, 100);
    midi.noteOff(720, 2, 0, 62);
    cc(800, MIDIControllers.nonRegisteredParameterMSB, 1);
    cc(800, MIDIControllers.nonRegisteredParameterLSB, 8);
    cc(800, MIDIControllers.dataEntryMSB, 64);
    // Part 1 of block B is channel 16, fine tune 0 cents
    midi.addEvent(
        900,
        0,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x50, 0x11, 0x2a, [0x40, 0x00])
    );
    cc(1000, MIDIControllers.dataEntryMSB, 70);
    midi.noteOn(1100, 2, 0, 62, 100);
    midi.noteOff(1200, 2, 0, 62);
    midi.flush();
    modify(midi, { channels: new Map([[16, { fineTune: -56 }]]) });
    const at900 = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => e.ticks === 900);
    const fineTunes = sysExResults(midi)
        .filter(({ e }) => e.ticks === 900)
        .flatMap(({ results }) => results)
        .filter(
            (x) => x.type === "Channel MIDI Param" && x.parameter === "fineTune"
        );
    const events = midi.tracks[2].events;
    const data = events.findIndex(
        (e) => isCC(e, MIDIControllers.dataEntryMSB) && e.data[1] === 70
    );
    // A block B fine tune is written again as a part SysEx with the relative tune
    expect(at900).toHaveLength(1);
    expect(fineTunes).toMatchObject([{ type: "Channel MIDI Param", part: 16 }]);
    expect(Math.round(fineTunes[0].value)).toBe(-56);
    // The NRPN data entry after it needs no selection back
    expect(data).toBeGreaterThan(0);
    expect(isCC(events[data - 1], MIDIControllers.dataEntryMSB)).toBe(true);
});

// Consecutive wraps for the same port join, also across ticks: one MIDI Port pair around both locks.
// Parts 32 and 33 listen to channels 0 and 1 of port A (RX PORT A) and lock random pan on, port A can't address them.
// Part 32's lock comes back right after the file's pan on channel 0 at 10.
// Part 33's goes in right before its first note at 20, both between MIDI Port events for port C.
// Nothing sits between them, so they share one wrap
test("two locks for port C at two ticks share one wrap", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([rxPortA(32), rxPortA(33)]);
    midi.noteOn(5, 1, 0, 60, 100);
    midi.controllerChange(10, 1, 0, MIDIControllers.pan, 30);
    midi.noteOn(20, 1, 1, 60, 100);
    midi.noteOff(480, 1, 0, 60);
    midi.noteOff(480, 1, 1, 60);
    midi.addTrack("port C", 2);
    midi.noteOn(50, 2, 2, 62, 100);
    midi.noteOff(60, 2, 2, 62);
    midi.flush();
    const randomPan = { midiParams: { randomPan: true } };
    modify(midi, {
        channels: new Map([
            [32, randomPan],
            [33, randomPan]
        ])
    });
    const summary = wrapSummary(midi);
    expect(summary).toBe(
        "port 0@0, port 2@5, lock@5, port 0@5, pan@10, port 2@10, lock@10, lock@20, port 0@20"
    );
});

// A block B part switched to a drum kit by an XG part program change gets its locked drum map back.
// It is a part SysEx that addresses part 17 from this track like the file's message.
test("the locked drum map of a block B part is written again for that part", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([
        MIDIUtils.reset(0, "xg"),
        // Part 17 (channel 16): drum kit bank, then the program change
        MIDIUtils.xgMessage(10, 0x08, 16, 0x01, [127]),
        MIDIUtils.xgMessage(20, 0x08, 16, 0x03, [0])
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(480, 2, 0, 62, 100);
    midi.noteOff(720, 2, 0, 62);
    midi.flush();
    modify(midi, { channels: new Map([[16, { midiParams: { drumMap: 2 } }]]) });
    const relock = sysExResults(midi)
        .filter(({ e }) => e.ticks === 20)
        .flatMap(({ results }) => results)
        .filter(
            (x) => x.type === "Channel MIDI Param" && x.parameter === "drumMap"
        );
    expect(relock).toMatchObject([
        { type: "Channel MIDI Param", part: 16, value: 2 }
    ]);
});

// A note track without any port event can't get a port wrap.
// Its first port event would change how the file's ports get their channels.
// The kept block B program change needs none, it goes back as a tone number from the track's port A.
// The routing stays the same.
test("no port wrap on a note track without a port event, the program goes back as a tone number", () => {
    const midi = newFile();
    midi.tracks[1].events = midi.tracks[1].events.filter((e) => !isPort(e));
    midi.noteOn(0, 1, 0, 60, 100);
    midi.addEvent(
        10,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x50, 0x11, 0x00, [5, 33])
    );
    midi.noteOff(720, 1, 0, 60);
    // Port A comes first, so the portless track 1 joins it (the lowest port with notes)
    midi.addTrack("port A", 0);
    midi.noteOn(480, 2, 1, 62, 100);
    midi.noteOff(720, 2, 1, 62);
    midi.addTrack("port B", 1);
    midi.noteOn(480, 3, 0, 62, 100);
    midi.noteOff(720, 3, 0, 62);
    midi.flush();
    const offsetsBefore = midi.tracks.map((t) => midi.getPortOffset(t.port));
    modify(midi, {
        channels: new Map([
            [16, { controllers: new Map([[MIDIControllers.bankSelect, 8]]) }]
        ])
    });
    const track1 = midi.tracks[1].events;
    const offsetsAfter = midi.tracks.map((t) => midi.getPortOffset(t.port));
    const programs = track1.flatMap((e) =>
        e.statusByte === MIDIMessageTypes.systemExclusive
            ? MIDIUtils.analyzeSysEx(e.data).filter(
                  (r) => r.type === "Program Change"
              )
            : []
    );
    expect(track1.filter((e) => isPort(e))).toHaveLength(0);
    expect(programs).toMatchObject([
        { type: "Program Change", part: 16, value: 33 }
    ]);
    expect(offsetsBefore).toEqual(offsetsAfter);
});

// Wraps with a kept event between them don't join, the event stays on the track's own port.
// Parts 32 and 33 as in the test above, the locks come back right after the file's pans on channels 0 and 1 at 10 and 20
test("an event between two wraps keeps them apart", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([rxPortA(32), rxPortA(33)]);
    midi.noteOn(5, 1, 0, 60, 100);
    midi.noteOn(5, 1, 1, 60, 100);
    midi.controllerChange(10, 1, 0, MIDIControllers.pan, 30);
    midi.controllerChange(20, 1, 1, MIDIControllers.pan, 40);
    midi.noteOff(480, 1, 0, 60);
    midi.noteOff(480, 1, 1, 60);
    midi.addTrack("port C", 2);
    midi.noteOn(50, 2, 2, 62, 100);
    midi.noteOff(60, 2, 2, 62);
    midi.flush();
    const randomPan = { midiParams: { randomPan: true } };
    modify(midi, {
        channels: new Map([
            [32, randomPan],
            [33, randomPan]
        ])
    });
    const summary = wrapSummary(midi)
        .split(", ")
        .filter((x) => !x.endsWith("@5"))
        .join(", ");
    expect(summary).toBe(
        "port 0@0, pan@10, port 2@10, lock@10, port 0@10, pan@20, port 2@20, lock@20, port 0@20"
    );
});

// Format 2: with the system cleared, the setup goes on the track of the first note, not after the first track's end.
// The tracks play one after another.
// So a setup on track 0 at the first note's tick would make track 0 longer and move every later track on write
test("a format 2 setup goes on the first note's track and the timing survives a write", () => {
    const conductor = [
        0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x60, 0xff, 0x2f, 0x00
    ];
    const notes = [
        0x10, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, 0x00, 0xff, 0x2f, 0x00
    ];
    const midi = formatTwo([conductor, notes]);
    const noteTicks = (m: BasicMIDI) =>
        m.tracks
            .flatMap((t) =>
                t.events.filter((e) => isNoteOn(e)).map((e) => e.ticks)
            )
            .join(",");
    const before = noteTicks(midi);
    modify(midi, { midiParams: { system: "clear", volume: 100 } });
    const conductorEnd = midi.tracks[0].events.at(-1)?.ticks;
    const back = SongLoader.fromArrayBuffer(midi.writeMIDI());
    expect(conductorEnd).toBe(96);
    expect(noteTicks(back)).toBe(before);
    expect(before).toBe("112");
});

// Format 2 with the system cleared: a velocity 0 note on doesn't count as the first note.
// The setup still goes on the track of the first sounding note
test("a velocity 0 note on doesn't decide where a format 2 setup goes", () => {
    // Track 0 has a velocity 0 note on at tick 0 and ends at 96
    const conductor = [0x00, 0x90, 0x3c, 0x00, 0x60, 0xff, 0x2f, 0x00];
    const notes = [
        0x10, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, 0x00, 0xff, 0x2f, 0x00
    ];
    const midi = formatTwo([conductor, notes]);
    modify(midi, { midiParams: { system: "clear", volume: 100 } });
    const setupTrack = midi.tracks.findIndex((t) =>
        t.events.some((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
    );
    expect(setupTrack).toBe(1);
    expect(midi.tracks[0].events.at(-1)?.ticks).toBe(96);
});

// A GS 50 reset from port C reaches nothing (the device ignores 5x from positions 2 and 3).
// So a missing reset is still added
test("a GS 50 reset from port C doesn't count, a reset is added to track 0", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    for (const p of [0, 1, 2]) {
        midi.addTrack(`port ${p}`, p);
        midi.noteOn(480, p + 1, 0, 60, 100);
        midi.noteOff(720, p + 1, 0, 60);
    }
    midi.addEvent(
        0,
        3,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00])
    );
    midi.flush();
    modify(midi, {
        gsReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .gsReverbProcessor
    });
    const reset = midi.tracks[0].events.find(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (r) =>
                    r.type === "Global MIDI Param" && r.parameter === "system"
            )
    );
    expect(reset?.ticks).toBe(0);
});

test("a GS 50 reset from port B is a reset (the device takes 5x from positions A and B), no reset is added", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    for (const p of [0, 1]) {
        midi.addTrack(`port ${p}`, p);
        midi.noteOn(480, p + 1, 0, 60, 100);
        midi.noteOff(720, p + 1, 0, 60);
    }
    midi.addEvent(
        0,
        2,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00])
    );
    midi.flush();
    modify(midi, {
        gsReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .gsReverbProcessor
    });
    expect(
        midi.tracks[0].events.filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                MIDIUtils.analyzeSysEx(e.data).some(
                    (r) =>
                        r.type === "Global MIDI Param" &&
                        r.parameter === "system"
                )
        )
    ).toHaveLength(0);
});

// A locked Rx channel of a part in another group than the value can't be written there:
// The file's message stays and the lock reads back as the file's value
test("a cross-group Rx lock is not written as another channel", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    for (const p of [0, 4]) {
        midi.addTrack(`port ${p}`, p);
        midi.noteOn(480, midi.tracks.length - 1, 6, 60, 100);
        midi.noteOff(720, midi.tracks.length - 1, 6, 60);
    }
    midi.flush();
    // Part 70 is channel 6 of port E (group 1), its Rx locked to channel 5 (group 0)
    modify(midi, {
        channels: new Map([[70, { midiParams: { rxChannel: 5 } }]])
    });
    const rx = sysExResults(midi)
        .flatMap((r) => r.results)
        .filter(
            (r) =>
                r.type === "Channel MIDI Param" && r.parameter === "rxChannel"
        );
    expect(rx).toHaveLength(0);
});

test("a cross-group Rx lock warns once, also after more resets", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    for (const p of [0, 4]) midi.addTrack(`port ${p}`, p);
    for (const ticks of [0, 480, 960]) {
        midi.tracks[0].pushEvents([MIDIUtils.reset(ticks, "xg")]);
        for (const track of [1, 2]) {
            midi.noteOn(ticks + 100, track, 6, 60, 100);
            midi.noteOff(ticks + 200, track, 6, 60);
        }
    }
    midi.flush();
    const warnings = warningsOf(() => {
        modify(midi, {
            channels: new Map([[70, { midiParams: { rxChannel: 5 } }]])
        });
    });
    expect(
        warnings.filter((w) => w.includes("lock the receive channel"))
    ).toHaveLength(1);
});

// A locked Rx channel also freezes the port the part listens to (like the synth).
// The file's RX PORT for the part is removed, so the written Rx keeps its meaning
test("the RX PORT of a part with a locked Rx channel is removed", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    for (const p of [0, 1]) {
        midi.addTrack(`port ${p}`, p);
        midi.noteOn(480, p + 1, 0, 60, 100);
        midi.noteOff(720, p + 1, 0, 60);
    }
    // B01 listens to port A
    midi.addEvent(
        0,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x00, 0x01, 0x11, [0x00])
    );
    midi.flush();
    modify(midi, {
        channels: new Map([[16, { midiParams: { rxChannel: 16 } }]])
    });
    const rxPorts = sysExResults(midi)
        .flatMap((r) => r.results)
        .filter(
            (r) => r.type === "Channel MIDI Param" && r.parameter === "rxPort"
        );
    expect(rxPorts).toHaveLength(0);
});

/**
 * The analyzed entries of every SysEx in the file, in track order, each read from the device port it is sent on.
 */
function entriesFromPorts(midi: BasicMIDI) {
    return midi.tracks.flatMap((track) => {
        let port = track.port;
        return track.events.flatMap((e) => {
            if (e.statusByte === MIDIMessageTypes.midiPort) {
                port = e.data[0];
                return [];
            }
            return e.statusByte === MIDIMessageTypes.systemExclusive
                ? MIDIUtils.analyzeSysEx(
                      e.data,
                      (midi.getPortOffset(port) ?? 0) / 16
                  ).map((entry) => ({ e, entry }))
                : [];
        });
    });
}

// A locked Rx channel on another port of the part's group is written as RX PORT, then Rx.
// GS, part 16 (B01) is locked to channel 2 of port A.
// The file's RX PORT for it goes, the lock goes in before the first message that reaches part 16.
// The synth plays part 16 on channel 2
test("an Rx lock on another port of the group is written as RX PORT, then Rx", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    for (const p of [0, 1]) {
        midi.addTrack(`port ${p}`, p);
        midi.noteOn(480, p + 1, 0, 60, 100);
        midi.noteOff(720, p + 1, 0, 60);
    }
    midi.noteOn(800, 1, 2, 64, 100);
    midi.noteOff(96 * 40, 1, 2, 64);
    // B01 listens to port A
    midi.addEvent(
        0,
        1,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x00, 0x01, 0x11, [0x00])
    );
    midi.flush();
    modify(midi, {
        channels: new Map([[16, { midiParams: { rxChannel: 2 } }]])
    });
    const rx = entriesFromPorts(midi)
        .map(({ entry }) => entry)
        .filter(
            (r) =>
                r.type === "Channel MIDI Param" &&
                r.part === 16 &&
                (r.parameter === "rxPort" || r.parameter === "rxChannel")
        )
        .map((r) =>
            r.type === "Channel MIDI Param" ? `${r.parameter} ${r.value}` : ""
        );
    const synth = playTo(midi, midi.duration * 0.9);
    expect(rx.join(", ")).toBe("rxPort 0, rxChannel 2");
    expect(synth.midiChannels[16].midiParameters.rxChannel).toBe(2);
});

/**
 * Plays an edited file in a synth without a sound bank, up to the middle of its notes, and returns the synth.
 */
function playHalf(midi: BasicMIDI) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.currentTime = midi.duration / 2;
    return synth;
}
// GM2 receives NRPN, and a GM System On is replaced with GS, which receives it too:
// The drum parameters the editor writes with NRPN take effect
for (const system of ["gm2", "gm"] as const) {
    test(`${system}: the drum level edit takes effect`, () => {
        const midi = new MIDIBuilder({ name: "fixes", format: 1 });
        midi.addTrack("track 1");
        midi.tracks[0].pushEvents([MIDIUtils.reset(0, system)]);
        midi.noteOn(10, 1, 9, 38, 100);
        midi.noteOff(1000, 1, 9, 38);
        midi.flush();
        modify(midi, {
            channels: new Map([
                [9, { drumParams: new Map([[38, { level: 50 }]]) }]
            ])
        });
        const level = playHalf(midi).midiChannels[9].drumParams[38].level;
        expect(level).toBe(50);
    });
}

describe("a locked patch or bank select controller selects its bank", () => {
    for (const [name, setup] of [
        // The GM System On becomes GS
        ["in a GM span", [MIDIUtils.reset(0, "gm").data]],
        // The switch is not modeled, the message is ignored
        [
            "in a GS file that sends Rx.BANK SELECT OFF for the part",
            [
                MIDIUtils.reset(0, "gs").data,
                new Uint8Array(MIDIUtils.gs(0x40, 0x11, 0x23, [0]))
            ]
        ]
    ] as const) {
        /**
         * The patch that part 0 plays after the edit.
         */
        const patchAfter = (change: ChannelModification) => {
            const midi = new MIDIBuilder({ name: "fixes", format: 1 });
            midi.addTrack("track 1");
            for (const data of setup) midi.systemExclusive(0, 1, [...data]);
            midi.noteOn(10, 1, 0, 60, 100);
            midi.noteOff(1000, 1, 0, 60);
            midi.flush();
            modify(midi, { channels: new Map([[0, change]]) });
            return playHalf(midi).midiChannels[0].patch;
        };

        test(`the patch ${name}`, () => {
            const patch = {
                bankMSB: 8,
                bankLSB: 0,
                program: 25,
                isGMGSDrum: false
            };
            expect(patchAfter({ patch })).toMatchObject({
                bankMSB: 8,
                program: 25
            });
        });

        test(`the controller ${name}`, () => {
            const controllers = new Map([[MIDIControllers.bankSelect, 8]]);
            expect(patchAfter({ controllers }).bankMSB).toBe(8);
        });
    }
});

// With GS requested, a GS exit (40 00 7F 7F, a GS reset here) becomes a real GS reset (40 00 7F 00):
// The SC-55, SC-55mkII, SC-8850 and SC-VA ignore GS exit
test("GS exit is replaced with a GS reset when GS is requested", () => {
    const midi = newFile();
    midi.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [0x7f]));
    midi.noteOn(10, 1, 0, 60, 100);
    midi.noteOff(100, 1, 0, 60);
    midi.flush();
    modify(midi, { midiParams: { system: "gs" } });
    const modeSets = midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                e.data[0] === 0x41 &&
                e.data[4] === 0x40 &&
                e.data[5] === 0x00 &&
                e.data[6] === 0x7f
        )
        .map((e) => e.data[7]);
    expect(modeSets).toEqual([0x00, 0x00]);
});

// A cleared system puts the setup before the first note on of the file, Rx OFF parts included.
// The editor doesn't follow Rx, so notes on a part with Rx OFF still play before the setup otherwise
test("the setup goes before the first note on, also a note on a part with Rx OFF", () => {
    const midi = newFile();
    // Part 1 (channel 0) receives nothing
    midi.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
    midi.noteOn(30, 1, 0, 60, 100);
    midi.noteOff(60, 1, 0, 60);
    midi.noteOn(100, 1, 1, 62, 100);
    midi.noteOff(150, 1, 1, 62);
    midi.flush();
    modify(midi, {
        midiParams: { system: "clear", volume: 100 },
        channels: new Map([[0, { midiParams: { rxChannel: 0 } }]])
    });
    const setupTicks = sysExResults(midi)
        .filter(({ results }) =>
            results.some(
                (r) =>
                    r.type === "Global MIDI Param" && r.parameter === "volume"
            )
        )
        .map(({ e }) => e.ticks);
    expect(setupTicks.length).toBeGreaterThan(0);
    expect(Math.max(...setupTicks)).toBeLessThanOrEqual(30);
});

// That is a reset followed by a note of a part that is not cleared, before the next reset.
// It is also the last reset of a file without such notes.
// The walk writes the setup (here the master volume) right after each one, a meaningful GM reset is replaced first.
// The scan also says where a cleared system's setup goes. A missing reset is added before the scan's last pass.
// So the scan sees the file without it here and the walk checks the added one
describe("the scan finds ahead of the walk the resets that get the setup", () => {
    const isReset = (e: MIDIMessage) =>
        e.statusByte === MIDIMessageTypes.systemExclusive &&
        MIDIUtils.analyzeSysEx(e.data).some(
            (r) => r.type === "Global MIDI Param" && r.parameter === "system"
        );
    const systemOf = (e: MIDIMessage) =>
        MIDIUtils.analyzeSysEx(e.data).find(
            (r) => r.type === "Global MIDI Param" && r.parameter === "system"
        )?.value;
    const isVolume = (e: MIDIMessage | undefined) =>
        e?.statusByte === MIDIMessageTypes.systemExclusive &&
        MIDIUtils.analyzeSysEx(e.data).some(
            (r) => r.type === "Global MIDI Param" && r.parameter === "volume"
        );
    // The resets in the order the editor visits them, each with the event after it on its track
    const resetsOf = (midi: BasicMIDI) => {
        const out = new Array<{ e: MIDIMessage; next?: MIDIMessage }>();
        midi.iterate((e, track, indexes) => {
            if (isReset(e))
                out.push({
                    e,
                    next: midi.tracks[track].events[indexes[track] + 1]
                });
        });
        return out;
    };
    const reset = (midi: MIDIBuilder, ticks: number, system: MIDISystem) => {
        midi.systemExclusive(ticks, 0, MIDIUtils.reset(ticks, system).data);
    };
    const note = (midi: MIDIBuilder, ticks: number, channel: number) => {
        midi.noteOn(ticks, 1, channel, 60, 100);
        midi.noteOff(ticks + 5, 1, channel, 60);
    };
    const volume = { volume: 0.5 };
    const clearOne = new Map([[1, "clear" as const]]);
    const cases: {
        name: string;
        build: (midi: MIDIBuilder) => void;
        options: Partial<ModifyMIDIOptions>;
        // The file's resets (by visit order) that get the setup
        meaningful: number[];
        // The systems of the file's resets after the edit
        systems: MIDISystem[];
        added?: MIDISystem;
        clearedSetup?: { track: number; ticks: number };
    }[] = [
        {
            name: "a reset followed only by notes of cleared parts",
            build: (midi) => {
                reset(midi, 0, "gs");
                reset(midi, 100, "gs");
                note(midi, 10, 0);
                note(midi, 110, 1);
            },
            options: { channels: clearOne, midiParams: volume },
            meaningful: [0],
            systems: ["gs", "gs"]
        },
        {
            name: "a GM reset then a GS reset before a note",
            build: (midi) => {
                reset(midi, 0, "gm");
                reset(midi, 5, "gs");
                note(midi, 10, 0);
            },
            options: { midiParams: volume },
            meaningful: [1],
            systems: ["gm", "gs"]
        },
        {
            name: "a meaningful GM reset",
            build: (midi) => {
                reset(midi, 0, "gm");
                note(midi, 10, 0);
            },
            options: { midiParams: volume },
            meaningful: [0],
            systems: ["gs"]
        },
        {
            name: "a GM reset, notes of cleared parts, then a GS reset",
            build: (midi) => {
                reset(midi, 0, "gm");
                reset(midi, 10, "gs");
                note(midi, 5, 1);
                note(midi, 20, 0);
            },
            options: { channels: clearOne, midiParams: volume },
            meaningful: [1],
            systems: ["gm", "gs"]
        },
        {
            name: "a setup file",
            build: (midi) => {
                reset(midi, 0, "gs");
                reset(midi, 50, "xg");
            },
            options: { midiParams: volume },
            meaningful: [1],
            systems: ["gs", "xg"]
        },
        {
            name: "a GM reset with only notes of cleared parts after it",
            build: (midi) => {
                reset(midi, 0, "gm");
                note(midi, 5, 1);
            },
            options: { channels: clearOne, midiParams: volume },
            meaningful: [0],
            systems: ["gs"]
        },
        {
            name: "a file without a reset",
            build: (midi) => {
                note(midi, 10, 0);
            },
            options: { midiParams: volume },
            meaningful: [],
            systems: [],
            added: "gs"
        },
        {
            name: "a file whose only reset comes after the notes",
            build: (midi) => {
                reset(midi, 100, "gs");
                note(midi, 0, 0);
            },
            options: { midiParams: volume },
            meaningful: [],
            systems: ["gs"],
            added: "gs"
        },
        {
            name: "a cleared system",
            build: (midi) => {
                reset(midi, 0, "gs");
                note(midi, 10, 0);
            },
            options: { midiParams: { system: "clear", ...volume } },
            meaningful: [],
            systems: [],
            clearedSetup: { track: 0, ticks: 10 }
        }
    ];
    for (const {
        name,
        build,
        options,
        meaningful,
        systems,
        added,
        clearedSetup
    } of cases) {
        test(name, () => {
            const midi = new MIDIBuilder({ name: "scan", format: 1 });
            midi.addTrack("track 1");
            build(midi);
            midi.flush();
            const resets = resetsOf(midi).map(({ e }) => e);
            const scan = scanEdit(
                midi,
                parseModifications([{ ticks: 0, change: options }])
            );
            const scanned = resets.flatMap((e, i) =>
                scan.meaningfulResets.has(e) ? i : []
            );
            expect(scanned).toEqual(meaningful);
            expect(scan.clearedSystemSetup).toEqual(clearedSetup);

            modify(midi, options);
            const out = resetsOf(midi);
            if (added !== undefined) {
                const reset = out.shift();
                expect(reset && systemOf(reset.e)).toBe(added);
                expect(isVolume(reset?.next)).toBe(true);
            }
            const walked = out.flatMap((r, i) => (isVolume(r.next) ? i : []));
            expect(walked).toEqual(meaningful);
            expect(out.map((r) => systemOf(r.e))).toEqual(systems);
            if (!clearedSetup) return;
            const volumes = midi.tracks.flatMap((t, track) =>
                t.events
                    .filter((e) => isVolume(e))
                    .map((e) => ({ track, ticks: e.ticks }))
            );
            expect(volumes).toEqual([clearedSetup]);
        });
    }
});

// Part 0 moves to channel 15 and part 1 receives channel 0.
// So the locks of part 1 delete channel 0's NRPN data entries and the same locks on part 0 leave them
describe("N/RPN locks are looked up for the parts that receive the data entry's channel", () => {
    for (const [name, part, left] of [
        ["the part that receives the channel", 1, []],
        ["the channel's own part that listens elsewhere", 0, [100, 70]]
    ] as const) {
        test(name, () => {
            const midi = newFile();
            // Part 0 (channel 0) moves to channel 15, part 1 (channel 1) receives channel 0
            midi.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x0f]));
            midi.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
            // Brightness (NRPN 01 20) and the pitch of key 38 (NRPN 18 26) on channel 0
            for (const [msb, lsb, data] of [
                [0x01, 0x20, 100],
                [0x18, 0x26, 70]
            ]) {
                midi.controllerChange(
                    10,
                    1,
                    0,
                    MIDIControllers.nonRegisteredParameterMSB,
                    msb
                );
                midi.controllerChange(
                    10,
                    1,
                    0,
                    MIDIControllers.nonRegisteredParameterLSB,
                    lsb
                );
                midi.controllerChange(
                    10,
                    1,
                    0,
                    MIDIControllers.dataEntryMSB,
                    data
                );
            }
            midi.noteOn(20, 1, 0, 38, 100);
            midi.noteOff(40, 1, 0, 38);
            midi.flush();
            modify(midi, {
                channels: new Map([
                    [
                        part,
                        {
                            controllers: new Map([
                                [MIDIControllers.brightness, 64]
                            ]),
                            drumParams: new Map([[38, { pitchCoarse: 2 }]])
                        }
                    ]
                ])
            });
            const dataEntries = midi.tracks[1].events
                .filter(
                    (e) =>
                        isCC(e, MIDIControllers.dataEntryMSB) &&
                        (e.statusByte & 0x0f) === 0
                )
                .map((e) => e.data[1]);
            expect(dataEntries.filter((v) => v === 100 || v === 70)).toEqual(
                left
            );
        });
    }
});

// A cleared system's setup on a track the walk emptied (its only event was the deleted reset) goes in through the walk.
// So the walk doesn't handle the setup as the file's own events
test("the locked reverb is written on a track the walk emptied", () => {
    const midi = newFile();
    // Track 0 only has the reset, no meta events and no End of Track
    for (let i = midi.tracks[0].events.length - 2; i >= 0; i--)
        midi.tracks[0].deleteEvent(i);
    midi.noteOn(10, 1, 0, 60, 100);
    midi.noteOff(20, 1, 0, 60);
    midi.flush();
    modify(midi, {
        midiParams: { system: "clear" },
        gsReverbParams: {
            level: 100,
            character: 1,
            delayFeedback: 45,
            preDelayTime: 76,
            preLowpass: 2,
            time: 64
        }
    });
    const reverbs = sysExResults(midi).flatMap(({ results }) =>
        results.filter(
            (r) => r.type === "GS Reverb Param" && r.parameter === "level"
        )
    );
    expect(reverbs).toMatchObject([{ value: 100 }]);
});

// After the edit its part state equals a new tracker walked over the written file.
// The file has a selection the editor writes back before a kept NRPN data entry.
// It comes after the fine tune RPN at the first note.
// It has a CC 11 lock written again after CC 121 and a GM System On that becomes a GS reset.
// Two block B program changes are written back as tone numbers from port A.
// It also has a locked bank select and a drum edit on a part whose Rx.NRPN the file turns off
describe("the editor's state tracker follows the output", () => {
    const build = () => {
        const midi = new MIDIBuilder({ name: "fixes", format: 1 });
        midi.addTrack("port A");
        midi.tracks[0].pushEvents([
            MIDIUtils.reset(0, "gm"),
            // Part 10 ignores NRPN, parts 1 and 2 of block B get a tone number each
            MIDIUtils.gsMessage(5, 0x40, 0x10, 0x0a, [0]),
            MIDIUtils.gsMessage(10, 0x50, 0x11, 0x00, [5, 33]),
            MIDIUtils.gsMessage(20, 0x50, 0x12, 0x00, [5, 34])
        ]);
        // Channel 0: a vibrato rate NRPN, the fine tune RPN goes in at the first note, then a kept data entry
        midi.nonRegisteredParameter(5, 1, 0, (1 << 7) | 0x08, 64 << 7);
        midi.noteOn(480, 1, 0, 60, 100);
        midi.controllerChange(800, 1, 0, MIDIControllers.dataEntryMSB, 70);
        // Channel 1: CC 121 resets the locked expression
        midi.noteOn(480, 1, 1, 60, 100);
        midi.controllerChange(
            600,
            1,
            1,
            MIDIControllers.resetAllControllers,
            0
        );
        // Channel 2: the file selects bank 8, the lock replaces it
        midi.controllerChange(0, 1, 2, MIDIControllers.bankSelect, 8);
        midi.programChange(0, 1, 2, 5);
        midi.noteOn(480, 1, 2, 60, 100);
        midi.noteOn(480, 1, 9, 38, 100);
        for (const channel of [0, 1, 2, 9])
            midi.noteOff(1000, 1, channel, channel === 9 ? 38 : 60);
        midi.addTrack("port B", 1);
        midi.noteOn(480, 2, 0, 62, 100);
        midi.noteOn(480, 2, 1, 62, 100);
        midi.noteOff(1000, 2, 0, 62);
        midi.noteOff(1000, 2, 1, 62);
        midi.flush();
        return midi;
    };
    const bank = { controllers: new Map([[MIDIControllers.bankSelect, 8]]) };

    /**
     * Edits the file. Returns it with the editor's tracker and a new one walked over the written file.
     */
    const edit = (options: ModifyMIDIOptions) => {
        const midi = build();
        const trackers = new Array<MIDIStateTracker>();
        modify(midi, {
            ...options,
            channels: new Map<number, ChannelModification>([
                [0, { midiParams: { fineTune: 20 } }],
                [
                    1,
                    {
                        controllers: new Map([[MIDIControllers.expression, 90]])
                    }
                ],
                [
                    2,
                    { controllers: new Map([[MIDIControllers.bankSelect, 3]]) }
                ],
                [9, { drumParams: new Map([[38, { level: 50 }]]) }],
                [16, bank],
                [17, bank]
            ]),
            reportTracker: (t) => {
                trackers.push(t);
            }
        });
        return { midi, tracker: trackers[0], fresh: outputTracker(midi) };
    };

    // The same with a requested or cleared system and with an XG GM replacement
    for (const [name, options] of [
        ["no system", {}],
        ["gs requested", { midiParams: { system: "gs" } }],
        ["xg requested", { midiParams: { system: "xg" } }],
        ["system cleared", { midiParams: { system: "clear" } }],
        ["xg fallback", { fallbackReset: "xg" }]
    ] as const) {
        test(name, () => {
            const { tracker, fresh } = edit(options);
            expect(tracker.system).toBe(fresh.system);
            expect(tracker.parts).toEqual(fresh.parts);
        });
    }

    // The file covers what the tests above are about
    test("the output has the bank lock, the relock, the GS reset and no port wrap", () => {
        const { midi, fresh } = edit({});
        const wraps = withPorts(midi)
            .filter(({ e }) => isPort(e))
            .map(({ e }) => `${e.data[0]}@${e.ticks}`);
        expect(
            fresh.parts[2].controllers[MIDIControllers.bankSelect] >> 7
        ).toBe(3);
        expect(
            fresh.parts[1].controllers[MIDIControllers.expression] >> 7
        ).toBe(90);
        expect(fresh.parts[16].patch.program).toBe(33);
        expect(fresh.parts[17].patch.program).toBe(34);
        expect(fresh.system).toBe("gs");
        expect(wraps).toEqual(["0@0"]);
    });
});

// Parts that receive one channel keep their own selections. Part 9 selects the drum level NRPN (MSB 26) on its channel.
// Then Rx moves it to channel 3 where part 3 has NRPN MSB 20.
// The file selects the LSB only on channel 3 and has two kept data entries.
// The part that reads them is part 3, which the edit leaves alone, so nothing is written.
// Writing MSB 20 would change what part 9 reads, a message can't give layered parts different values.
// Both with an unrelated edit and with a cleared drum edit that deletes part 9's selection
for (const [name, change] of [
    ["an unrelated edit", [0, { keyShift: 1 }]],
    ["a cleared drum edit on the moved part", [9, { drumParams: "clear" }]]
] as const) {
    test(`${name}: no selection is written for layered parts`, () => {
        const midi = new MIDIBuilder({ name: "layer", format: 1 });
        midi.addTrack("port A");
        midi.tracks[0].pushEvents([
            MIDIUtils.reset(0, "gs"),
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    part: 9,
                    parameter: "rxChannel",
                    value: 3,
                    relative: true
                },
                { ticks: 50, preferredSystem: "gs", port: 0 }
            )
        ]);
        const nrpn = MIDIControllers.nonRegisteredParameterMSB;
        const nrpnLSB = MIDIControllers.nonRegisteredParameterLSB;
        midi.controllerChange(10, 1, 3, nrpn, 20);
        midi.controllerChange(10, 1, 3, nrpnLSB, 5);
        midi.controllerChange(20, 1, 9, nrpn, 26);
        midi.controllerChange(20, 1, 9, nrpnLSB, 36);
        midi.controllerChange(20, 1, 9, MIDIControllers.dataEntryMSB, 100);
        midi.controllerChange(60, 1, 3, nrpnLSB, 8);
        midi.controllerChange(60, 1, 3, MIDIControllers.dataEntryMSB, 64);
        midi.controllerChange(70, 1, 3, nrpnLSB, 9);
        midi.controllerChange(70, 1, 3, MIDIControllers.dataEntryMSB, 65);
        midi.noteOn(0, 1, 0, 60, 100);
        midi.noteOn(80, 1, 3, 60, 100);
        midi.noteOff(90, 1, 3, 60);
        midi.flush();
        modify(midi, {
            channels: new Map<number, ChannelModification>([change])
        });
        const msbs = midi.tracks
            .flatMap((t) => t.events)
            .filter(
                (e) =>
                    e.ticks >= 55 && (e.statusByte & 0xf) === 3 && isCC(e, nrpn)
            );
        expect(msbs).toHaveLength(0);
    });
}

// The restore follows the Rx of the edited file. A locked Rx moves part 0 to channel 5.
// So no part reads the data entries on channel 0 in the output.
// They need no selection (part 0 holds channel 5's selection there)
test("no selection is written for data entries nothing receives", () => {
    const midi = new MIDIBuilder({ name: "rx lock", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    const nrpn = MIDIControllers.nonRegisteredParameterMSB;
    const nrpnLSB = MIDIControllers.nonRegisteredParameterLSB;
    midi.controllerChange(10, 1, 0, nrpn, 1);
    midi.controllerChange(10, 1, 0, nrpnLSB, 8);
    midi.controllerChange(45, 1, 5, nrpn, 7);
    midi.controllerChange(45, 1, 5, nrpnLSB, 3);
    midi.noteOn(30, 1, 0, 60, 100);
    midi.noteOff(40, 1, 0, 60);
    midi.controllerChange(60, 1, 0, nrpnLSB, 9);
    midi.controllerChange(60, 1, 0, MIDIControllers.dataEntryMSB, 64);
    midi.controllerChange(70, 1, 0, nrpnLSB, 10);
    midi.controllerChange(70, 1, 0, MIDIControllers.dataEntryMSB, 65);
    midi.flush();
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [0, { midiParams: { rxChannel: 5 } }]
        ])
    });
    const msbs = midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) => e.ticks >= 55 && (e.statusByte & 0xf) === 0 && isCC(e, nrpn)
        );
    expect(msbs).toHaveLength(0);
});

test("clearing a selection controller throws, the editor never writes it back or deletes it", () => {
    const midi = new MIDIBuilder({ name: "cleared cc", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    const nrpn = MIDIControllers.nonRegisteredParameterMSB;
    midi.controllerChange(10, 1, 0, nrpn, 1);
    midi.controllerChange(
        10,
        1,
        0,
        MIDIControllers.nonRegisteredParameterLSB,
        8
    );
    midi.controllerChange(10, 1, 0, MIDIControllers.dataEntryMSB, 64);
    midi.noteOn(30, 1, 0, 60, 100);
    midi.noteOff(40, 1, 0, 60);
    midi.flush();
    expect(() => {
        modify(midi, {
            channels: new Map<number, ChannelModification>([
                [0, { controllers: new Map([[nrpn, "clear"]]) }]
            ])
        });
    }).toThrow("Controller 99 (NRPN MSB)");
});

// Locked Rx moves part 0 to channel 5 and part 3 to channel 0. Both locks go in before the first message on channel 0.
// So part 3 reads channel 0's selection (NRPN MSB 1) in the output like in the file, followed with the same locks.
// The data entries need no selection written again
test("the Rx locks go in before channel 0's selection, part 3 reads it without a restore", () => {
    const nrpn = MIDIControllers.nonRegisteredParameterMSB;
    const nrpnLSB = MIDIControllers.nonRegisteredParameterLSB;
    const midi = new MIDIBuilder({ name: "swap", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    midi.controllerChange(10, 1, 0, nrpn, 1);
    midi.controllerChange(10, 1, 0, nrpnLSB, 8);
    midi.controllerChange(10, 1, 3, nrpn, 20);
    midi.controllerChange(10, 1, 3, nrpnLSB, 5);
    midi.noteOn(20, 1, 0, 60, 100);
    midi.noteOn(20, 1, 3, 60, 100);
    midi.noteOff(25, 1, 0, 60);
    midi.noteOff(25, 1, 3, 60);
    midi.controllerChange(30, 1, 0, nrpnLSB, 9);
    midi.controllerChange(30, 1, 0, MIDIControllers.dataEntryMSB, 64);
    midi.controllerChange(40, 1, 0, nrpnLSB, 10);
    midi.controllerChange(40, 1, 0, MIDIControllers.dataEntryMSB, 65);
    midi.flush();
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [0, { midiParams: { rxChannel: 5 } }],
            [3, { midiParams: { rxChannel: 0 } }]
        ])
    });
    const msbs = midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) => e.ticks >= 26 && (e.statusByte & 0xf) === 0 && isCC(e, nrpn)
        );
    let part3MSB = -1;
    let part3Rx = -1;
    modify(midi, {
        reportTracker: (t) => {
            part3MSB = t.parts[3].controllers[nrpn] >> 7;
            part3Rx = t.parts[3].rxChannel;
        }
    });
    expect(msbs).toHaveLength(0);
    expect(part3MSB).toBe(1);
    expect(part3Rx).toBe(0);
});

// The options clear part 3's Rx channel and the file moves part 3 to channel 7: part 3 stays on channel 3.
// So the selections of channel 7 are never written on channel 3
test("no selection of another channel is written on the channel", () => {
    const nrpn = MIDIControllers.nonRegisteredParameterMSB;
    const nrpnLSB = MIDIControllers.nonRegisteredParameterLSB;
    const midi = new MIDIBuilder({ name: "rx clear", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents([
        MIDIUtils.reset(0, "gs"),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 3,
                parameter: "rxChannel",
                value: 7,
                relative: true
            },
            { ticks: 50, preferredSystem: "gs", port: 0 }
        )
    ]);
    midi.controllerChange(10, 1, 3, nrpn, 20);
    midi.controllerChange(10, 1, 3, nrpnLSB, 8);
    midi.controllerChange(10, 1, 3, MIDIControllers.dataEntryMSB, 64);
    midi.noteOn(20, 1, 3, 60, 100);
    midi.noteOff(30, 1, 3, 60);
    midi.controllerChange(60, 1, 7, nrpn, 30);
    midi.controllerChange(60, 1, 7, nrpnLSB, 5);
    midi.controllerChange(70, 1, 3, nrpnLSB, 9);
    midi.controllerChange(70, 1, 3, MIDIControllers.dataEntryMSB, 65);
    midi.controllerChange(80, 1, 7, nrpn, 31);
    midi.controllerChange(90, 1, 3, nrpnLSB, 10);
    midi.controllerChange(90, 1, 3, MIDIControllers.dataEntryMSB, 66);
    midi.noteOn(95, 1, 7, 60, 100);
    midi.noteOff(99, 1, 7, 60);
    midi.flush();
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [3, { midiParams: { rxChannel: "clear" } }]
        ])
    });
    const msbs = midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) => e.ticks >= 55 && (e.statusByte & 0xf) === 3 && isCC(e, nrpn)
        );
    // Only channel 3's own MSB may be written there
    expect(msbs.filter((e) => e.data[1] !== 20)).toHaveLength(0);
});

/**
 * Plays an edited file in a synth without a sound bank up to a time, written and read back first.
 */
function playTo(midi: BasicMIDI, seconds: number) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([SongLoader.fromArrayBuffer(midi.writeMIDI())]);
    seq.currentTime = seconds;
    return synth;
}

/**
 * The events of a channel on track 1, with their index in the track.
 */
const channelEvents = (midi: BasicMIDI, channel: number) =>
    midi.tracks[1].events
        .map((e, index) => ({ e, index }))
        .filter(
            ({ e }) =>
                e.statusByte >= MIDIMessageTypes.noteOff &&
                e.statusByte < MIDIMessageTypes.systemExclusive &&
                (e.statusByte & 0x0f) === channel
        );

// A lock that can't be written at the part's first note is tried again.
// Part 16 listens to channel 0 (RX PORT A) for a while, then goes back to port B where its first note plays.
// So its pitch bend range lock lands there.
test("part 16 ends with its locked pitch bend range", () => {
    const midi = newFile();
    const rxPort = (value: number, ticks: number) =>
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 16,
                parameter: "rxPort",
                value
            },
            ticks
        );
    midi.tracks[1].pushEvents([rxPort(0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.tracks[1].pushEvents([rxPort(1, 300)]);
    midi.addTrack("port B", 1);
    midi.noteOn(100, 2, 5, 62, 100);
    midi.noteOff(200, 2, 5, 62);
    midi.noteOn(600, 2, 0, 62, 100);
    midi.noteOff(96 * 40, 2, 0, 62);
    midi.flush();
    modify(midi, {
        channels: new Map([[16, { midiParams: { pitchWheelRange: 7 } }]])
    });
    const range = playTo(midi, midi.duration * 0.9).midiChannels[16]
        .midiParameters.pitchWheelRange;
    expect(range).toBe(7);
});

// Reset All Controllers on a channel two parts receive.
// Part 0 locks expression to 77 and part 16 listens to channel 0 through RX PORT. Expression has no part SysEx.
// A lock written again after the file's event never goes on a channel other parts share.
// So part 16 keeps the reset the file gave it. Part 0 loses its lock there, the editor warns about it at the end
test("the part that shares the channel keeps the file's reset", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 16,
                parameter: "rxPort",
                value: 0
            },
            0
        )
    ]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.controllerChange(150, 1, 0, MIDIControllers.expression, 40);
    midi.controllerChange(300, 1, 0, MIDIControllers.resetAllControllers, 0);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(100, 2, 5, 62, 100);
    midi.noteOff(96 * 40, 2, 5, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([
            [0, { controllers: new Map([[MIDIControllers.expression, 77]]) }]
        ])
    });
    const expression =
        playTo(midi, seconds).midiChannels[16].midiControllers[
            MIDIControllers.expression
        ] >> 7;
    expect(expression).toBe(127);
});

// A lock written again after the file's event that can't be placed there is tried again later.
// Part 32 (port C, which the file doesn't name) listens to channel 0 through RX PORT and has a relative fine tune.
// The file's fine tune on channel 0 reaches parts 0 and 32 while both receive it, so the lock waits.
// Part 0 then stops receiving (Rx OFF) and part 32's lock goes in before the next note on channel 0.
// The tune is worked out from the fine tune the file gave channel 32.
// The file's fine tune that reaches the part through Rx is not followed yet
test("the fine tune lock of part 32 goes in before its next note", () => {
    const midi = newFile();
    const rx0 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            0
        ),
        rx0(0x10, 0)
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents([
        rx0(0x00, 650),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value: 40
            },
            { ticks: 700, preferredSystem: "gs" }
        ),
        rx0(0x10, 900)
    ]);
    midi.noteOn(1200, 1, 0, 62, 100);
    midi.noteOff(96 * 40, 1, 0, 62);
    midi.flush();
    modify(midi, { channels: new Map([[32, { fineTune: 30 }]]) });
    const events = channelEvents(midi, 0);
    const note = events.findIndex(({ e }) => isNoteOn(e) && e.ticks === 1200);
    const tune = events.filter(
        ({ e }, i) =>
            e.ticks > 900 &&
            i < note &&
            isCC(e, MIDIControllers.registeredParameterLSB) &&
            e.data[1] === 1
    );
    expect(note).not.toBe(-1);
    expect(tune).toHaveLength(1);
});

// A locked patch is written whole: part 0 doesn't receive anything at its first note (Rx OFF).
// GS has no program change SysEx, so the bank selects and the program change wait together.
// They go in before the next note that reaches the part
test("the locked patch goes in whole once the part receives the channel", () => {
    const midi = newFile();
    const rx0 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents([rx0(0x10, 0)]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents([rx0(0x00, 1000)]);
    midi.noteOn(1200, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                0,
                {
                    patch: {
                        bankMSB: 8,
                        bankLSB: 0,
                        program: 5,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const events = channelEvents(midi, 0);
    const banks = events.filter(({ e }) => isCC(e, MIDIControllers.bankSelect));
    const programs = events.filter(
        ({ e }) => e.statusByte === MIDIMessageTypes.programChange
    );
    const patch = playTo(midi, midi.duration * 0.9).midiChannels[0].patch;
    expect(banks).toMatchObject([{ e: { ticks: 1200 } }]);
    expect(programs).toHaveLength(1);
    expect(programs[0].index).toBeGreaterThan(banks[0].index);
    expect(patch).toMatchObject({ bankMSB: 8, program: 5 });
});

// Drum locks wait the same way: part 9 doesn't receive anything at its first note (Rx OFF).
// Drum setups have only NRPN, so the level goes in before the next note that reaches the part
test("the drum level lock goes in once the part receives the channel", () => {
    const midi = newFile();
    const rx9 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x10, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents([rx9(0x10, 0)]);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(600, 1, 9, 36);
    midi.tracks[1].pushEvents([rx9(0x09, 1000)]);
    midi.noteOn(1200, 1, 9, 36, 100);
    midi.noteOff(96 * 40, 1, 9, 36);
    midi.flush();
    modify(midi, {
        channels: new Map([[9, { drumParams: new Map([[36, { level: 20 }]]) }]])
    });
    const nrpn = channelEvents(midi, 9).filter(({ e }) =>
        isCC(e, MIDIControllers.nonRegisteredParameterMSB)
    );
    expect(nrpn).toMatchObject([{ e: { ticks: 1200 } }]);
});

// Reset All Controllers resets locked parameters, they are written again right after it, once
test("the pitch wheel, pressure and expression locks come back right after the reset, once", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.controllerChange(300, 1, 0, MIDIControllers.resetAllControllers, 0);
    midi.noteOff(600, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                0,
                {
                    controllers: new Map([
                        [MIDIControllers.expression, 80],
                        [MIDIControllers.mainVolume, 90]
                    ]),
                    midiParams: { pitchWheel: 1000, pressure: 12 }
                }
            ]
        ])
    });
    const events = channelEvents(midi, 0);
    const reset = events.findIndex(({ e }) =>
        isCC(e, MIDIControllers.resetAllControllers)
    );
    const after = events
        .filter(({ e }, i) => i > reset && e.ticks === 300)
        .map(({ e }) => e.statusByte & 0xf0)
        .join(",");
    const expected = [
        MIDIMessageTypes.pitchWheel,
        MIDIMessageTypes.channelPressure,
        MIDIMessageTypes.controllerChange
    ].join(",");
    const expression = events.filter(
        ({ e }) => isCC(e, MIDIControllers.expression) && e.ticks === 300
    );
    expect(reset).not.toBe(-1);
    expect(after).toBe(expected);
    expect(events[reset + 1].index).toBe(events[reset].index + 1);
    expect(expression).toHaveLength(1);
    expect(expression[0].e.data[1]).toBe(80);
});

// An XG program change on a drum bank switches the part to drums, a locked drum map comes back right after it, once
test("the locked drum map comes back right after the program change, once", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.noteOn(0, 1, 3, 60, 100);
    midi.noteOff(240, 1, 3, 60);
    midi.controllerChange(480, 1, 3, MIDIControllers.bankSelect, 127);
    midi.programChange(480, 1, 3, 0);
    midi.noteOn(600, 1, 3, 38, 100);
    midi.noteOff(720, 1, 3, 38);
    midi.flush();
    modify(midi, {
        channels: new Map([[3, { midiParams: { drumMap: 0 } }]])
    });
    const events = midi.tracks[1].events;
    const program = events.findIndex(
        (e) => e.statusByte === (MIDIMessageTypes.programChange | 3)
    );
    const maps = events
        .map((e, index) => ({ e, index }))
        .filter(
            ({ e }) =>
                e.ticks === 480 &&
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                MIDIUtils.analyzeSysEx(e.data).some(
                    (x) =>
                        x.type === "Channel MIDI Param" &&
                        x.parameter === "drumMap" &&
                        x.part === 3 &&
                        x.value === 0
                )
        );
    expect(program).not.toBe(-1);
    expect(maps).toMatchObject([{ index: program + 1 }]);
});

// A GS tone number (bank select and program change) for a part that locks its bank select:
// The file's bank goes, the program change stays with the locked bank select right before it.
// The bank select is not written again after it (the tone number writes no bank select in the edited file).
// The first note writes every lock
test("the locked bank select is written before the program change and at the first note", () => {
    const midi = newFile();
    midi.tracks[0].pushEvents([
        MIDIUtils.gsMessage(10, 0x40, 0x11, 0x00, [5, 33])
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [0, { controllers: new Map([[MIDIControllers.bankSelect, 8]]) }]
        ])
    });
    const banks = midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) =>
                (e.statusByte & 0x0f) === 0 &&
                isCC(e, MIDIControllers.bankSelect)
        );
    expect(banks.map((e) => `${e.data[1]}@${e.ticks}`)).toEqual([
        "8@10",
        "8@480"
    ]);
});

// A lock written before an event reaches the output tracker at once.
// Part 32's fine tune waits while part 0 shares channel 0 with it.
// The file selects the pitch bend range RPN while both receive the channel.
// Part 0 goes Rx OFF, then the file's data entry comes. The fine tune RPN goes in right before the data entry.
// So the file's selection has to be written again after it and the data entry still sets the pitch bend range
test("the file's data entry after a lock still sets the pitch bend range", () => {
    const midi = newFile();
    const rx0 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            0
        ),
        rx0(0x10, 0)
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents([
        rx0(0x00, 650),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value: 40
            },
            { ticks: 700, preferredSystem: "gs" }
        )
    ]);
    midi.controllerChange(800, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    midi.controllerChange(800, 1, 0, MIDIControllers.registeredParameterLSB, 0);
    midi.tracks[1].pushEvents([rx0(0x10, 900)]);
    midi.controllerChange(950, 1, 0, MIDIControllers.dataEntryMSB, 5);
    midi.noteOn(1200, 1, 0, 62, 100);
    midi.noteOff(96 * 40, 1, 0, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[32, { fineTune: 30 }]]) });
    const range = playTo(midi, seconds).midiChannels[32].midiParameters
        .pitchWheelRange;
    expect(range).toBe(5);
});

// A locked patch goes in whole or not at all.
// Part 2 receives channel 0 with part 0 and locks a drum patch with bank LSB 1.
// GS can only write it as channel messages. At its first note they go on channel 0 (a lock without a part SysEx).
// The file's later program change on channel 0 can't be undone for part 2 alone.
// The drum mode is not written again without the patch it belongs to
test("no drum mode without its patch", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x13, 0x02, [0x00]), {
            ticks: 0
        })
    ]);
    for (let i = 0; i < 5; i++) {
        midi.noteOn(200 + i * 100, 1, 0, 60, 100);
        midi.noteOff(250 + i * 100, 1, 0, 60);
    }
    midi.controllerChange(400, 1, 0, MIDIControllers.bankSelect, 8);
    midi.programChange(400, 1, 0, 5);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                2,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 1,
                        program: 16,
                        isGMGSDrum: true
                    }
                }
            ]
        ])
    });
    const drumModes = midi.tracks[1].events
        .filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                MIDIUtils.analyzeSysEx(e.data).some(
                    (x) =>
                        x.type === "Channel MIDI Param" &&
                        x.parameter === "drumMap"
                )
        )
        .map((e) => e.ticks);
    expect(drumModes).toEqual([200]);
});

// A bank select changes nothing until the next program change.
// So a locked patch comes back after the file's program change and not after its bank select.
// XG, part 16 receives channel 0 with part 0 (Rcv CHANNEL) and locks its patch.
// Part 0 keeps the file's bank and program
test("the locked patch comes back once, after the file's program change", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 16,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    );
    midi.noteOn(50, 1, 0, 62, 100);
    midi.noteOff(60, 1, 0, 62);
    midi.controllerChange(100, 1, 0, MIDIControllers.bankSelect, 8);
    midi.programChange(200, 1, 0, 5);
    midi.noteOn(300, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(50, 2, 5, 62, 100);
    midi.noteOff(60, 2, 5, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([
            [
                16,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 24,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const programs = entriesFromPorts(midi)
        .filter(
            ({ entry }) => entry.type === "Program Change" && entry.part === 16
        )
        .map(({ e }) => e.ticks);
    const synth = playTo(midi, seconds);
    expect(programs).toEqual([50, 200]);
    expect(synth.midiChannels[16].patch.program).toBe(24);
    expect(synth.midiChannels[0].patch.program).toBe(5);
});

// A relative fine tune adds to the part's own fine tune in the file. XG, part 0 receives nothing (Rcv CHANNEL off).
// Part 5 plays channel 0 meanwhile and gets the file's fine tunes as they are.
// Once part 0 receives channel 0 again, its first note writes its tune.
// That is 150 cents on top of 0 (it never received the file's tunes), so one semitone in the notes and 50 cents
test("part 0's relative fine tune goes on its own file tune, part 5 keeps the file's", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    const rx = (part: number, value: number, ticks: number) =>
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part,
                parameter: "rxChannel",
                value,
                relative: false
            },
            { ticks, port: 0, preferredSystem: "xg" }
        )[0];
    const fineTune = (value: number, ticks: number) =>
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value
            },
            { ticks }
        );
    midi.tracks[1].pushEvents([
        rx(0, -1, 0),
        rx(5, 0, 0),
        ...fineTune(30, 100)
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents([
        ...fineTune(20, 700),
        rx(0, 0, 800),
        rx(5, 5, 800)
    ]);
    midi.noteOn(1200, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 150 }]]) });
    const keys = channelEvents(midi, 0)
        .filter(({ e }) => isNoteOn(e))
        .map(({ e }) => `${e.data[0]}@${e.ticks}`);
    const tuneAt = (ticks: number, part: number) =>
        Math.round(
            playTo(midi, midi.midiTicksToSeconds(ticks)).midiChannels[part]
                .midiParameters.fineTune
        );
    const tunes = [tuneAt(500, 5), tuneAt(750, 5), tuneAt(1300, 0)];
    expect(keys).toEqual(["60@480", "61@1200"]);
    expect(tunes).toEqual([30, 20, 50]);
});

// Open locks are tried again before the events that reach the part in the output.
// Part 3 locks Rx to channel 5 and its pitch wheel.
// Both go in at its first note (the pitch wheel on channel 3, then the Rx lock).
// Reset All Controllers on channel 5 resets the pitch wheel of both parts.
// The lock can't come back on the shared channel. The file then moves part 5 to channel 6.
// So the notes on channel 5 reach part 3 alone in the output and no part in the file.
// The lock goes in before the next one
test("the pitch wheel lock comes back before a note that only reaches the part in the output", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 3, 60, 100);
    midi.noteOff(150, 1, 3, 60);
    midi.controllerChange(200, 1, 5, MIDIControllers.resetAllControllers, 0);
    midi.tracks[1].pushEvents([
        MIDIUtils.gsMessage(300, 0x40, 0x16, 0x02, [0x06])
    ]);
    midi.noteOn(400, 1, 5, 62, 100);
    midi.noteOff(96 * 40, 1, 5, 62);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [3, { midiParams: { rxChannel: 5, pitchWheel: 1000 } }]
        ])
    });
    const pitchWheel = playTo(midi, midi.midiTicksToSeconds(450))
        .midiChannels[3].midiParameters.pitchWheel;
    expect(pitchWheel).toBe(1000);
});

// A lock that can't be written again is tried again apart from the part's other open locks.
// Part 32 listens to channel 0 (RX PORT A) with part 0 and locks its volume and patch.
// The file's volume on channel 0 reaches both parts on track 1, which has notes and no MIDI Port event.
// So it can't wrap a message for port C and port A can't address part 32: the volume lock waits.
// On track 2 a GS tone number for part 0 loses its bank select (part 0 locks it).
// The program change goes back as a channel message that part 32 also receives.
// GS has no program change SysEx, so the patch lock waits too.
// Track 2 can wrap, the volume lock goes in on port C before the next note there
test("the volume lock goes in while the patch lock still waits", () => {
    const midi = newFile();
    const track1 = midi.tracks[1];
    track1.deleteEvent(track1.events.findIndex((e) => isPort(e)));
    track1.pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            0
        )
    ]);
    midi.controllerChange(100, 1, 0, MIDIControllers.mainVolume, 40);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(500, 1, 0, 60);
    midi.addTrack("port A", 0);
    midi.tracks[2].pushEvents([
        MIDIUtils.gsMessage(200, 0x40, 0x11, 0x00, [8, 5])
    ]);
    midi.noteOn(300, 2, 0, 62, 100);
    midi.noteOff(96 * 40, 2, 0, 62);
    midi.addTrack("port C", 2);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [0, { controllers: new Map([[MIDIControllers.bankSelect, 0]]) }],
            [
                32,
                {
                    controllers: new Map([[MIDIControllers.mainVolume, 90]]),
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 24,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const volume =
        playTo(midi, midi.midiTicksToSeconds(350)).midiChannels[32]
            .midiControllers[MIDIControllers.mainVolume] >> 7;
    expect(volume).toBe(90);
});

// A fine tune unit that waits keeps the file's fine tune whole, -100 cents too.
// The key shift has none of the tune's semitones while the unit waits
test("a waiting fine tune unit keeps the file's -100 cents", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    // Part 0 receives nothing at its first note, part 5 plays channel 0
    const rx = (part: number, value: number) =>
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part,
                parameter: "rxChannel",
                value,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )[0];
    midi.tracks[1].pushEvents([rx(0, -1), rx(5, 0)]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value: -100
            },
            { ticks: 700 }
        )
    );
    midi.noteOn(1200, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 150 }]]) });
    const tune = Math.round(
        playTo(midi, midi.midiTicksToSeconds(750)).midiChannels[5]
            .midiParameters.fineTune
    );
    expect(tune).toBe(-100);
});

// A lock with only a part SysEx is wrapped onto a port that addresses the part.
// That also happens when the part has a channel of its own on another port.
// Part 32 listens to channel 0 with part 0 (RX PORT A) and locks random pan on.
// The file's pan on channel 0 stays for part 0 and turns it off, port A can't address part 32.
// So the lock comes back right after the pan as a part pan SysEx between MIDI Port events for port C
test("the random pan lock comes back right after the pan, wrapped for port C", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            0
        )
    ]);
    midi.controllerChange(100, 1, 0, MIDIControllers.pan, 30);
    midi.noteOn(200, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("port C", 2);
    midi.noteOn(50, 2, 1, 62, 100);
    midi.noteOff(60, 2, 1, 62);
    midi.flush();
    modify(midi, {
        channels: new Map([[32, { midiParams: { randomPan: true } }]])
    });
    const randomPan = playTo(midi, midi.midiTicksToSeconds(150))
        .midiChannels[32].midiParameters.randomPan;
    expect(randomPan).toBe(true);
});

/**
 * RX PORT A for part 16 at tick 0, so it listens to channel 0 with part 0.
 */
const rxPortA16 = () => rxPortA(16);

// Part 16 listens to channel 0 (RX PORT A) and locks its fine tune to 30.
// The file's fine tune on channel 0 is written again with part 0's relative fine tune added.
// That copy reaches part 16 too, so part 16's lock comes back right after it
test("part 16 keeps its fine tune lock after part 0's corrected fine tune", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([rxPortA16()]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value: 20
            },
            { ticks: 300, preferredSystem: "gs" }
        )
    );
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(50, 2, 0, 62, 100);
    midi.noteOff(60, 2, 0, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([
            [0, { fineTune: 50 }],
            [16, { midiParams: { fineTune: 30 } }]
        ])
    });
    const synth = playTo(midi, seconds);
    const tune = Math.round(synth.midiChannels[16].midiParameters.fineTune);
    expect(tune).toBe(30);
});

// A patch lock of a part that shares its channel goes in as a GS tone number.
// Part 16 listens to channel 0 (RX PORT A) and locks a patch, the note on port B doesn't reach it.
// So the patch goes in right before its first note on channel 0 as a part SysEx.
// The file's GS tone number for part 0 loses its bank select (part 0 locks it).
// Its program goes back as a tone number for part 0 alone. Part 0 keeps the file's program
test("part 0 keeps the file's program, part 16's patch doesn't go on channel 0", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([
        rxPortA16(),
        MIDIUtils.gsMessage(200, 0x40, 0x11, 0x00, [8, 5])
    ]);
    midi.noteOn(300, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(50, 2, 0, 62, 100);
    midi.noteOff(60, 2, 0, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [0, { controllers: new Map([[MIDIControllers.bankSelect, 0]]) }],
            [
                16,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 24,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const program = playTo(midi, seconds).midiChannels[0].patch.program;
    expect(program).toBe(5);
});

// A lock that can't be written again is not tried again until the routing or the track changed.
// Part 16 listens to channel 0 (RX PORT A) and locks its pitch wheel. Track 1 has notes and no MIDI Port event.
// So nothing on it reaches part 16 alone, and each of the 20 000 pitch bends on channel 0 writes the pitch wheel again
test("20 000 write backs that can't be placed stay fast", () => {
    const midi = newFile();
    const track1 = midi.tracks[1];
    track1.deleteEvent(track1.events.findIndex((e) => isPort(e)));
    track1.pushEvents([rxPortA16()]);
    midi.noteOn(10, 1, 0, 60, 100);
    const bends = 20_000;
    for (let i = 0; i < bends; i++)
        midi.pitchWheel(20 + i, 1, 0, (i * 37) % 16_384);
    midi.noteOff(30 + bends, 1, 0, 60);
    midi.addTrack("port A", 0);
    midi.noteOn(1, 2, 3, 60, 100);
    midi.noteOff(2, 2, 3, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(5, 3, 0, 62, 100);
    midi.noteOff(6, 3, 0, 62);
    midi.flush();
    const time = computingTime(() => {
        modify(midi, {
            channels: new Map([[16, { midiParams: { pitchWheel: 1000 } }]])
        });
    });
    // About 50 ms, seconds when each one searches the whole track
    expect(time).toBeLessThan(1000);
});

// A cleared fine tune makes the file's tune count as 0 for the relative one.
// Channel 0 has the file's fine tune +40 before its first note and +90 between its notes, both deleted by the edit.
// Part 0 plays 20 cents, and the second note stays unshifted
test("a cleared fine tune adds the relative one to 0", () => {
    const midi = newFile();
    const fineTune = (value: number, ticks: number) =>
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value
            },
            { ticks, preferredSystem: "gs" }
        );
    midi.tracks[1].pushEvents(fineTune(40, 10));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(150, 1, 0, 60);
    midi.tracks[1].pushEvents(fineTune(90, 200));
    midi.noteOn(300, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([
            [0, { fineTune: 20, midiParams: { fineTune: "clear" } }]
        ])
    });
    const keys = channelEvents(midi, 0)
        .filter(({ e }) => isNoteOn(e))
        .map(({ e }) => e.data[0]);
    const tune = Math.round(
        playTo(midi, seconds).midiChannels[0].midiParameters.fineTune
    );
    expect(tune).toBe(20);
    expect(keys).toEqual([60, 60]);
});

// A lock written again opens the part's later locks that its messages overwrote.
// Part 2 locks a drum kit and drum map 2, its first note on channel 2 writes both.
// Then the file moves part 2 to channel 0 (part 0 Rx OFF) and sends a program change there.
// The patch comes back right after it, its drum mode message sets drum map 1, so the drum map lock comes back after it
test("the drum map lock comes back after the patch lock it was overwritten by", () => {
    const midi = newFile();
    // Part 0 Rx OFF
    midi.tracks[1].pushEvents([
        MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [0x10])
    ]);
    midi.noteOn(100, 1, 2, 60, 100);
    midi.noteOff(150, 1, 2, 60);
    midi.tracks[1].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "rxChannel",
                value: 0,
                relative: true
            },
            200
        )
    ]);
    midi.programChange(300, 1, 0, 5);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [
                2,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 0,
                        isGMGSDrum: true
                    },
                    midiParams: { drumMap: 2 }
                }
            ]
        ])
    });
    const drumMap = playTo(midi, seconds).midiChannels[2].midiParameters
        .drumMap;
    expect(drumMap).toBe(2);
});

// Locks opened by the writes before an event go in before it too, so the event plays with them.
// XG, part 3 listens to channel 0 and locks a drum kit, part 0 locks program 82.
// Part 0's first note writes its patch on channel 0, which part 3 hears too.
// Part 3's patch comes back as part SysEx before the note, not after it
test("part 3's patch lock goes in before the note that part 0's first note locks reach it with", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents([
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 3,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )[0]
    ]);
    midi.noteOn(80, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [
                3,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 51,
                        isGMGSDrum: true
                    }
                }
            ],
            [
                0,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 82,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const events = midi.tracks[1].events;
    const note = events.findIndex((e) => isNoteOn(e));
    // XG part 3 program (08 03 03) 51
    const program = events.findIndex(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            e.data[3] === 0x08 &&
            e.data[4] === 3 &&
            e.data[5] === 3 &&
            e.data[6] === 51
    );
    expect(program).not.toBe(-1);
    expect(program).toBeLessThan(note);
});

// The Rx lock goes in after the part's other locks at its first note, whatever the key order of the options.
// Part 3 locks Rx to channel 5 and its pitch wheel, its first note is the first message on channel 5.
// The pitch wheel goes on channel 3 before the Rx lock, so part 5 keeps its own and both key orders write the same file
test("the Rx lock goes in last, so the other locks don't reach the parts of the new channel", () => {
    const lockedFile = (midiParams: ChannelModification["midiParams"]) => {
        const midi = newFile();
        midi.noteOn(200, 1, 5, 62, 100);
        midi.noteOff(96 * 40, 1, 5, 62);
        midi.flush();
        modify(midi, {
            channels: new Map<number, ChannelModification>([
                [3, { midiParams }]
            ])
        });
        return midi;
    };
    const rxFirst = lockedFile({ rxChannel: 5, pitchWheel: 1000 });
    const rxLast = lockedFile({ pitchWheel: 1000, rxChannel: 5 });
    const first = new Uint8Array(rxFirst.writeMIDI());
    const last = new Uint8Array(rxLast.writeMIDI());
    const same =
        first.length === last.length && first.every((b, i) => b === last[i]);
    const synth = playTo(rxFirst, rxFirst.midiTicksToSeconds(250));
    const part3 = synth.midiChannels[3].midiParameters.pitchWheel;
    const part5 = synth.midiChannels[5].midiParameters.pitchWheel;
    expect(same).toBe(true);
    expect(part3).toBe(1000);
    expect(part5).not.toBe(1000);
});

// Parts that receive one channel play its notes with the lead part's shift.
// The others get the difference as their key shift.
// Part 0 has a relative fine tune of +150 cents and locks Rx to channel 2.
// So it plays channel 2 with part 2, the lead there (the channel's own part).
// The notes stay, part 0 gets a key shift of +1 and a fine tune of +50.
// Part 5's Rx change later changes the routing again, part 0 keeps its key shift and nothing warns
test("the part that plays another part's channel gets the difference as its key shift, no warning", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(150, 1, 0, 60);
    midi.noteOn(200, 1, 2, 62, 100);
    midi.noteOff(250, 1, 2, 62);
    midi.tracks[1].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 5,
                parameter: "rxChannel",
                value: 6,
                relative: true
            },
            300
        )
    ]);
    midi.noteOn(400, 1, 2, 64, 100);
    midi.noteOff(96 * 40, 1, 2, 64);
    midi.flush();
    const seconds = midi.duration * 0.9;
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map<number, ChannelModification>([
                [0, { fineTune: 150, midiParams: { rxChannel: 2 } }]
            ])
        })
    );
    const notes = midi.tracks[1].events
        .filter(
            (e) =>
                (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn &&
                e.ticks >= 200
        )
        .map((e) => e.data[0])
        .join(",");
    const synth = playTo(midi, seconds);
    const parameter = (part: number) => synth.midiChannels[part].midiParameters;
    expect(notes).toBe("62,64");
    expect(parameter(0).keyShift).toBe(1);
    expect(Math.round(parameter(0).fineTune)).toBe(50);
    expect(parameter(2).keyShift).toBe(0);
    expect(Math.round(parameter(2).fineTune)).toBe(0);
    expect(warnings).not.toContainEqual(expect.stringContaining("semitones"));
});

describe("controllers that select banks, write parameters or are channel mode messages", () => {
    const noteFile = (setup?: (m: MIDIBuilder) => void) => {
        const midi = newFile();
        setup?.(midi);
        midi.noteOn(480, 1, 0, 60, 100);
        midi.noteOff(720, 1, 0, 60);
        midi.flush();
        return midi;
    };
    const lock = (controller: MIDIController, value: number | "clear") => {
        const midi = noteFile();
        modify(midi, {
            channels: new Map([
                [0, { controllers: new Map([[controller, value]]) }]
            ])
        });
        return midi;
    };

    for (const cc of [
        6, 38, 96, 97, 98, 99, 100, 101, 120, 121, 122, 123, 124, 125, 126, 127
    ] as MIDIController[]) {
        test(`CC ${cc} can't be locked or cleared`, () => {
            expect(() => lock(cc, 5)).toThrow(`${cc} (`);
            expect(() => lock(cc, "clear")).toThrow(`${cc} (`);
        });
    }

    test("a normal controller can be locked", () => {
        const volume = lock(MIDIControllers.mainVolume, 90)
            .tracks.flatMap((t) => t.events)
            .filter((e) => isCC(e, MIDIControllers.mainVolume));
        expect(volume.map((e) => e.data[1])).toContain(90);
    });

    /**
     * Applies a snapshot with a locked controller on channel 0. Returns the edited events and the warnings.
     */
    const applyLocked = (
        cc: MIDIController,
        setup?: (m: MIDIBuilder) => void
    ) => {
        const midi = noteFile(setup);
        const synth = new SpessaSynthProcessor(44_100);
        synth.midiChannels[0].controllerChange(cc, 0);
        synth.midiChannels[0].lockController(cc, true);
        const warnings = warningsOf(() =>
            midi.modify([snapshotToModification(synth.getSnapshot())])
        );
        return { events: midi.tracks.flatMap((t) => t.events), warnings };
    };

    test("a snapshot with a locked CC 6 applies, writes none and warns", () => {
        const { events, warnings } = applyLocked(MIDIControllers.dataEntryMSB);
        expect(
            events.filter((e) => isCC(e, MIDIControllers.dataEntryMSB))
        ).toHaveLength(0);
        expect(warnings).toContainEqual(expect.stringContaining("Channel 0"));
    });

    test("a snapshot with a locked CC 126 warns and leaves the file's mode messages", () => {
        const { events, warnings } = applyLocked(
            MIDIControllers.monoModeOn,
            (m) => {
                m.controllerChange(100, 1, 0, MIDIControllers.polyModeOn, 0);
            }
        );
        expect(
            events.filter(
                (e) =>
                    isCC(e, MIDIControllers.polyModeOn) ||
                    isCC(e, MIDIControllers.monoModeOn)
            )
        ).toMatchObject([{ ticks: 100 }]);
        expect(warnings).toContainEqual(expect.stringContaining("Channel 0"));
    });

    test("a cleared poly mode removes the file's CC 126 and 127 and leaves an all notes off at their ticks", () => {
        const midi = noteFile((m) => {
            m.noteOn(90, 1, 0, 62, 100);
            m.controllerChange(100, 1, 0, MIDIControllers.polyModeOn, 0);
            m.controllerChange(110, 1, 0, MIDIControllers.monoModeOn, 0);
            m.noteOff(115, 1, 0, 62);
        });
        modify(midi, {
            channels: new Map<number, ChannelModification>([
                [0, { midiParams: { polyMode: "clear" } }]
            ])
        });
        const events = midi.tracks
            .flatMap((t) => t.events)
            .filter((e) => e.ticks >= 100);
        expect(
            events.filter(
                (e) =>
                    isCC(e, MIDIControllers.polyModeOn) ||
                    isCC(e, MIDIControllers.monoModeOn)
            )
        ).toHaveLength(0);
        expect(
            events
                .filter(
                    (e) =>
                        isCC(e, MIDIControllers.allNotesOff) &&
                        (e.statusByte & 0xf) === 0 &&
                        e.ticks <= 110
                )
                .map((e) => e.ticks)
        ).toEqual([100, 110]);
    });
});

/**
 * A tracker walked over the written file, it tells what each part receives and holds at the end.
 */
function outputTracker(midi: BasicMIDI) {
    const output = SongLoader.fromArrayBuffer(midi.writeMIDI());
    const tracker = new MIDIStateTracker(output);
    output.iterate((e, track) => tracker.process(e, track));
    return tracker;
}

describe("a receive channel lock routes the part's other locks", () => {
    /**
     * Part 2 is locked to channel 0 and locks its volume.
     * Returns where its Rx, its volume, the file's pan and the first note are on track 1.
     */
    const lockedRx = (setup?: (m: MIDIBuilder) => void) => {
        const midi = newFile();
        setup?.(midi);
        midi.noteOn(100, 1, 0, 60, 100);
        midi.noteOff(96 * 40, 1, 0, 60);
        midi.flush();
        modify(midi, {
            channels: new Map<number, ChannelModification>([
                [
                    2,
                    {
                        controllers: new Map([
                            [MIDIControllers.mainVolume, 90]
                        ]),
                        midiParams: { rxChannel: 0 }
                    }
                ]
            ])
        });
        const events = midi.tracks[1].events;
        const at = (find: (e: MIDIMessage) => boolean) =>
            events.findIndex(find);
        const volumeCC = (channel: number) =>
            at(
                (e) =>
                    isCC(e, MIDIControllers.mainVolume) &&
                    (e.statusByte & 0xf) === channel
            );
        const { parts } = outputTracker(midi);
        // Part 2 ends on channel 0 with its volume in both cases, part 0 never gets it
        expect(volumeCC(0)).toBe(-1);
        expect(parts[2].rxChannel).toBe(0);
        expect(parts[2].controllers[MIDIControllers.mainVolume] >> 7).toBe(90);
        expect(parts[0].controllers[MIDIControllers.mainVolume] >> 7).not.toBe(
            90
        );
        return {
            rx: at(
                (e) =>
                    e.statusByte === MIDIMessageTypes.systemExclusive &&
                    MIDIUtils.analyzeSysEx(e.data).some(
                        (r) =>
                            r.type === "Channel MIDI Param" &&
                            r.parameter === "rxChannel"
                    )
            ),
            volumeSysEx: at(
                (e) =>
                    e.statusByte === MIDIMessageTypes.systemExclusive &&
                    MIDIUtils.analyzeSysEx(e.data).some(
                        (r) =>
                            r.type === "Controller Change" &&
                            r.part === 2 &&
                            r.controller === MIDIControllers.mainVolume &&
                            r.value === 90
                    )
            ),
            volumeCC: volumeCC(2),
            pan: at((e) => isCC(e, MIDIControllers.pan)),
            note: at((e) => isNoteOn(e))
        };
    };

    // So at the note part 2 shares channel 0 and gets its volume as a part SysEx
    test("the Rx lock goes in before a message on channel 0 that comes before the first note", () => {
        const { rx, pan, volumeSysEx, note } = lockedRx((m) => {
            m.controllerChange(10, 1, 0, MIDIControllers.pan, 30);
        });
        expect(rx).not.toBe(-1);
        expect(rx).toBeLessThan(pan);
        expect(pan).toBeLessThan(volumeSysEx);
        expect(volumeSysEx).toBeLessThan(note);
    });

    // Part 2 still has channel 2 alone at its first note
    test("without one, the volume goes on channel 2, then the Rx lock", () => {
        const { rx, volumeCC, note } = lockedRx();
        expect(volumeCC).not.toBe(-1);
        expect(volumeCC).toBeLessThan(rx);
        expect(rx).toBeLessThan(note);
    });
});

/**
 * A GS Rx CHANNEL message for a part from port A, the channel counted on the part's port.
 */
const gsRx = (part: number, value: number, ticks: number) =>
    gsPartMessage(
        {
            type: "Channel MIDI Param",
            part,
            parameter: "rxChannel",
            value,
            relative: true
        },
        ticks
    );

/**
 * The GS or XG part volume entries of a file with the index of their message on track 1.
 */
const partVolumes = (midi: BasicMIDI, part: number) =>
    entriesFromPorts(midi)
        .filter(
            ({ entry }) =>
                entry.type === "Controller Change" &&
                entry.part === part &&
                entry.controller === MIDIControllers.mainVolume
        )
        .map(({ e, entry }) => ({
            index: midi.tracks[1].events.indexOf(e),
            ticks: e.ticks,
            value: entry.type === "Controller Change" ? entry.value : -1
        }));

/**
 * A GS file with a port B track, so the parts of port B exist. Track 1 (port A) gets the given part messages
 * and notes on channel 0 at the given ticks.
 */
function twoPortFile(messages: MIDIMessage[], noteTicks: number[]) {
    const midi = newFile();
    midi.tracks[1].pushEvents(messages);
    for (const ticks of noteTicks) {
        midi.noteOn(ticks, 1, 0, 60, 100);
        midi.noteOff(ticks + 50, 1, 0, 60);
    }
    midi.addTrack("port B", 1);
    midi.noteOn(5000, 2, 5, 62, 100);
    midi.noteOff(5010, 2, 5, 62);
    midi.flush();
    return midi;
}

const volumeLock = (value = 90): ChannelModification => ({
    controllers: new Map([[MIDIControllers.mainVolume, value]])
});

// A part's locks go in before the first note it hears. Part 16 listens to channel 0 of port A (RX PORT).
// Its CC 7 lock is one GS part volume right before the first note on channel 0. Part 0 hears no CC 7
test("first note per part: one part volume for part 16 before the first note on channel 0, no CC 7", () => {
    const midi = twoPortFile([rxPortA16()], [100]);
    modify(midi, { channels: new Map([[16, volumeLock()]]) });
    const volumes = partVolumes(midi, 16);
    const note = midi.tracks[1].events.findIndex((e) => isNoteOn(e));
    const cc = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => isCC(e, MIDIControllers.mainVolume));
    expect(volumes).toMatchObject([{ value: 90, index: note - 1 }]);
    expect(cc).toHaveLength(0);
});

// A part alone on its own channel gets its lock as a channel message there
test("own channel: b3 07 before the first note on channel 3, no SysEx", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 3, 60, 100);
    midi.noteOff(200, 1, 3, 60);
    midi.flush();
    modify(midi, { channels: new Map([[3, volumeLock()]]) });
    const events = midi.tracks[1].events;
    const note = events.findIndex((e) => isNoteOn(e));
    const sysEx = midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                MIDIUtils.analyzeSysEx(e.data).some(
                    (x) => x.type === "Controller Change"
                )
        );
    expect(isCC(events[note - 1], MIDIControllers.mainVolume)).toBe(true);
    expect(events[note - 1].statusByte & 0xf).toBe(3);
    expect(events[note - 1].data[1]).toBe(90);
    expect(sysEx).toHaveLength(0);
});

test("XG: part 17 listens to channel 0 (Rcv CHANNEL), its CC 7 lock is an XG part volume (08 11 0B)", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 17,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    );
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(5000, 2, 5, 62, 100);
    midi.noteOff(5010, 2, 5, 62);
    midi.flush();
    modify(midi, { channels: new Map([[17, volumeLock()]]) });
    const xg = midi.tracks[1].events.filter(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            e.data[0] === 0x43 &&
            e.data[3] === 0x08 &&
            e.data[4] === 0x11 &&
            e.data[5] === 0x0b &&
            e.data[6] === 90
    );
    expect(xg).toHaveLength(1);
});

// A reset puts the parts back on their own channels. Part 2 listens to channel 0 until a GS reset.
// Its lock goes in as a part SysEx before the first note on channel 0.
// After the reset it goes in as b2 07 before the first note on channel 2
test("reset restores Rx: part SysEx in the first span, b2 07 after the reset", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([gsRx(2, 0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.tracks[1].pushEvents([
        Object.assign(MIDIUtils.reset(500, "gs"), { ticks: 500 })
    ]);
    midi.noteOn(600, 1, 2, 60, 100);
    midi.noteOff(700, 1, 2, 60);
    midi.flush();
    modify(midi, { channels: new Map([[2, volumeLock()]]) });
    const volumes = partVolumes(midi, 2).map((v) => v.ticks);
    const cc = midi.tracks[1].events
        .filter(
            (e) =>
                isCC(e, MIDIControllers.mainVolume) &&
                (e.statusByte & 0xf) === 2
        )
        .map((e) => e.ticks);
    expect(volumes).toEqual([100]);
    expect(cc).toEqual([600]);
});

/**
 * A GS file where parts 0 and 2 receive channel 0, with the file's CC 7 at ticks 200 (50) and 300 (60).
 */
function layeredVolumeFile() {
    const midi = newFile();
    midi.tracks[1].pushEvents([gsRx(2, 0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.controllerChange(200, 1, 0, MIDIControllers.mainVolume, 50);
    midi.controllerChange(300, 1, 0, MIDIControllers.mainVolume, 60);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    return midi;
}

// A lock on a layer: parts 0 and 2 receive channel 0 and part 2 locks CC 7.
// The file's CC 7 stays for part 0, part 2 gets its volume back right after each one as a GS part volume
test("lock on a layer: the file's CC 7 stays, part 2 gets 90 back right after each", () => {
    const midi = layeredVolumeFile();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[2, volumeLock()]]) });
    const events = midi.tracks[1].events;
    const fileCC = events
        .map((e, index) => ({ e, index }))
        .filter(({ e }) => isCC(e, MIDIControllers.mainVolume));
    const volumes = partVolumes(midi, 2);
    const synth = playTo(midi, seconds);
    const volumeOf = (part: number) =>
        Math.round(
            synth.midiChannels[part].midiControllers[
                MIDIControllers.mainVolume
            ] / 128
        );
    expect(fileCC.map(({ e }) => e.data[1])).toEqual([50, 60]);
    expect(
        fileCC.filter(({ index }) =>
            volumes.every((v) => !(v.index === index + 1 && v.value === 90))
        )
    ).toHaveLength(0);
    expect(volumeOf(0)).toBe(60);
    expect(volumeOf(2)).toBe(90);
});

test("when every part that receives the channel locks CC 7, the file's CC 7 goes", () => {
    const midi = layeredVolumeFile();
    modify(midi, {
        channels: new Map([
            [0, volumeLock(80)],
            [2, volumeLock()]
        ])
    });
    const fileCC = midi.tracks[1].events.filter(
        (e) =>
            isCC(e, MIDIControllers.mainVolume) &&
            (e.data[1] === 50 || e.data[1] === 60)
    );
    expect(fileCC).toHaveLength(0);
});

describe("clearing a part on a layered channel", () => {
    /**
     * Part 1 listens to channel 0. Clears a part and returns the channels of the notes that are left,
     * where part 0's Rx is turned off, where the first note is and what the parts receive at the end.
     */
    const clearPart = (part: number) => {
        const midi = newFile();
        midi.tracks[1].pushEvents([gsRx(1, 0, 0)]);
        midi.noteOn(100, 1, 0, 60, 100);
        midi.noteOff(200, 1, 0, 60);
        midi.noteOn(100, 1, 1, 62, 100);
        midi.noteOff(200, 1, 1, 62);
        midi.flush();
        modify(midi, { channels: new Map([[part, "clear"]]) });
        const events = midi.tracks[1].events;
        return {
            notes: events
                .filter((e) => isNoteOn(e))
                .map((e) => e.statusByte & 0x0f),
            rxOff: events.findIndex(
                (e) =>
                    e.statusByte === MIDIMessageTypes.systemExclusive &&
                    MIDIUtils.analyzeSysEx(e.data).some(
                        (x) =>
                            x.type === "Channel MIDI Param" &&
                            x.part === 0 &&
                            x.parameter === "rxChannel" &&
                            x.value === -1
                    )
            ),
            firstNote: events.findIndex((e) => isNoteOn(e)),
            parts: outputTracker(midi).parts
        };
    };

    test("clearing part 0 keeps channel 0's notes for part 1 and turns part 0's Rx off before them", () => {
        const { notes, rxOff, firstNote, parts } = clearPart(0);
        expect(notes).toEqual([0, 1]);
        expect(rxOff).not.toBe(-1);
        expect(rxOff).toBeLessThan(firstNote);
        expect(parts[0].rxChannel).toBe(-1);
        expect(parts[1].rxChannel).toBe(0);
    });

    test("clearing part 1 removes its Rx message, so it hears channel 1 again and its notes there go", () => {
        const { notes, rxOff, parts } = clearPart(1);
        expect(notes).toEqual([0]);
        expect(rxOff).toBe(-1);
        expect(parts[1].rxChannel).toBe(1);
    });
});

// A lock with no part SysEx on a shared channel goes there at the part's first note, with one warning.
// Part 16 listens to channel 0 (RX PORT A) and locks its pitch wheel
test("no form: the pitch wheel goes on channel 0 once, with one warning", () => {
    const midi = twoPortFile([rxPortA16()], [100, 300]);
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([[16, { midiParams: { pitchWheel: 1000 } }]])
        })
    );
    const wheels = midi.tracks[1].events.filter(
        (e) =>
            (e.statusByte & 0xf0) === MIDIMessageTypes.pitchWheel &&
            (e.statusByte & 0xf) === 0
    );
    const shared = warnings.filter((w) => w.startsWith("Part 16 shares"));
    expect(wheels).toMatchObject([{ ticks: 100 }]);
    expect((wheels[0].data[1] << 7) + wheels[0].data[0]).toBe(1000);
    expect(shared).toHaveLength(1);
});

/**
 * A GS file with two note tracks routed by their names (A01 on port A, C01 on port C) and no port events.
 * Track 2 (C01) moves part 32 onto port A with RX PORT at tick 0, so it listens to channel 0 there with part 0.
 * Track 1 plays notes on channel 0 from tick 10, track 2 one on channel 9 of port C at tick 100,
 * and the given messages.
 */
function nameRoutedLayer(...messages: MIDIMessage[]) {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    midi.addTrack("A01", 0);
    midi.noteOn(10, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("C01", 2);
    midi.tracks[2].pushEvents([
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            { ticks: 0, port: 2, preferredSystem: "gs" }
        ),
        ...messages
    ]);
    midi.noteOn(100, 2, 9, 62, 100);
    midi.noteOff(96 * 40, 2, 9, 62);
    for (const track of [midi.tracks[1], midi.tracks[2]])
        track.events = track.events.filter((e) => !isPort(e));
    midi.flush();
    return midi;
}

// Part 32 (port C) listens to channel 0 of port A in a file that routes its tracks by their names.
// Port A can't address part 32 and the note track can't get MIDI Port events, so the CC 7 lock waits
describe("a lock nothing can carry yet", () => {
    /**
     * Locks part 32's volume. Returns the volume messages for it on the port C track and the warnings at the end.
     */
    const lockVolume = (...messages: MIDIMessage[]) => {
        const midi = nameRoutedLayer(...messages);
        const warnings = warningsOf(() =>
            modify(midi, { channels: new Map([[32, volumeLock()]]) })
        );
        expect(midi.getPortOffset(midi.tracks[2].port)).toBe(32);
        return {
            written: midi.tracks[2].events.filter(
                (e) =>
                    e.statusByte === MIDIMessageTypes.systemExclusive &&
                    MIDIUtils.analyzeSysEx(e.data, 2).some(
                        (x) =>
                            x.type === "Controller Change" &&
                            x.part === 32 &&
                            x.controller === MIDIControllers.mainVolume
                    )
            ),
            ends: warnings.filter((w) => w.includes("ends without"))
        };
    };

    test("goes in before a later message for the part on the port C track", () => {
        const { written, ends } = lockVolume(
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Controller Change",
                    part: 32,
                    controller: MIDIControllers.pan,
                    value: 30
                },
                { ticks: 200, port: 2, preferredSystem: "gs" }
            )
        );
        expect(written).toMatchObject([{ ticks: 200 }]);
        expect(ends).toHaveLength(0);
    });

    test("warns once at the end when there is none", () => {
        const { written, ends } = lockVolume();
        expect(written).toHaveLength(0);
        expect(ends).toHaveLength(1);
    });
});

// A relative fine tune adds to the part's fine tune in the file, also when it comes from another channel.
// Part 1 has a relative fine tune of 20 and its first note on channel 1 writes it.
// Then the file moves part 1 to channel 0 (Rx) and sends a fine tune of 30 cents there. The edit keeps it for part 0.
// It reaches part 1 too, so part 1's lock comes back right after it with 20 + 30 cents
test("part 1 gets its relative fine tune on top of the file's tune from channel 0", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 1, 60, 100);
    midi.noteOff(150, 1, 1, 60);
    midi.tracks[1].pushEvents([
        gsRx(1, 0, 200),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value: 30
            },
            { ticks: 300, preferredSystem: "gs" }
        )
    ]);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[1, { fineTune: 20 }]]) });
    const tune = Math.round(
        playTo(midi, seconds).midiChannels[1].midiParameters.fineTune
    );
    expect(tune).toBe(50);
});

// A part whose Rx is locked doesn't get the fine tune of the channel the file moves it to.
// Part 0 has a relative fine tune of +50 and Rx locked to channel 0. The file's Rx message moving it to channel 1 goes.
// The fine tune of +60 cents on channel 1 after part 0's first note is for part 1 only
test("an Rx-locked part keeps its own tune, the moved channel's fine tune is for the part there", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(150, 1, 0, 60);
    midi.tracks[1].pushEvents([
        gsRx(0, 1, 200),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 1,
                parameter: "fineTune",
                value: 60
            },
            { ticks: 300, preferredSystem: "gs" }
        )
    ]);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOn(400, 1, 1, 62, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.noteOff(96 * 40, 1, 1, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([[0, { fineTune: 50, midiParams: { rxChannel: 0 } }]])
    });
    const synth = playTo(midi, seconds);
    const tune = (part: number) =>
        Math.round(synth.midiChannels[part].midiParameters.fineTune);
    expect(tune(0)).toBe(50);
    expect(tune(1)).toBe(60);
});

// A fine tune data entry split in two halves, on a channel that another part with a relative fine tune receives too.
// Part 1 (+30 cents) receives channel 0, the file sends 60 cents there as data MSB, then LSB.
// Part 0 keeps both, part 1 gets its lock back after each and ends on 60 + 30
test("split halves: part 1 ends on the file's 60 cents plus its 30", () => {
    const tune = Math.round(60 * 81.92 + 8192);
    const midi = newFile();
    midi.tracks[1].pushEvents([gsRx(1, 0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.controllerChange(200, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    midi.controllerChange(200, 1, 0, MIDIControllers.registeredParameterLSB, 1);
    midi.controllerChange(200, 1, 0, MIDIControllers.dataEntryMSB, tune >> 7);
    midi.controllerChange(210, 1, 0, MIDIControllers.dataEntryLSB, tune & 0x7f);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[1, { fineTune: 30 }]]) });
    const synth = playTo(midi, seconds);
    const cents = (part: number) =>
        Math.round(synth.midiChannels[part].midiParameters.fineTune);
    expect(cents(0)).toBe(60);
    expect(cents(1)).toBe(90);
});

// A bank select every receiving part locks goes, even when one has a locked patch and the other a locked bank select.
// Part 0 locks its patch (bank 8), part 16 its bank select (3), both receive channel 0
test("a bank select locked for every receiving part goes", () => {
    const midi = twoPortFile(
        [
            rxPortA16(),
            MIDIMessage.controllerChange(600, 0, MIDIControllers.bankSelect, 50)
        ],
        [480]
    );
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [
                0,
                {
                    patch: {
                        bankMSB: 8,
                        bankLSB: 0,
                        program: 25,
                        isGMGSDrum: false
                    }
                }
            ],
            [16, { controllers: new Map([[MIDIControllers.bankSelect, 3]]) }]
        ])
    });
    const fileBank = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => isCC(e, MIDIControllers.bankSelect) && e.data[1] === 50);
    const tracker = outputTracker(midi);
    expect(fileBank).toHaveLength(0);
    expect(tracker.parts[0].patch.bankMSB).toBe(8);
    expect(tracker.parts[16].controllers[MIDIControllers.bankSelect] >> 7).toBe(
        3
    );
});

// A part fine tune SysEx between the two halves of an RPN fine tune on the channel the part receives:
// Part 0 listens to channel 5 (part 5 to nothing) and has a relative tune of +20.
// The SysEx ends the pending half, the RPN's second half still completes the RPN.
// So the part ends on the RPN value (25.78 cents) plus 20, like in the file where it ends on the RPN value
test("the RPN's second half after a part fine tune SysEx still completes the RPN", () => {
    const tune = Math.round(10 * 81.92 + 8192);
    const midi = newFile();
    midi.tracks[1].pushEvents([
        MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [5]),
        MIDIUtils.gsMessage(0, 0x40, 0x16, 0x02, [0x10]),
        MIDIMessage.controllerChange(
            600,
            5,
            MIDIControllers.registeredParameterMSB,
            0
        ),
        MIDIMessage.controllerChange(
            600,
            5,
            MIDIControllers.registeredParameterLSB,
            1
        ),
        MIDIMessage.controllerChange(600, 5, MIDIControllers.dataEntryMSB, 80),
        MIDIUtils.gsMessage(700, 0x40, 0x11, 0x2a, [tune >> 7, tune & 0x7f]),
        MIDIMessage.controllerChange(800, 5, MIDIControllers.dataEntryLSB, 64)
    ]);
    midi.noteOn(480, 1, 5, 60, 100);
    midi.noteOff(96 * 40, 1, 5, 60);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const fineTune = playHalf(midi).midiChannels[0].midiParameters.fineTune;
    const rpnCents = ((80 << 7) + 64 - 8192) / 81.92;
    expect(fineTune).toBeNear(rpnCents + 20, 0.1);
});

// XG: a program change kept for another part doesn't undo the locked kit and drum map of a part.
// Part 1 locks a drum kit and Drum Setup 2 (map 3), part 17 also receives channel 1.
// The file's later bank select and program change on channel 1 would reset part 1's map, it goes back right after.
test("XG: the part keeps its locked kit and drum map after another part's program change", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("port A", 0);
    midi.tracks[1].pushEvents([
        MIDIUtils.reset(0, "xg"),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 17,
                parameter: "rxChannel",
                value: 1,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    ]);
    midi.noteOn(480, 1, 1, 60, 100);
    midi.controllerChange(1000, 1, 1, MIDIControllers.bankSelect, 0);
    midi.programChange(1000, 1, 1, 10);
    midi.noteOff(96 * 40, 1, 1, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(480, 2, 5, 62, 100);
    midi.noteOff(96 * 40, 2, 5, 62);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                1,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 5,
                        isGMGSDrum: true
                    },
                    midiParams: { drumMap: 3 }
                }
            ]
        ])
    });
    const tracker = outputTracker(midi);
    expect(tracker.parts[1].drumMap).toBe(3);
    expect(tracker.parts[1].patch.program).toBe(5);
    expect(tracker.parts[17].patch.program).toBe(10);
});

// A patch lock on a layer: parts 0 and 2 receive channel 0 and part 2 locks its patch.
// The file's program changes stay for part 0.
// Part 2 gets its patch as a GS tone number before its first note and right after each one
test("patch on a layer: the file's program changes stay, part 2 gets its patch as a tone number", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([gsRx(2, 0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.programChange(200, 1, 0, 10);
    midi.programChange(300, 1, 0, 20);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([
            [
                2,
                {
                    patch: {
                        bankMSB: 0,
                        bankLSB: 0,
                        program: 24,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const events = midi.tracks[1].events;
    const filePrograms = events
        .filter((e) => e.statusByte === MIDIMessageTypes.programChange)
        .map((e) => `${e.data[0]}@${e.ticks}`)
        .join(",");
    const toneNumbers = entriesFromPorts(midi)
        .filter(
            ({ entry }) =>
                entry.type === "Program Change" &&
                entry.part === 2 &&
                entry.value === 24
        )
        .map(({ e }) => e.ticks)
        .join(",");
    const synth = playTo(midi, seconds);
    const program = (part: number) => synth.midiChannels[part].patch.program;
    expect(filePrograms).toBe("10@200,20@300");
    expect(toneNumbers).toBe("100,200,300");
    expect(program(0)).toBe(20);
    expect(program(2)).toBe(24);
});

// A file's part fine tune corrected by the relative tune goes back as a part SysEx when the part shares its channel.
// Part 16 listens to channel 0 too, part 0 has a relative tune of +20 cents.
// The file sets part 0's fine tune to 30 cents with 40 11 2A after the first note, it becomes 50 for part 0 alone.
// The relative tune at the first note (20 over the file's 0) goes as a part SysEx too, part 16 stays at 0
test("the corrected part fine tune goes back as a part SysEx for part 0 alone", () => {
    const midi = newFile();
    const tune = Math.round(30 * 81.92 + 8192);
    midi.tracks[1].pushEvents([
        rxPortA16(),
        MIDIUtils.gsMessage(600, 0x40, 0x11, 0x2a, [tune >> 7, tune & 0x7f])
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(480, 2, 5, 62, 100);
    midi.noteOff(96 * 40, 2, 5, 62);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const synth = playHalf(midi);
    const part0 = synth.midiChannels[0].midiParameters.fineTune;
    const part16 = synth.midiChannels[16].midiParameters.fineTune;
    expect(part0).toBeNear(50, 0.1);
    expect(part16).toBeNear(0, 0.1);
});

// A file's fine tune SysEx corrected by the relative tune goes where a lock would (see findPlaceForPart):
// Part 0 alone receives channel 0, so it is an RPN fine tune there, the file's 30 cents plus 20
test("the corrected fine tune is an RPN on the part's own channel", () => {
    const tune = Math.round(30 * 81.92 + 8192);
    const midi = newFile();
    midi.tracks[1].pushEvents([
        MIDIUtils.gsMessage(600, 0x40, 0x11, 0x2a, [tune >> 7, tune & 0x7f])
    ]);
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const at600 = midi.tracks[1].events.filter((e) => e.ticks === 600);
    const sysEx = at600.filter(
        (e) => e.statusByte === MIDIMessageTypes.systemExclusive
    );
    const rpn = at600
        .filter(
            (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
        )
        .map((e) => `${e.data[0]}=${e.data[1]}`)
        .join(" ");
    const fineTune = playHalf(midi).midiChannels[0].midiParameters.fineTune;
    expect(sysEx).toHaveLength(0);
    expect(rpn.startsWith("101=0 100=1 6=")).toBe(true);
    expect(fineTune).toBeNear(50, 0.1);
});

/**
 * Parts 0 and 2 on channel 0 (part 2's Rx is channel 0), notes on channel 0 at 100 and 400 (key 60).
 */
function layeredTuneFile() {
    const midi = newFile();
    midi.tracks[1].pushEvents([gsRx(2, 0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    return midi;
}

/**
 * The key shift and fine tune of a part in a synth near the end of an edited file.
 */
const tuningOf = (midi: BasicMIDI, seconds: number) => {
    const synth = playTo(midi, seconds);
    return (part: number) => {
        const p = synth.midiChannels[part].midiParameters;
        return `${p.keyShift}/${Math.round(p.fineTune)}`;
    };
};

// Part 2 listens to channel 0, then the file tunes channel 0 by +40 cents (RPN) before any note.
// Part 0 has a relative fine tune of +20.
// The file's tune is left to its fine tune unit (60 cents, as part 0's fine tune).
// Part 2 gets its own +40 back at its first note
test("a part on the lead's channel keeps the file's fine tune of the channel", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([
        gsRx(2, 0, 0),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "fineTune",
                value: 40
            },
            { ticks: 50, preferredSystem: "gs" }
        )
    ]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const tuning = tuningOf(midi, seconds);
    expect(tuning(0)).toBe("0/60");
    expect(tuning(2)).toBe("0/40");
});

// Two parts on one channel with their own relative key shifts.
// The notes get the lead's (part 0, +2), part 2 (+5) gets the difference (+3) as its key shift
test("each part on a channel plays its own key shift", () => {
    const midi = layeredTuneFile();
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, {
        channels: new Map([
            [0, { keyShift: 2 }],
            [2, { keyShift: 5 }]
        ])
    });
    const notes = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
        .map((e) => e.data[0])
        .join(",");
    const tuning = tuningOf(midi, seconds);
    expect(notes).toBe("62,62");
    expect(tuning(0)).toBe("0/0");
    expect(tuning(2)).toBe("3/0");
});

// A file key shift (RPN coarse tune +1) on a layered channel stays, part 2 (relative key shift +3) gets
// 1 + 3 right after it
test("the file's key shift stays, the layered part's difference follows right after it", () => {
    const midi = layeredTuneFile();
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "keyShift",
                value: 1
            },
            { ticks: 300, preferredSystem: "gs" }
        )
    );
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[2, { keyShift: 3 }]]) });
    const events = midi.tracks[1].events;
    const coarse = events.findIndex(
        (e) =>
            e.ticks === 300 &&
            isCC(e, MIDIControllers.dataEntryMSB) &&
            e.data[1] === 65
    );
    const after = events[coarse + 1];
    const entries =
        after?.statusByte === MIDIMessageTypes.systemExclusive
            ? MIDIUtils.analyzeSysEx(after.data)
            : [];
    const tuning = tuningOf(midi, seconds);
    expect(coarse).not.toBe(-1);
    expect(entries).toMatchObject([
        { type: "Channel MIDI Param", parameter: "keyShift", part: 2, value: 4 }
    ]);
    expect(tuning(0)).toBe("1/0");
    expect(tuning(2)).toBe("4/0");
});

// A relative fine tune of +150 on the lead (part 0): the notes go up a semitone and part 0 gets +50 cents.
// Part 2 has no options, it doesn't take the lead's semitone (key shift -1) or its cents
test("the layered part doesn't take the lead's whole semitone", () => {
    const midi = layeredTuneFile();
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[0, { fineTune: 150 }]]) });
    const notes = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
        .map((e) => e.data[0])
        .join(",");
    const tuning = tuningOf(midi, seconds);
    expect(notes).toBe("61,61");
    expect(tuning(0)).toBe("0/50");
    expect(tuning(2)).toBe("-1/0");
});

// Nothing layered: a relative tuning adds no messages for the other parts.
// Part 0 alone on channel 0 gets its fine tune as an RPN, part 1 on channel 1 gets nothing, no part SysEx is written
test("nothing layered: no part SysEx, nothing new on channel 1", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOn(100, 1, 1, 64, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.noteOff(96 * 40, 1, 1, 64);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 30, keyShift: 2 }]]) });
    const sysEx = midi.tracks[1].events.filter(
        (e) => e.statusByte === MIDIMessageTypes.systemExclusive
    ).length;
    const channel1 = midi.tracks[1].events
        .filter(
            (e) =>
                e.statusByte >= MIDIMessageTypes.noteOff &&
                e.statusByte < MIDIMessageTypes.systemExclusive &&
                (e.statusByte & 0x0f) === 1
        )
        .map((e) => e.statusByte.toString(16))
        .join(",");
    expect(sysEx).toBe(0);
    expect(channel1).toBe("91,81");
});

// The routing moves a part with a relative key shift (part 2, +3) onto part 0's channel and back.
// On channel 0 the notes get part 0's shift (0), so part 2 gets a key shift of +3 when it moves there.
// Back on its own channel it leads again, its notes get +3 and its key shift goes back to 0
test("a part that moves onto another part's channel gets the key shift difference, and loses it moving back", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 2, 60, 100);
    midi.noteOff(200, 1, 2, 60);
    midi.tracks[1].pushEvents([gsRx(2, 0, 300), gsRx(2, 2, 96 * 20)]);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(96 * 10, 1, 0, 60);
    midi.noteOn(96 * 21, 1, 2, 60, 100);
    midi.noteOff(96 * 40, 1, 2, 60);
    midi.flush();
    const layered = midi.midiTicksToSeconds(96 * 5);
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[2, { keyShift: 3 }]]) });
    const notes = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
        .map((e) => `${e.statusByte & 0x0f}:${e.data[0]}`)
        .join(",");
    const before = tuningOf(midi, layered)(2);
    const after = tuningOf(midi, seconds)(2);
    expect(notes).toBe("2:63,0:60,2:63");
    expect(before).toBe("3/0");
    expect(after).toBe("0/0");
});

/**
 * The key shift values of the part SysEx entries on track 1 for a part.
 */
const keyShiftEntries = (midi: BasicMIDI, part: number) =>
    midi.tracks[1].events
        .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
        .flatMap((e) => MIDIUtils.analyzeSysEx(e.data))
        .flatMap((entry) =>
            entry.type === "Channel MIDI Param" &&
            entry.parameter === "keyShift" &&
            entry.part === part
                ? entry.value
                : []
        );

// A drum part on a channel whose lead has a note shift.
// Melodic part 0 (+2) leads channel 0, GS drum part 9 listens to channel 0 too.
// The drum part has no key shift for the difference, so it gets none and a warning
test("a drum part on a shifted lead's channel gets no key shift, with a warning", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([gsRx(9, 0, 0)]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, { channels: new Map([[0, { keyShift: 2 }]]) })
    );
    const shifts = keyShiftEntries(midi, 9);
    expect(shifts).toHaveLength(0);
    expect(warnings).toContainEqual(
        expect.stringMatching(
            /^Drum part 9 plays channel 0 with part 0's key shift/
        )
    );
});

// The difference goes beyond what a part takes.
// Part 0 (-12) leads channel 0, part 2 (+12) listens to it and the file shifts channel 0 by +3.
// So part 2 would need 3 + 24 = 27. It gets 24 (the part message's limit), warned
test("a key shift difference beyond 24 semitones is limited to 24, with a warning", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([
        gsRx(2, 0, 0),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 0,
                parameter: "keyShift",
                value: 3
            },
            { ticks: 50, preferredSystem: "gs" }
        )
    ]);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [0, { keyShift: -12 }],
                [2, { keyShift: 12 }]
            ])
        })
    );
    const shifts = keyShiftEntries(midi, 2);
    expect(shifts).toEqual([24]);
    expect(warnings).toContainEqual(
        expect.stringContaining("parts take -24 to 24")
    );
});

test("a key shift that isn't a whole number of semitones is refused", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.flush();
    expect(() => {
        modify(midi, { channels: new Map([[0, { keyShift: 1.5 }]]) });
    }).toThrow("must be a whole number of semitones");
});

test("a snapshot with a channel key shift of 1.5 semitones applies its whole part, as the synth plays it", () => {
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.flush();
    const synth = new SpessaSynthProcessor(44_100);
    synth.midiChannels[0].setSystemParameter("keyShift", 1.5);
    midi.modify([snapshotToModification(synth.getSnapshot())]);

    const notes = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
        .map((e) => e.data[0])
        .join(",");
    expect(notes).toBe("61");
});

// XG: part 2 listens to channel 0, where part 0 (+2) leads, so it gets -2.
// Then the file selects a drum kit on channel 0 (bank 127) and part 2 becomes a drum part.
// A drum part takes no difference, its key shift goes back to the file's (0).
// Then a melodic voice (bank 0) brings the difference back
test("a part that becomes a drum part loses the key shift difference, and gets it back as melodic", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    );
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.controllerChange(300, 1, 0, MIDIControllers.bankSelect, 127);
    midi.programChange(300, 1, 0, 0);
    midi.noteOn(400, 1, 0, 38, 100);
    midi.noteOff(500, 1, 0, 38);
    midi.controllerChange(600, 1, 0, MIDIControllers.bankSelect, 0);
    midi.programChange(600, 1, 0, 0);
    midi.noteOn(700, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    SpessaLog.setLogLevel(false, false, false);
    modify(midi, { channels: new Map([[0, { keyShift: 2 }]]) });
    const shifts = keyShiftEntries(midi, 2);
    expect(shifts).toEqual([-2, 0, -2]);
});

// A tuning unit tried in a pass opens again in the same pass.
// A controller lock does not (only for the part's earlier lock).
// In real files a lead's fine tune never gets its first place after a layered part's key shift in one pass.
// A lead's fine tune goes in at its first note, so this asks openUnit directly
test("a key shift tried in the pass opens again, a controller lock doesn't", () => {
    const opened = [
        { part: 2, unit: "keyShift" as LockUnit, tried: true },
        { part: 2, unit: "controller7" as LockUnit, tried: true }
    ];
    const ctx = {
        locks: { opened, unitOrder: [] },
        options: { channelChanges: new Map() }
    } as unknown as EditContext;
    openUnit(ctx, 2, "keyShift", undefined);
    openUnit(ctx, 2, "controller7", undefined);
    // An entry that waits already is not added twice
    openUnit(ctx, 2, "keyShift", undefined);
    const waiting = opened
        .filter((o) => !o.tried)
        .map((o) => o.unit)
        .join(",");
    expect(waiting).toBe("keyShift");
});

/**
 * The 14-bit values of the pitch wheel messages on channel 0 of track 1 up to the first note (tick 100).
 */
const pitchWheelsBeforeNote = (midi: BasicMIDI) =>
    channelEvents(midi, 0)
        .filter(
            ({ e }) =>
                (e.statusByte & 0xf0) === MIDIMessageTypes.pitchWheel &&
                e.ticks <= 100
        )
        .map(({ e }) => (e.data[1] << 7) | e.data[0]);

// XG: part 2 listens to channel 0, where part 0 leads.
// Both have a relative fine tune, and XG has no part fine tune, so both go on channel 0 at the first note.
// The lead's goes last and the channel keeps it, part 2's lock is reported unwritten at the end
test("XG: the lead's fine tune stays on the shared channel, the other part's lock is reported", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    );
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [0, { fineTune: 20 }],
                [2, { fineTune: 30 }]
            ])
        })
    );
    const tuning = tuningOf(midi, seconds);
    expect(tuning(0)).toBe("0/20");
    expect(warnings).toContainEqual(
        expect.stringMatching(/^Part 2 ends without its fineTune lock/)
    );
});

// Part 0 (the lead of channel 0) and part 2 (on channel 0 too) both lock the pitch wheel.
// The pitch wheel has no part message, so both go on channel 0 at the first note.
// The lead's goes last and the channel keeps it, part 2's lock is reported unwritten at the end
test("the lead's pitch wheel lock stays on the shared channel, the other part's lock is reported", () => {
    const midi = layeredTuneFile();
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [0, { midiParams: { pitchWheel: 1000 } }],
                [2, { midiParams: { pitchWheel: 3000 } }]
            ])
        })
    );
    const wheels = pitchWheelsBeforeNote(midi);
    expect(wheels.at(-1)).toBe(1000);
    expect(warnings).toContainEqual(
        expect.stringMatching(/^Part 2 ends without its pitchWheel lock/)
    );
});

// Only part 2 locks the pitch wheel, the lead of channel 0 (part 0) has no value of its own.
// Part 2's lock goes on channel 0 at the first note with the shared warning, and stays
test("a lock the lead has no value for goes on the shared channel with a warning", () => {
    const midi = layeredTuneFile();
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([[2, { midiParams: { pitchWheel: 3000 } }]])
        })
    );
    const wheels = pitchWheelsBeforeNote(midi);
    expect(wheels.at(-1)).toBe(3000);
    expect(warnings).not.toContainEqual(
        expect.stringContaining("ends without")
    );
    expect(warnings.length).toBeGreaterThan(0);
});

// Part 2 listens to channel 0 and locks its key shift to 5, no part has a relative tuning.
// Its first note runs before the lead's (part 0), the lock still goes in for it
test("a locked key shift of a part on another part's channel is written", () => {
    const midi = layeredTuneFile();
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([[2, { midiParams: { keyShift: 5 } }]])
        })
    );
    const shifts = keyShiftEntries(midi, 2);
    expect(shifts).toEqual([5]);
    expect(warnings).not.toContainEqual(
        expect.stringContaining("ends without")
    );
});

// The same with a relative fine tune of +150 on the lead (part 0). Part 2's key shift waits for the lead's first note.
// Then it goes in as 5 + 0 - 1 = 4, after the lead's fine tune and before the note
test("a waiting key shift goes in after the lead's first note, before the note", () => {
    const midi = layeredTuneFile();
    midi.flush();
    const seconds = midi.duration * 0.9;
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [0, { fineTune: 150 }],
                [2, { midiParams: { keyShift: 5 } }]
            ])
        })
    );
    const events = midi.tracks[1].events;
    const index = (match: (e: MIDIMessage) => boolean) =>
        events.findIndex(match);
    const entryOf = (e: MIDIMessage) =>
        e.statusByte === MIDIMessageTypes.systemExclusive
            ? MIDIUtils.analyzeSysEx(e.data)[0]
            : undefined;
    const leadTune = index((e) => {
        const entry = entryOf(e);
        return (
            entry?.type === "Channel MIDI Param" &&
            entry.parameter === "fineTune" &&
            entry.part === 0
        );
    });
    const keyShift = index((e) => {
        const entry = entryOf(e);
        return (
            entry?.type === "Channel MIDI Param" &&
            entry.parameter === "keyShift" &&
            entry.part === 2
        );
    });
    const note = index(
        (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn
    );
    const tuning = tuningOf(midi, seconds);
    expect(keyShiftEntries(midi, 2)).toEqual([4]);
    expect(leadTune).not.toBe(-1);
    expect(leadTune).toBeLessThan(keyShift);
    expect(keyShift).toBeLessThan(note);
    expect(tuning(2)).toBe("4/0");
    expect(warnings).not.toContainEqual(
        expect.stringContaining("ends without")
    );
});

// XG: part 0 (+2) leads channel 0 and part 2 listens to it. The file selects bank 126 (the SFX kit) on channel 0:
// Part 2 gets Drum Setup 2 but the drum flag stays off.
// XG devices play it as drums, so it is a drum part: no key shift difference, and the warning
test("the XG SFX kit off channel 10 is a drum part, it gets no key shift difference and the warning", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    );
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.controllerChange(300, 1, 0, MIDIControllers.bankSelect, 126);
    midi.programChange(300, 1, 0, 0);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, { channels: new Map([[0, { keyShift: 2 }]]) })
    );
    const shifts = keyShiftEntries(midi, 2);
    expect(shifts.at(-1)).toBe(0);
    expect(warnings).toContainEqual(expect.stringContaining("Drum part 2"));
});

// XG: part 9 (part 10) listens to channel 0 where part 0 (+2) leads, and the file selects bank 0 on channel 0.
// Part 10 keeps Drum Setup 1 and its drum flag.
// The program change turns the drum request into the drum bank.
// So bank 0 doesn't make it melodic without a sound bank lookup. It stays a drum part: no difference, and the warning
test("part 10 keeps its drum flag with bank 0, it gets no key shift difference and the warning", () => {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 9,
                parameter: "rxChannel",
                value: 0,
                relative: false
            },
            { ticks: 0, port: 0, preferredSystem: "xg" }
        )
    );
    midi.controllerChange(50, 1, 0, MIDIControllers.bankSelect, 0);
    midi.programChange(50, 1, 0, 0);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, { channels: new Map([[0, { keyShift: 2 }]]) })
    );
    const shifts = keyShiftEntries(midi, 9);
    expect(shifts).toHaveLength(0);
    expect(warnings).toContainEqual(expect.stringContaining("Drum part 9"));
});

// GS: a melodic patch lock on part 10, a drum part.
// The editor reads the part's drum map from the edited file, where it is still drums.
// So it writes USE FOR RHYTHM PART off before the patch and the synth plays the program
test("a melodic patch on GS part 10 turns its drums off, the synth plays the program", () => {
    const midi = newFile();
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                9,
                {
                    patch: {
                        program: 5,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: false
                    }
                }
            ]
        ])
    });
    const drumModes = sysExResults(midi)
        .flatMap(({ results }) => results)
        .flatMap((r) =>
            r.type === "Channel MIDI Param" &&
            r.part === 9 &&
            r.parameter === "drumMap"
                ? r.value
                : []
        );
    const synth = new SpessaSynthProcessor(44_100);
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    // Play past the note (about 0.5 s)
    for (let i = 0; i < 230; i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    const ch = synth.midiChannels[9];
    expect(drumModes).toEqual([0]);
    expect(ch).toMatchObject({ drumChannel: false, patch: { program: 5 } });
});

// GS: part 4 gets a drum patch with a lock on key 36, part 10 plays map 1.
// Part 4 is melodic in the edited file until its first note writes the drum patch.
// So a map 1 edit of key 36 before that stays for part 10
test("a map 1 edit before the first note of a part that gets a drum patch stays for part 10", () => {
    const midi = newFile();
    midi.tracks[0].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 36,
                parameter: "level",
                value: 88
            },
            { ticks: 0, preferredSystem: "gs" }
        )
    );
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.noteOn(960, 1, 3, 36, 100);
    midi.noteOff(1200, 1, 3, 36);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                3,
                {
                    patch: {
                        program: 0,
                        bankMSB: 0,
                        bankLSB: 0,
                        isGMGSDrum: true
                    },
                    drumParams: new Map([[36, { level: 100 }]])
                }
            ]
        ])
    });
    const mapEdits = sysExResults(midi)
        .flatMap(({ e, results }) =>
            results.map((x) => ({ ticks: e.ticks, x }))
        )
        .filter(({ x }) => x.type === "Map Drum Setup");
    expect(mapEdits).toMatchObject([{ ticks: 0 }]);
});

// GS: part 4 is cleared and the file puts it on map 2, part 10 (map 1) locks key 36.
// The edit deletes part 4's drum map message, so the edited file has it on another map than the file.
// A cleared part locks no key, so the map 2 edit of key 36 stays, and the map 1 edit goes for part 10's lock
test("a cleared part's drum map message goes, the map edits are decided by the parts left on each map", () => {
    const midi = newFile();
    midi.tracks[0].pushEvents([
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 3,
                parameter: "drumMap",
                value: 2
            },
            0
        ),
        ...[1, 2].flatMap((drumMap) =>
            MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Map Drum Setup",
                    system: "gs",
                    drumMap,
                    key: 36,
                    parameter: "level",
                    value: 88
                },
                { ticks: 960, preferredSystem: "gs" }
            )
        )
    ]);
    midi.noteOn(480, 1, 3, 36, 100);
    midi.noteOff(720, 1, 3, 36);
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    modify(midi, {
        channels: new Map<number, ChannelModification | "clear">([
            [3, "clear"],
            [9, { drumParams: new Map([[36, { level: 100 }]]) }]
        ])
    });
    const entries = sysExResults(midi).flatMap(({ results }) => results);
    const drumModes = entries.filter(
        (r) => r.type === "Channel MIDI Param" && r.parameter === "drumMap"
    );
    const maps = entries.flatMap((r) =>
        r.type === "Map Drum Setup" ? r.drumMap : []
    );
    expect(drumModes).toHaveLength(0);
    expect(maps).toEqual([2]);
});

/**
 * A GS file where part 10 and part 11 play key 38 on map 1 (part 11 through a drum patch lock), with a map 1 edit of
 * key 38's level after their first notes. Returns the warnings of the edit.
 */
function mapEditFile(changes: Map<number, ChannelModification>) {
    const midi = newFile();
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.noteOn(0, 1, 10, 38, 100);
    midi.noteOff(240, 1, 10, 38);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "level",
                value: 50
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    midi.noteOn(960, 1, 9, 38, 100);
    midi.noteOff(1200, 1, 9, 38);
    midi.noteOn(960, 1, 10, 38, 100);
    midi.noteOff(1200, 1, 10, 38);
    midi.flush();
    const warnings = warningsOf(() => modify(midi, { channels: changes }));
    return { midi, warnings };
}
const drumPatch = {
    program: 0,
    bankMSB: 0,
    bankLSB: 0,
    isGMGSDrum: true
};
/**
 * The drum level NRPNs (key and data entry) on a channel in track 1, from an event index on.
 */
function drumLevelNRPNs(midi: BasicMIDI, from: number, channel: number) {
    const found = new Array<string>();
    const events = midi.tracks[1].events;
    for (let i = from; i < events.length - 3; i++) {
        const [a, b, c, d] = events.slice(i, i + 4);
        if (
            [a, b, c, d].every((e) => e.statusByte === (0xb0 | channel)) &&
            isCC(a, MIDIControllers.nonRegisteredParameterMSB) &&
            a.data[1] === NonRegisteredParameterTypesMSB.drumLevel &&
            isCC(b, MIDIControllers.nonRegisteredParameterLSB) &&
            isCC(c, MIDIControllers.dataEntryLSB) &&
            isCC(d, MIDIControllers.dataEntryMSB)
        )
            found.push(`${b.data[1]}=${d.data[1]}@${a.ticks}`);
    }
    return found;
}

// GS: part 11 gets a drum patch (map 1) and locks key 38's level, part 10 plays map 1 without a lock.
// A map 1 edit of key 38's level after their first notes stays for part 10.
// Part 11's lock goes right after it on its own channel.
// The synth plays part 10 with the file's level and part 11 with the lock
test("a map edit that part 10 needs stays, part 11 gets its lock back right after it", () => {
    const { midi } = mapEditFile(
        new Map([
            [
                10,
                {
                    patch: drumPatch,
                    drumParams: new Map([[38, { level: 100 }]])
                }
            ]
        ])
    );
    const events = midi.tracks[1].events;
    const edit = events.findIndex(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (x) => x.type === "Map Drum Setup"
            )
    );
    const after = edit === -1 ? [] : drumLevelNRPNs(midi, edit + 1, 10);
    const synth = playStart(midi);
    const file = synth.midiChannels[9].drumParams[38].level;
    const locked = synth.midiChannels[10].drumParams[38].level;
    expect(edit).not.toBe(-1);
    expect(after[0]).toBe("38=100@480");
    expect(file).toBe(50);
    expect(locked).toBe(100);
});

test("the same with a lock on part 10 too: every part on map 1 locks key 38's level, so the map edit goes", () => {
    const { midi } = mapEditFile(
        new Map([
            [9, { drumParams: new Map([[38, { level: 90 }]]) }],
            [
                10,
                {
                    patch: drumPatch,
                    drumParams: new Map([[38, { level: 100 }]])
                }
            ]
        ])
    );
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    const synth = playStart(midi);
    expect(mapEdits).toHaveLength(0);
    expect(synth.midiChannels[9].drumParams[38].level).toBe(90);
    expect(synth.midiChannels[10].drumParams[38].level).toBe(100);
});

// Part 10 clears key 38 (and locks key 40), part 11 plays map 1 without a lock. The map edit stays for part 11.
// Part 10 has no value to get back: a warning, and nothing written after the edit
test("a map edit stays over a cleared key, with a warning and nothing written back", () => {
    const { midi, warnings } = mapEditFile(
        new Map<number, ChannelModification>([
            [
                9,
                {
                    drumParams: new Map<number, "clear" | { level: number }>([
                        [38, "clear"],
                        [40, { level: 90 }]
                    ])
                }
            ],
            [10, { patch: drumPatch }]
        ])
    );
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    const after = drumLevelNRPNs(midi, 0, 9).filter((n) => n.startsWith("38="));
    expect(mapEdits).toHaveLength(1);
    expect(after).toHaveLength(0);
    expect(
        warnings.filter((w) =>
            w.includes("Part 9 hears the file's drum setup of key 38")
        )
    ).toHaveLength(1);
});

// Parts 10 and 26 both receive channel 10 of port A (RX PORT A for part 26), both on map 1. Part 10 locks key
// 38's level, part 26 has no lock. Part 10 has no message of its own to get its lock back after a map 1 edit of key
// 38's level, so the edit can't keep both. The lock wins: the edit goes, with a warning that names part 26
test("a map edit goes when a locking part shares its channel, with a warning naming the part that loses it", () => {
    const midi = newFile();
    midi.tracks[1].pushEvents([rxPortA(25)]);
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "level",
                value: 50
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    midi.noteOn(960, 1, 9, 38, 100);
    midi.noteOff(1200, 1, 9, 38);
    midi.addTrack("port B", 1);
    midi.noteOn(0, 2, 0, 60, 100);
    midi.noteOff(240, 2, 0, 60);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [9, { drumParams: new Map([[38, { level: 100 }]]) }]
            ])
        })
    );
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    const synth = playStart(midi);
    const locked = synth.midiChannels[9].drumParams[38].level;
    expect(mapEdits).toHaveLength(0);
    expect(locked).toBe(100);
    expect(
        warnings.some(
            (w) =>
                w.includes("drum setup of key 38 on drum map 1") &&
                w.includes("parts 9 lock it") &&
                w.includes("Parts 25 lose")
        )
    ).toBe(true);
});

// Track 1 plays port A with no MIDI Port event, so it can't take a port wrap.
// It carries a map 1 edit of key 38's level after the first notes.
// Part 17 (port B, a channel of its own) gets a drum patch and locks key 38's level, part 10 has no lock.
// Part 17's lock can't go back on track 1, but the part has a channel of its own.
// So the edit stays for part 10, and part 17's lock goes in right before its next note, on its own track
test("a map edit stays when the locking part has a channel of its own, its lock goes in before its next note", () => {
    const midi = newFile();
    midi.tracks[1].events = midi.tracks[1].events.filter((e) => !isPort(e));
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.tracks[1].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "level",
                value: 50
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    );
    // Port A comes first, so the portless track 1 joins it
    midi.addTrack("port A", 0);
    midi.noteOn(0, 2, 1, 60, 100);
    midi.noteOff(240, 2, 1, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(0, 3, 0, 38, 100);
    midi.noteOff(240, 3, 0, 38);
    midi.noteOn(600, 3, 0, 38, 100);
    midi.noteOff(700, 3, 0, 38);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [
                    16,
                    {
                        patch: drumPatch,
                        drumParams: new Map([[38, { level: 100 }]])
                    }
                ]
            ])
        })
    );
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    // The lock's data entry has to come before part 17's note at 600
    const track3 = midi.tracks[3].events;
    const writeBack = track3.findIndex(
        (e, i) =>
            e.ticks > 480 &&
            isCC(e, MIDIControllers.dataEntryMSB) &&
            e.data[1] === 100 &&
            isCC(track3[i - 3], MIDIControllers.nonRegisteredParameterMSB) &&
            track3[i - 3].data[1] === NonRegisteredParameterTypesMSB.drumLevel
    );
    const note = track3.findIndex((e) => e.ticks === 600 && isNoteOn(e));
    const synth = playStart(midi);
    const file = synth.midiChannels[9].drumParams[38].level;
    const locked = synth.midiChannels[16].drumParams[38].level;
    expect(mapEdits).toHaveLength(1);
    expect(writeBack).not.toBe(-1);
    expect(writeBack).toBeLessThan(note);
    expect(file).toBe(50);
    expect(locked).toBe(100);
    expect(warnings).not.toContainEqual(
        expect.stringContaining("removes the file's drum setup")
    );
});

/**
 * A GS file where parts 10 and 11 play key 38 on map 1 (part 11 through a drum patch lock), part 10 locks key 38's
 * level and goes Rx OFF before a map 1 edit of key 38's level. With `rxBack`, part 10 receives that channel
 * (of port A) after the edit and plays key 38 once more.
 */
function rxOffMapEditFile(rxBack?: number) {
    const midi = newFile();
    const rx9 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x10, 0x02, [value]), {
            ticks
        });
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.noteOn(0, 1, 10, 38, 100);
    midi.noteOff(240, 1, 10, 38);
    midi.tracks[1].pushEvents([
        rx9(0x10, 300),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "level",
                value: 50
            },
            { ticks: 480, preferredSystem: "gs" }
        )
    ]);
    if (rxBack !== undefined) midi.tracks[1].pushEvents([rx9(rxBack, 600)]);
    midi.noteOn(650, 1, 9, 38, 100);
    midi.noteOff(700, 1, 9, 38);
    midi.noteOn(650, 1, 10, 38, 100);
    midi.noteOff(700, 1, 10, 38);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([
                [9, { drumParams: new Map([[38, { level: 100 }]]) }],
                [10, { patch: drumPatch }]
            ])
        })
    );
    const mapEdits = sysExResults(midi).filter((r) =>
        r.results.some((x) => x.type === "Map Drum Setup")
    );
    const synth = playStart(midi);
    return {
        mapEdits: mapEdits.length,
        part10: synth.midiChannels[9].drumParams[38].level,
        part11: synth.midiChannels[10].drumParams[38].level,
        warnings
    };
}

// Part 10 locks key 38's level and has Rx OFF when the map 1 edit comes. It hears nothing then.
// So the edit stays for part 11, which doesn't lock it, and no warning says the edit goes
test("a map edit stays when the only locking part has Rx OFF", () => {
    const { mapEdits, part11, warnings } = rxOffMapEditFile();
    expect(mapEdits).toBe(1);
    expect(part11).toBe(50);
    expect(warnings).not.toContainEqual(
        expect.stringContaining("removes the file's drum setup")
    );
});

// The same, and part 10 receives channel 10 again after the edit. Its lock goes in before its next note
test("a part that gets Rx back after a map edit gets its drum lock back", () => {
    const { mapEdits, part10, part11 } = rxOffMapEditFile(9);
    expect(mapEdits).toBe(1);
    expect(part10).toBe(100);
    expect(part11).toBe(50);
});

// Part 10 comes back on channel 11, which part 11 receives too.
// No message reaches it alone, so its lock is lost and the end warning says why
test("a part that comes back on a shared channel after a map edit loses its drum lock, with a warning", () => {
    const { mapEdits, part10, warnings } = rxOffMapEditFile(10);
    expect(mapEdits).toBe(1);
    expect(part10).toBe(50);
    expect(warnings).toContainEqual(
        expect.stringContaining(
            "Part 9 ends without its drum lock of key 38 (level): a map's drum setup changed it"
        )
    );
});

// Bulk dumps. A dump that holds a locked or cleared entry is written again as its kept entries.
// Each kept entry is its own message. The poly mode and the bank selects go back as part SysEx:
// CC 126/127 end held notes and GM ignores CC 0/32

// XG MULTI PART of part 1 (08 01 00, 41 bytes): the spec defaults (poly mode, bank 0) with program 0x10
const XG_MULTI_PART = [
    0x02, 0x00, 0x00, 0x10, 0x01, 0x01, 0x01, 0x00, 0x40, 0x08, 0x00, 0x50,
    0x40, 0x40, 0x40, 0x00, 0x7f, 0x7f, 0x00, 0x28, 0x00, 0x40, 0x40, 0x40,
    0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x0a, 0x00, 0x00, 0x42,
    0x40, 0x40, 0x00, 0x00, 0x00
];

// An XG MULTI PART bulk dump of part 1 (08 01 00) without F0, with its checksum and F7
function xgMultiPartDump() {
    const body = [
        XG_MULTI_PART.length >> 7,
        XG_MULTI_PART.length & 0x7f,
        0x08,
        0x01,
        0x00,
        ...XG_MULTI_PART
    ];
    const sum = body.reduce((a, b) => a + b, 0);
    return [0x43, 0x00, 0x4c, ...body, (0x80 - (sum & 0x7f)) & 0x7f, 0xf7];
}

// A GS SYSTEM/PATCH packet (48) without F0 of decoded bytes, nibblized, starting at a decoded offset
function gsPacket(offset: number, decoded: number[]) {
    const nibbleOffset = offset * 2;
    const body = [
        0x48,
        nibbleOffset >> 7,
        nibbleOffset & 0x7f,
        ...decoded.flatMap((b) => [b >> 4, b & 0xf])
    ];
    const sum = body.reduce((a, b) => a + b, 0);
    return [
        0x41,
        0x10,
        0x42,
        0x12,
        ...body,
        (0x80 - (sum & 0x7f)) & 0x7f,
        0xf7
    ];
}

// The decoded offset of the record of GS part 1 (channel 0) in the SYSTEM/PATCH block, part 2 follows it
const GS_PART_ONE = 0xb8;

// A whole GS part record (0x70 bytes): bank 0, a program, poly mode, every receive switch on
function gsPartRecord(program: number, rxChannel: number) {
    const record = new Array<number>(0x70).fill(0x40);
    record[0x00] = 0; // Bank
    record[0x01] = program;
    record[0x02] = 0xff; // Rx flags
    record[0x03] = 0xff;
    record[0x04] = rxChannel;
    record[0x05] = 0x81; // Poly, assign mode 1, no rhythm
    record[0x07] = 0x80; // Pitch offset fine, centered
    record[0x08] = 100; // Level
    record[0x0c] = 0x00; // Key range low
    record[0x0d] = 0x7f; // Key range high
    record[0x0e] = 0x00; // Chorus send
    record[0x0f] = 0x28; // Reverb send
    record[0x18] = 0x00; // Rx bank select MSB and LSB on (the bits are inverted)
    record[0x19] = 0x00; // Delay send
    record[0x26] = 0x10; // CC1 controller number
    record[0x27] = 0x11; // CC2 controller number
    record[0x2b] = 0x00; // Fine tune MSB (signed, + 0x40)
    record[0x37] = 0x00; // Fine tune LSB
    return record;
}

/**
 * A file with a reset and a dump at tick 10 on track 0 and a note on each given channel from tick 96 on track 1,
 * edited with the given channel changes.
 */
function dumpFile(
    system: "gs" | "xg",
    dump: number[],
    noteChannels: number[],
    channels: ModifyMIDIOptions["channels"]
) {
    const midi = new MIDIBuilder({ name: "dump", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, system)]);
    midi.tracks[0].pushEvents([MIDIMessage.systemExclusive(10, dump)]);
    for (const channel of noteChannels) {
        midi.noteOn(96, 1, channel, 60, 100);
        midi.noteOff(480, 1, channel, 60);
    }
    midi.flush();
    modify(midi, { channels });
    return midi;
}

/**
 * What the edit wrote at the dump's tick: its channel messages and the results of its SysEx with their system.
 */
function atDump(midi: BasicMIDI) {
    const events = midi.tracks[0].events.filter((e) => e.ticks === 10);
    return {
        events,
        channelMessages: events.filter((e) => e.statusByte < 0xf0),
        results: events
            .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
            .flatMap((e) =>
                MIDIUtils.analyzeSysEx(e.data).map((r) => ({
                    r,
                    system: e.data[0] === 0x43 ? "xg" : "gs"
                }))
            )
    };
}
const isModeChange = (e: MIDIMessage) =>
    isCC(e, MIDIControllers.polyModeOn) || isCC(e, MIDIControllers.monoModeOn);
const isBankSelect = (e: MIDIMessage) =>
    isCC(e, MIDIControllers.bankSelect) ||
    isCC(e, MIDIControllers.bankSelectLSB);
const partResult = (
    results: ReturnType<typeof atDump>["results"],
    part: number,
    type: string,
    detail?: string | number
) =>
    results.find(
        ({ r }) =>
            r.type === type &&
            "part" in r &&
            r.part === part &&
            (detail === undefined ||
                ("parameter" in r && r.parameter === detail) ||
                ("controller" in r && r.controller === detail))
    );
// The patch lock of the dump tests, program 0x20
const LOCKED_PROGRAM = {
    patch: { program: 0x20, bankMSB: 0, bankLSB: 0, isGMGSDrum: false }
};

// XG: a MULTI PART dump for part 1 with program 0x10, and the edit locks part 1's program to 0x20.
// The dump goes, its program with it, and the poly mode comes back as XG part SysEx (no CC 126/127, no CC 0).
// The synth plays part 1 with the locked program
test("XG dump with a locked program: the poly mode comes back as XG SysEx, no CC 126/127 or CC 0 from the dump", () => {
    const midi = dumpFile(
        "xg",
        xgMultiPartDump(),
        [1],
        new Map([[1, LOCKED_PROGRAM]])
    );
    const { channelMessages, results } = atDump(midi);
    const allEvents = midi.tracks[0].events;
    const oldProgram =
        allEvents.some(
            (e) =>
                (e.statusByte & 0xf0) === MIDIMessageTypes.programChange &&
                e.data[0] === 0x10
        ) || partResult(results, 1, "Program Change") !== undefined;
    const poly = partResult(results, 1, "Channel MIDI Param", "polyMode");
    const synth = playStart(midi);
    expect(oldProgram).toBe(false);
    expect(poly?.system).toBe("xg");
    expect(allEvents.filter((e) => isModeChange(e))).toHaveLength(0);
    expect(channelMessages.filter((e) => isBankSelect(e))).toHaveLength(0);
    expect(synth.midiChannels[1].patch.program).toBe(0x20);
});

// XG: the same dump with a volume lock on part 1. The bank selects stay, as XG part SysEx
test("XG dump with a locked volume: the bank selects come back as XG SysEx, no CC 0/32 or CC 126/127", () => {
    const midi = dumpFile(
        "xg",
        xgMultiPartDump(),
        [1],
        new Map([
            [1, { controllers: new Map([[MIDIControllers.mainVolume, 90]]) }]
        ])
    );
    const { results } = atDump(midi);
    const msb = partResult(
        results,
        1,
        "Controller Change",
        MIDIControllers.bankSelect
    );
    const lsb = partResult(
        results,
        1,
        "Controller Change",
        MIDIControllers.bankSelectLSB
    );
    const allEvents = midi.tracks[0].events;
    const synth = playStart(midi);
    expect(msb?.system).toBe("xg");
    expect(lsb?.system).toBe("xg");
    expect(
        allEvents.filter((e) => isBankSelect(e) || isModeChange(e))
    ).toHaveLength(0);
    expect(synth.midiChannels[1].patch.program).toBe(0x10);
    expect(
        synth.midiChannels[1].midiControllers[MIDIControllers.mainVolume] >> 7
    ).toBe(90);
});

// GS: a SYSTEM/PATCH packet that holds part 1 (channel 0) with program 0x10, and the edit locks its program to
// 0x20. The poly mode comes back as GS part SysEx, the synth plays the locked program
test("GS packet with a locked program: the poly mode comes back as GS SysEx, no CC 126/127 or CC 0 from it", () => {
    const midi = dumpFile(
        "gs",
        gsPacket(GS_PART_ONE, gsPartRecord(0x10, 0)),
        [0],
        new Map([[0, LOCKED_PROGRAM]])
    );
    const { channelMessages, results } = atDump(midi);
    const allEvents = midi.tracks[0].events;
    const oldProgram =
        allEvents.some(
            (e) =>
                (e.statusByte & 0xf0) === MIDIMessageTypes.programChange &&
                e.data[0] === 0x10
        ) || partResult(results, 0, "Program Change") !== undefined;
    const poly = partResult(results, 0, "Channel MIDI Param", "polyMode");
    const synth = playStart(midi);
    expect(oldProgram).toBe(false);
    expect(poly?.system).toBe("gs");
    expect(allEvents.filter((e) => isModeChange(e))).toHaveLength(0);
    expect(channelMessages.filter((e) => isBankSelect(e))).toHaveLength(0);
    expect(synth.midiChannels[0].patch.program).toBe(0x20);
});

// GS: a packet that holds part 1 (program 0x10) and the start of part 2 (program 0x30).
// The edit clears part 1. Part 1's entries go, part 2's stay, its bank as GS part SysEx
test("a cleared part loses its entries of a GS packet, the other part keeps its own", () => {
    const midi = dumpFile(
        "gs",
        gsPacket(GS_PART_ONE, [
            ...gsPartRecord(0x10, 0),
            ...gsPartRecord(0x30, 1).slice(0, 0x10)
        ]),
        [0, 1],
        new Map([[0, "clear"]])
    );
    const { channelMessages, results } = atDump(midi);
    const partOne = results.filter(({ r }) => "part" in r && r.part === 0);
    const bank = partResult(
        results,
        1,
        "Controller Change",
        MIDIControllers.bankSelect
    );
    const synth = playStart(midi);
    expect(partOne).toHaveLength(0);
    expect(channelMessages.map((e) => e.statusByte & 0x0f)).not.toContain(0);
    expect(bank?.system).toBe("gs");
    expect(
        channelMessages.filter((e) => isBankSelect(e) || isModeChange(e))
    ).toHaveLength(0);
    expect(synth.midiChannels[1].patch.program).toBe(0x30);
    expect(
        synth.midiChannels[1].midiControllers[MIDIControllers.mainVolume] >> 7
    ).toBe(100);
});

// A dump with nothing locked or cleared in it keeps its bytes, XG and GS
for (const system of ["xg", "gs"] as const) {
    test(`an untouched ${system.toUpperCase()} dump keeps its bytes`, () => {
        const dump =
            system === "xg"
                ? xgMultiPartDump()
                : gsPacket(GS_PART_ONE, gsPartRecord(0x10, 0));
        const midi = dumpFile(
            system,
            dump,
            [1, 3],
            new Map([
                [
                    3,
                    { controllers: new Map([[MIDIControllers.mainVolume, 90]]) }
                ]
            ])
        );
        const kept = midi.tracks[0].events.filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                e.data.length === dump.length &&
                e.data.every((b, i) => b === dump[i])
        );
        expect(kept).toMatchObject([{ ticks: 10 }]);
    });
}

// GS: a packet with the extension records of part 1 (channel 0) and part 2 (channel 1).
// Each has a tone map number and a TONE MAP-0 NUMBER.
// Part 1's patch is locked, so both of its entries go, like its bank selects.
// Part 2 keeps both, the tone map number (CC 32) as GS part SysEx
test("a locked patch removes the part's tone map entries of a GS packet, the other part keeps them", () => {
    const extension = (toneMap: number, toneMap0: number) => {
        const record = new Array<number>(0x20).fill(0);
        record[0x00] = toneMap;
        record[0x01] = toneMap0;
        record[0x03] = 0xff; // EQ on
        record[0x0f] = 0x01; // Output assign
        return record;
    };
    // The extension records start at 0x788, block 1 is part 1
    const midi = dumpFile(
        "gs",
        gsPacket(0x7_88 + 0x20, [...extension(1, 2), ...extension(2, 1)]),
        [0, 1],
        new Map([[0, LOCKED_PROGRAM]])
    );
    const { results } = atDump(midi);
    const toneMap0 = (part: number) =>
        partResult(results, part, "Channel MIDI Param", "toneMap0");
    const toneMap = (part: number) =>
        partResult(
            results,
            part,
            "Controller Change",
            MIDIControllers.bankSelectLSB
        );
    expect(toneMap0(0)).toBeUndefined();
    expect(toneMap(0)).toBeUndefined();
    expect(toneMap0(1)?.system).toBe("gs");
    expect(toneMap(1)?.system).toBe("gs");
    expect(
        atDump(midi).channelMessages.filter((e) => isBankSelect(e))
    ).toHaveLength(0);
});

// XG dump in a file the edit writes as GS (the requested system).
// The kept poly mode and bank selects of the dump follow the output, they come back as GS part SysEx
test("an XG dump in a GS output: the poly mode and the bank come back as GS part SysEx", () => {
    const midi = new MIDIBuilder({ name: "dump", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([
        MIDIUtils.reset(0, "xg"),
        MIDIMessage.systemExclusive(10, xgMultiPartDump())
    ]);
    midi.noteOn(96, 1, 1, 60, 100);
    midi.noteOff(480, 1, 1, 60);
    midi.flush();
    modify(midi, {
        midiParams: { system: "gs" },
        channels: new Map([
            [1, { controllers: new Map([[MIDIControllers.mainVolume, 90]]) }]
        ])
    });
    const { results } = atDump(midi);
    const poly = partResult(results, 1, "Channel MIDI Param", "polyMode");
    const msb = partResult(
        results,
        1,
        "Controller Change",
        MIDIControllers.bankSelect
    );
    const synth = playStart(midi);
    expect(poly?.system).toBe("gs");
    expect(msb?.system).toBe("gs");
    expect(
        midi.tracks[0].events.filter((e) => isBankSelect(e) || isModeChange(e))
    ).toHaveLength(0);
    expect(synth.midiChannels[1].patch.program).toBe(0x10);
});

// Both are received like S-YXG50
describe("XG dumps that hold only part of the MULTI PART block", () => {
    const partial = (address: number, data: number[]) => [
        0x43,
        0x00,
        0x4c,
        0x00,
        0x7f,
        0x08,
        0x01,
        address,
        ...data,
        0x00,
        0xf7
    ];
    // Bank MSB to mono/poly mode
    const midBlock = partial(0x01, [0x00, 0x00, 0x10, 0x01, 0x01]);
    // From the start of the block, with a wrong byte count and checksum
    const short = partial(0x00, [0x02, 0x00, 0x00, 0x10]);

    const isDump = (e: MIDIMessage, dump: number[]) =>
        e.statusByte === MIDIMessageTypes.systemExclusive &&
        e.data.length === dump.length &&
        e.data.every((b, i) => b === dump[i]);

    for (const [name, dump] of [
        ["one that starts at 08 01 01", midBlock],
        ["a short one", short]
    ] as const) {
        test(`${name} goes with its program when the program is locked`, () => {
            const midi = dumpFile(
                "xg",
                dump,
                [1],
                new Map([[1, LOCKED_PROGRAM]])
            );
            const { results } = atDump(midi);
            expect(partResult(results, 1, "Program Change")).toBeUndefined();
            expect(partResult(results, 1, "Controller Change")).toBeUndefined();
            expect(
                midi.tracks[0].events.filter((e) => isDump(e, dump))
            ).toHaveLength(0);
            expect(playStart(midi).midiChannels[1].patch.program).toBe(0x20);
        });

        test(`${name} keeps its bytes when nothing in it is locked`, () => {
            const midi = dumpFile(
                "xg",
                dump,
                [1, 3],
                new Map([
                    [
                        3,
                        {
                            controllers: new Map([
                                [MIDIControllers.mainVolume, 90]
                            ])
                        }
                    ]
                ])
            );
            expect(
                midi.tracks[0].events.filter((e) => isDump(e, dump))
            ).toHaveLength(1);
            expect(playStart(midi).midiChannels[1].patch.program).toBe(0x10);
        });
    }

    test("the poly mode of a dump whose program is locked comes back as XG SysEx", () => {
        const midi = dumpFile(
            "xg",
            midBlock,
            [1],
            new Map([[1, LOCKED_PROGRAM]])
        );
        const { results } = atDump(midi);
        const poly = partResult(results, 1, "Channel MIDI Param", "polyMode");
        expect(poly?.system).toBe("xg");
    });
});

// The synth resets the drum parameters of a drum part on every program change
describe("locked drum parameters and the file's program changes", () => {
    const drumFile = (channel: number, programTicks: number) => {
        const midi = newFile();
        midi.programChange(programTicks, 1, channel, 8);
        midi.noteOn(240, 1, channel, 38, 100);
        midi.noteOff(300, 1, channel, 38);
        midi.noteOn(600, 1, channel, 38, 100);
        midi.noteOff(660, 1, channel, 38);
        midi.flush();
        modify(midi, {
            channels: new Map([
                [
                    channel,
                    { drumParams: new Map([[38, { level: 20, pan: 30 }]]) }
                ]
            ])
        });
        return midi;
    };
    // The ticks of the drum parameters in a file, the level and the pan select an NRPN each
    const drumWrites = (midi: BasicMIDI) =>
        midi.tracks[1].events
            .filter((e) => isCC(e, MIDIControllers.nonRegisteredParameterMSB))
            .map((e) => e.ticks);

    test("they come back right after a program change on a drum part", () => {
        // The synth resets them only when it finds a drum preset, so this needs a sound bank with one
        const drums = SoundBankLoader.fromArrayBuffer(
            BasicSoundBank.getSampleSoundBankFile()
        );
        for (const preset of drums.presets) preset.isGMGSDrum = true;
        const midi = drumFile(9, 480);
        expect(
            playStart(midi, drums).midiChannels[9].drumParams[38]
        ).toMatchObject({ level: 20, pan: 30 });
        expect(drumWrites(midi)).toEqual([240, 240, 480, 480]);
    });

    // The part's first note writes them all
    test("a program change before the first note doesn't write them again", () => {
        expect(drumWrites(drumFile(9, 0))).toEqual([240, 240]);
    });

    test("a program change on a melodic part doesn't write them again", () => {
        expect(drumWrites(drumFile(0, 480))).toEqual([240, 240]);
    });
});
