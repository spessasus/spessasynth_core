// Assertion tests for MIDI editor bug fixes, one block per fixed bug.
// Usage: npx tsx tests/midi/midi_editor/midi_editor_fixes_test.ts
import {
    BasicMIDI,
    BasicSoundBank,
    MIDIBuilder,
    MIDIControllers,
    type MIDIController,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    NonRegisteredParameterTypesMSB,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer,
    type ChannelModification,
    type ModifyMIDIOptions,
    type UserDrumModification
} from "../../../src";
import type { MIDISystem } from "../../../src/soundbank/types";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { scanEdit } from "../../../src/midi/midi_tools/midi_editor/edit_scan";
import { parseModifications } from "../../../src/midi/midi_tools/midi_editor/edit_steps";
import { openUnit } from "../../../src/midi/midi_tools/midi_editor/write_for_part";
import type { LockUnit } from "../../../src/midi/midi_tools/midi_editor/lock_units";
import type { EditContext } from "../../../src/midi/midi_tools/midi_editor/types";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
function check(name: string, condition: boolean, detail = "") {
    if (condition) {
        console.info(`ok   ${name}`);
    } else {
        failed++;
        console.error(`FAIL ${name} ${detail}`);
    }
}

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
    return BasicMIDI.fromArrayBuffer(new Uint8Array(bytes).buffer);
}

function newFile() {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
    return midi;
}

// 1. A track switching to a port no track starts on.
// The track starts on its first port (0), so port 0 gets offset 0 and port 1 gets 16.
{
    const midi = newFile();
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.addEvent(480, 1, MIDIMessageTypes.midiPort, [1]);
    midi.noteOn(960, 1, 0, 62, 100);
    midi.noteOff(1200, 1, 0, 62);
    midi.flush();
    let error = "";
    try {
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
    } catch (error_) {
        error = String(error_);
    }
    check("1. mid-track port change does not throw", error === "", error);
    const events = midi.tracks[1].events;
    const volumeBefore = (ticks: number) => {
        const note = events.findIndex((e) => isNoteOn(e) && e.ticks === ticks);
        const previous = events[note - 1];
        return isCC(previous, MIDIControllers.mainVolume)
            ? previous.data[1]
            : undefined;
    };
    check(
        "1. each port's locked controller goes before its first note",
        volumeBefore(0) === 40 && volumeBefore(960) === 50,
        `tick 0: ${volumeBefore(0)}, tick 960: ${volumeBefore(960)}`
    );
}

// 2. The rewritten relative fine tune goes where the file's RPN was.
{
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
    check(
        "2. replacement RPN stays after the note on the same tick",
        note !== -1 && rpn > note,
        `note ${note}, rpn ${rpn}`
    );
}
{
    // The RPN group is the first thing in its track, so deleting it moves the index to -1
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
    check(
        "2. replacement RPN at the start of a track keeps its order",
        ccs.join(",") ===
            [
                MIDIControllers.registeredParameterMSB,
                MIDIControllers.registeredParameterLSB,
                MIDIControllers.dataEntryMSB,
                MIDIControllers.dataEntryLSB
            ].join(","),
        `got ${ccs.join(",")}`
    );
    const note = midi.tracks[2].events.find((e) => isNoteOn(e));
    check(
        "2. the event after it is still processed",
        note?.data[0] === 67,
        `note ${note?.data[0]}`
    );
}

// 3. A file whose only reset comes after the notes.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.tracks[0].pushEvents(MIDIUtils.reset(960, "gs"));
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
    check(
        "3. requested reverb is written before the notes",
        reverb.length === 6 && reverb.every((r) => r.e.ticks === 0),
        `${reverb.length} messages`
    );
}

// 4. A melodic channel given a GS drum patch tracks the drum map: after its first note a map 1 edit reaches it.
// Part 10 is on map 1 too and keeps the edit, part 4 gets its locked value back after it
{
    const midi = newFile();
    midi.noteOn(0, 1, 3, 38, 100);
    midi.noteOff(240, 1, 3, 38);
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "4. a map 1 drum edit of a locked parameter stays for part 10, part 4 gets its lock back",
        // The steps are half semitones on the SC-88 maps
        mapEdits.length === 1 && locked === 1 && file === 2.5,
        `${mapEdits.length} map edits, part 4 ${locked}, part 10 ${file}`
    );
}

// 5. A User Drum Set bulk dump with one locked note.
{
    const midi = newFile();
    const levels = Array.from({ length: 40 }, (_, i) => 50 + i);
    // Set 0, level (address 0x01 in the bulk dump), notes 0 to 39
    midi.tracks[0].pushEvents(MIDIUtils.gsMessage(0, 0x29, 0x01, 0, levels));
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(720, 1, 9, 36);
    midi.flush();
    modify(midi, {
        userDrumParams: new Map([[0, new Map([[38, { level: 100 }]])]])
    });
    const all = sysExResults(midi);
    check(
        "5. the bulk dump packet is gone",
        all.every((r) => r.results.length === 1)
    );
    const levelOf = (note: number) =>
        all
            .flatMap((r) => r.results)
            .filter(
                (x) =>
                    x.type === "User Drum Setup" &&
                    x.drumSet === 0 &&
                    x.midiNote === note &&
                    x.parameter === "level"
            )
            .map((x) => (x as { value: number }).value);
    check(
        "5. unlocked notes keep their level",
        levelOf(36).join(",") === "86" && levelOf(0).join(",") === "50",
        `36: ${levelOf(36).join(",")}, 0: ${levelOf(0).join(",")}`
    );
    check(
        "5. the locked note only gets the requested level",
        levelOf(38).join(",") === "100",
        `38: ${levelOf(38).join(",")}`
    );
}

// 6. An oversized bulk dump with one locked note.
{
    const midi = newFile();
    midi.tracks[0].pushEvents(
        MIDIUtils.gsMessage(
            0,
            0x29,
            0x01,
            0,
            Array.from({ length: 140 }, () => 60)
        )
    );
    midi.noteOn(480, 1, 9, 36, 100);
    midi.flush();
    let error = "";
    try {
        modify(midi, {
            userDrumParams: new Map([[0, new Map([[38, { level: 100 }]])]])
        });
    } catch (error_) {
        error = String(error_);
    }
    check(
        "6. notes above 127 in a bulk dump do not throw",
        error === "",
        error
    );
}

// 7. A locked drum map is tracked, the deleted file's one is not: the map 1 edit reaches part 3.
// Part 10 is on map 1 too and keeps the edit, part 3 gets its locked value back after it
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "7. a map 1 drum edit reaches a part locked to map 1, it gets its lock back",
        mapEdits.length === 1 && locked === 120 && file === 20,
        `${mapEdits.length} map edits, part 3 ${locked}, part 10 ${file}`
    );
}

// 8. A file without a reset, with only XG effects requested and a drum patch.
{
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
    check(
        "8. channel setup uses XG drums when an XG reset gets added",
        bank?.data[1] === 127,
        `bank MSB ${bank?.data[1]}`
    );
}

// 9. The drum channel made melodic by the file, locked to a drum kit.
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    // The locked patch owns the drum mode, so the file's drums off goes away
    // And the channel keeps its default drum map
    const drumsOff = sysExResults(midi).some((r) =>
        r.results.some(
            (x) =>
                x.type === "Channel MIDI Param" &&
                x.parameter === "drumMap" &&
                x.value === 0
        )
    );
    check("9. the drum channel stays on drums", !drumsOff);
}

// 10. A setup file: a reset and no notes.
{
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
    check(
        "10. no extra reset is added, the setup goes after the file's reset",
        resets.length === 1 && firstReverb > resetIndex,
        `${resets.length} resets, reset ${resetIndex}, reverb ${firstReverb}`
    );
}

// 11. A drum map edit counts for the channels of every port, like in the synth.
// Part 10 keeps port 0's map 1 edit, part 17 on port 1 gets its locked value back after it
{
    const midi = newFile();
    midi.addTrack("port 1", 1);
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.noteOn(0, 2, 0, 38, 100);
    midi.noteOff(240, 2, 0, 38);
    // Map 1 edit sent on port 0
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "11. port 0's map 1 edit stays for part 10, a drum lock on port 1 gets its value back",
        mapEdits.length === 1 && locked === 120 && file === 20,
        `${mapEdits.length} map edits, part 17 ${locked}, part 10 ${file}`
    );
}

// 12. A GM reset that gets replaced with an XG fallback.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gm"));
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
    check(
        "12. setups after a replaced GM reset use the fallback system",
        bank?.data[1] === 127,
        `bank MSB ${bank?.data[1]}`
    );
}

// 13. A locked patch owns the drum mode.
{
    const midi = newFile();
    midi.noteOn(0, 1, 2, 36, 100);
    midi.noteOff(240, 1, 2, 36);
    // The file turns the drums off later
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "13. the file's drum mode change is removed, only the setup's stays",
        drumMaps.length === 1 && (drumMaps[0] as { value: number }).value === 1,
        `${drumMaps.length} drum map messages`
    );
}

// 14. A file without tracks.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks.length = 0;
    let error = "";
    try {
        modify(midi, { midiParams: { system: "gs" } });
    } catch (error_) {
        error = String(error_);
    }
    check("14. a file without tracks does not throw", error === "", error);
}

// 15. A GM setup file (a GM reset and no notes) gets its GM reset replaced like a meaningful one.
// The synth ignores GS and XG setups in GM mode.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gm"));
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
    check(
        "15. the GM reset of a setup file becomes GS, followed by the reverb",
        systems.join(",") === "gs" && reverb > 0,
        `${systems.join(",")}, reverb at ${reverb}`
    );
}
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gm"));
    midi.flush();
    // The types exclude GM, this is what a JavaScript caller gets
    let error = "";
    try {
        modify(midi, {
            midiParams: { system: "gm" as "gs", volume: 0.5 }
        });
    } catch (error_) {
        error = String(error_);
    }
    check(
        "15b. GM can't be requested as the system",
        error.includes("GM can't be requested"),
        error
    );
}

// 16. patch: "clear" only removes program changes, not the drum mode.
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        '16. patch "clear" keeps the file\'s drum mode',
        drumMaps.length === 1
    );
}

// 17. A file with its own GS reset after the first note, only XG effects requested.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 3, 36, 100);
    midi.noteOff(240, 1, 3, 36);
    midi.tracks[0].pushEvents(MIDIUtils.reset(480, "gs"));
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
    check(
        "17. setups before the file's GS reset stay GS",
        firstBank?.ticks === 0 && firstBank.data[1] === 0,
        `bank MSB ${firstBank?.data[1]} at ${firstBank?.ticks}`
    );
}

// 18. Only XG effects, and the file's only reset comes after its notes.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.tracks[0].pushEvents(MIDIUtils.reset(960, "xg"));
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
    check(
        "18. the added reset is XG and the XG reverb is written",
        systems[0] === "xg" && all.some((x) => x.type === "XG Reverb Param"),
        systems.join(",")
    );
}

// 19. Only clearing user drum sets does not add a reset.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    modify(midi, { userDrumParams: new Map([[0, "clear"]]) });
    check(
        "19. no reset is added for a removal",
        sysExResults(midi).length === 0,
        `${sysExResults(midi).length} SysEx`
    );
}

// 20. Only XG effects, notes after the reset are all on a cleared channel.
{
    const midi = newFile();
    midi.noteOn(0, 1, 1, 60, 100);
    midi.noteOff(240, 1, 1, 60);
    // Move the reset after the first note, then only channel 3 plays
    midi.tracks[0].deleteEvent(midi.tracks[0].events.length - 1);
    midi.tracks[0].pushEvents(MIDIUtils.reset(480, "gs"));
    midi.noteOn(960, 1, 3, 60, 100);
    midi.noteOff(1200, 1, 3, 60);
    midi.flush();
    modify(midi, {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock,
        channels: new Map([[3, "clear"]])
    });
    const all = sysExResults(midi).flatMap((r) => r.results);
    check(
        "20. XG reverb is written when the only notes after the reset get cleared",
        all.some((x) => x.type === "XG Reverb Param")
    );
}

// 21. The flags packet and a dump for another device ID are split too.
// Every entry but the locked one stays, written with the dump's device ID.
{
    // 0x11 sets both Rx flags in the flags packet
    const values = Array.from({ length: 40 }, () => 0x11);
    for (const [name, a2, device, parameters, expected] of [
        ["the flags packet", 0x06, 0x10, ["rxNoteOff", "rxNoteOn"], 79],
        ["for another device ID", 0x01, 0x11, ["level"], 39]
    ] as const) {
        const midi = newFile();
        const dump = MIDIUtils.gsMessage(0, 0x29, a2, 0, values);
        dump.data[1] = device;
        midi.tracks[0].pushEvents(dump);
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
                    (parameters as readonly string[]).includes(x.parameter) &&
                    x.value !== 100
            );
        const lockedLeft = fromDump.filter(
            (x) =>
                x.type === "User Drum Setup" &&
                x.midiNote === 38 &&
                x.parameter !== "rxNoteOn"
        );
        check(
            `21. a bulk dump ${name} keeps all but the locked entry`,
            all.every((r) => r.results.length === 1) &&
                fromDump.length === expected &&
                lockedLeft.length === 0,
            `${fromDump.length} entries, ${lockedLeft.length} locked left`
        );
    }
}

// 22. Only XG effects on a file with a GM reset followed by notes.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gm"));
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
    check(
        "22. the GM reset becomes XG and the XG reverb is written",
        systems.join(",") === "xg" &&
            all.some((x) => x.type === "XG Reverb Param"),
        systems.join(",")
    );
}

// 23. Clearing single user drum notes does not add a reset.
{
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
    check(
        "23. no reset is added for note level removals",
        sysExResults(midi).length === 0,
        `${sysExResults(midi).length} SysEx`
    );
}

// 24. A setup file with only XG effects keeps its own reset.
{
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
    check(
        "24. no XG reset is added to a GS setup file",
        systems.join(",") === "gs",
        systems.join(",")
    );
}

// 25. A user drum change that only sets pitchFine (not a GS parameter) adds no reset.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(240, 1, 0, 60);
    midi.flush();
    modify(midi, {
        userDrumParams: new Map([[0, new Map([[36, { pitchFine: 10 }]])]])
    });
    check(
        "25. no reset is added when nothing can be written",
        sysExResults(midi).length === 0,
        `${sysExResults(midi).length} SysEx`
    );
}

// 26. A locked global parameter on a file without a reset adds one, so it is written.
{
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
    check(
        "26. a reset is added and the key shift follows it",
        reset !== -1 && keyShift > reset,
        `reset ${reset}, key shift ${keyShift}`
    );
}

// 27. Without a reset the synth stays in GS, so a cleared system writes everything for GS.
// A locked drum patch uses the GS drum part message, not the XG drum bank, even with only XG effects.
{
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
    check(
        "27. a cleared system writes a locked drum patch for GS, no XG setup",
        gsDrumPart && !xgDrumBank && !xgReverb,
        `GS drum part ${gsDrumPart}, XG drum bank ${xgDrumBank}, XG reverb ${xgReverb}`
    );
}

// 28. User Drum Set bulk dump decoding (verified on hardware), in the analyzer and the synth.
{
    // A level dump starting at key 16
    const levels = Array.from({ length: 4 }, (_, i) => 90 + i);
    const dump = MIDIUtils.gsMessage(0, 0x29, 0x01, 16, levels);
    const keys = MIDIUtils.analyzeSysEx(dump.data)
        .filter((x) => x.type === "User Drum Setup")
        .map((x) => `${x.midiNote}:${String(x.value)}`);
    check(
        "28. a dump starting at key 16 is decoded onto keys 16 and up",
        keys.join(",") === "16:90,17:91,18:92,19:93",
        keys.join(",")
    );
    // Flags: bit 0 Rx NOTE OFF, bit 4 Rx NOTE ON, bit 3 internal
    const flags = MIDIUtils.analyzeSysEx(
        MIDIUtils.gsMessage(0, 0x29, 0x06, 0, [0x19, 0x08]).data
    ).map((x) =>
        x.type === "User Drum Setup" ? `${x.parameter}=${String(x.value)}` : ""
    );
    check(
        "28. flags with the internal bit set decode both Rx flags",
        flags.join(",") ===
            "rxNoteOff=true,rxNoteOn=true,rxNoteOff=false,rxNoteOn=false",
        flags.join(",")
    );
    const name = MIDIUtils.analyzeSysEx(
        MIDIUtils.gsMessage(0, 0x29, 0x0b, 0, [
            ...Array.from("USER DRUMS  ", (c) => c.charCodeAt(0)),
            0,
            0,
            0,
            0
        ]).data
    );
    check(
        "28. the name packet is a single message, not per key",
        name.length === 1 && name[0].type === "Display Data",
        JSON.stringify(name)
    );

    // The synth decodes the same way
    const synth = new SpessaSynthProcessor(44_100);
    const changes = new Array<string>();
    synth.onEventCall = (e) => {
        if (e.type !== "userDrumSetChange") return;
        changes.push(
            `${e.data.midiNote}:${e.data.parameter}=${String(e.data.value)}`
        );
    };
    synth.systemExclusive(dump.data);
    synth.systemExclusive(MIDIUtils.gsMessage(0, 0x29, 0x06, 40, [0x09]).data);
    check(
        "28. the synth decodes the start key and the flag bits",
        changes.includes("16:level=90") &&
            changes.includes("19:level=93") &&
            !changes.includes("0:level=90") &&
            // 0x09: bit 0 set (Rx NOTE OFF on) with the internal bit 3, bit 4 clear
            changes.includes("40:rxNoteOff=true") &&
            changes.includes("40:rxNoteOn=false"),
        changes.join(",")
    );
}

// 29. XG: a part switched to drums with bank 127 uses Drum Setup 2 (verified on hardware).
// The file's later Drum Setup 2 edits for a key locked on that channel get removed.
for (const lockPatch of [false, true]) {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.controllerChange(0, 1, 1, MIDIControllers.bankSelect, 127);
    midi.programChange(0, 1, 1, 0);
    midi.noteOn(480, 1, 1, 38, 100);
    midi.noteOff(720, 1, 1, 38);
    // Drum Setup 2, key 38 pitch coarse, after the first note (where a locked patch is written)
    midi.tracks[0].pushEvents(
        MIDIMessage.systemExclusive(
            600,
            [0x43, 0x10, 0x4c, 0x31, 38, 0x00, 0x45, 0xf7]
        )
    );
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
        r.results.some((x) => x.type === "Map Drum Setup" && x.drumMap === 3)
    );
    check(
        `29. the file's Drum Setup 2 edit is removed (${lockPatch ? "locked patch" : "the file's bank 127"})`,
        setup2.length === 0,
        `${setup2.length} left`
    );
}

// 30. A locked drum map stays locked on XG, even when the file switches the part to a drum bank later.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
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
    check(
        "30. the synth keeps the locked melodic map after the file's bank 127 program change",
        synth.midiChannels[3].midiParameters.drumMap === 0,
        `map ${synth.midiChannels[3].midiParameters.drumMap}`
    );
}

// 31. A locked receive channel on the second port is written relative to the port, like the channel.
// The synth adds the port offset to the received channel, so channel 20 receiving on 20 is written as 4.
{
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
    check(
        "31. the locked receive channel is written once, relative to the port",
        rx.length === 1 &&
            rx[0].type === "Channel MIDI Param" &&
            rx[0].value === 4,
        JSON.stringify(rx)
    );
}

// 32. A GS tone number (bank select + program change) with only the bank select locked.
// The program change stays, written as a standard one.
{
    const midi = newFile();
    // Part 1 is channel 0
    midi.tracks[0].pushEvents(
        MIDIUtils.gsMessage(10, 0x40, 0x11, 0x00, [5, 33])
    );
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
    check(
        "32. the tone number keeps its program change without the locked bank select",
        program.length === 1 &&
            program[0].ticks === 10 &&
            fileBank.length === 0 &&
            sysExResults(midi).every((r) =>
                r.results.every((x) => x.type !== "Program Change")
            ),
        `${program.length} programs at ${program[0]?.ticks}, ${fileBank.length} file banks`
    );
}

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

// 33. The same on block B (channel 16), which a channel message on this track can't reach.
// The locked bank goes in before the program change, which goes back as a GS tone number from port A with part 16's bank
// In the output. That writes the bank too, so the lock comes again after it.
// No MIDI Port event, track 0 has none and stays on port A
{
    const midi = newFile();
    midi.tracks[0].pushEvents(
        MIDIUtils.gsMessage(10, 0x50, 0x11, 0x00, [5, 33])
    );
    midi.tracks[0].events = midi.tracks[0].events.filter((e) => !isPort(e));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.addTrack("port B", 1);
    midi.noteOn(480, 2, 0, 62, 100);
    midi.noteOff(720, 2, 0, 62);
    midi.flush();
    let error = "";
    try {
        modify(midi, {
            channels: new Map([
                [
                    16,
                    { controllers: new Map([[MIDIControllers.bankSelect, 8]]) }
                ]
            ])
        });
    } catch (error_) {
        error = String(error_);
    }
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
    check(
        "33. a block B tone number with a locked bank select keeps its program as a tone number from port A",
        error === "" &&
            at10 === "bank 16 8, bank 16 8 + program 16 33, bank 16 8" &&
            programs.length === 0 &&
            !midi.tracks[0].events.some((e) => isPort(e)) &&
            midi.tracks[0].port === 0 &&
            midi.getPortOffset(1) === 16,
        error ||
            `at 10: ${at10}, ${programs.length} program changes, track port ${midi.tracks[0].port}`
    );
}

// 34. A relative fine tune replaces the file's fine tune RPN with a corrected one.
// The next data entry uses the same RPN MSB, it must not get a redundant MSB restore,
// The corrected RPN already put the selection back.
{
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
    check(
        "34. no redundant RPN MSB before the data entry after a corrected fine tune",
        range > 0 && isCC(before, MIDIControllers.registeredParameterLSB),
        `before the range: CC ${before?.data[0]}`
    );
}

// 35. A GS tone number with a single data byte only sets the bank, its next byte is the checksum.
// With the bank select locked, nothing is left of it, no program change is made up from the checksum.
// The part gets program 0 with the locked bank at its first note, since the file has no program change
{
    const midi = newFile();
    midi.tracks[0].pushEvents(MIDIUtils.gsMessage(10, 0x40, 0x11, 0x00, [5]));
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
    check(
        "35. a one-byte tone number does not turn its checksum into a program change",
        programs.map((e) => `${e.data[0]}@${e.ticks}`).join(",") === "0@480",
        programs.map((e) => `${e.data[0]}@${e.ticks}`).join(",")
    );
}

// 36. A synth locked to GM counts as not locked when applying its snapshot.
// The editor can't write GM, so the file's GM reset gets the usual GS fallback instead of throwing.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gm"));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.flush();
    const synth = new SpessaSynthProcessor(44_100);
    synth.processMessage(MIDIUtils.reset(0, "gm"));
    synth.lockMIDIParameter("system", true);
    let error = "";
    try {
        midi.applySnapshot(synth.getSnapshot());
    } catch (error_) {
        error = String(error_);
    }
    const systems = sysExResults(midi)
        .flatMap((r) => r.results)
        .filter((x) => x.type === "Global MIDI Param")
        .filter((x) => x.parameter === "system")
        .map((x) => x.value);
    check(
        "36. a snapshot locked to GM applies, the GM reset gets the GS fallback",
        error === "" &&
            synth.midiParameters.system === "gm" &&
            systems.join(",") === "gs",
        error || `${synth.midiParameters.system}: ${systems.join(",")}`
    );
}

// 37. A relative fine tune on block B: the file's GS part fine tune is written again with the relative tune added,
// As a part SysEx from port A like the file's (no RPN on port B), so the channel's NRPN selection stays and the file's
// Next data entry needs no selection back.
{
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
    check(
        "37. a block B fine tune is written again as a part SysEx with the relative tune",
        at900.length === 1 &&
            fineTunes.length === 1 &&
            fineTunes[0].type === "Channel MIDI Param" &&
            fineTunes[0].part === 16 &&
            Math.round(fineTunes[0].value) === -56,
        `${at900.length} events at 900, fine tunes ${JSON.stringify(fineTunes)}`
    );
    check(
        "37. the NRPN data entry after it needs no selection back",
        data > 0 && isCC(events[data - 1], MIDIControllers.dataEntryMSB),
        `before the data entry: CC ${events[data - 1]?.data[0]}`
    );
}

// 38. Consecutive wraps for the same port join, also across ticks: one MIDI Port pair around both locks.
// Parts 32 and 33 listen to channels 0 and 1 of port A (RX PORT A) and lock random pan on, port A can't address
// Them. Part 32's lock comes back right after the file's pan on channel 0 at 10, part 33's goes in right before its
// First note at 20, both between MIDI Port events for port C. Nothing sits between them, so they share one wrap
{
    const midi = newFile();
    midi.tracks[1].pushEvents(rxPortA(32), rxPortA(33));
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
    check(
        "38. two locks for port C at two ticks share one wrap",
        summary ===
            "port 0@0, port 2@5, lock@5, port 0@5, pan@10, port 2@10, lock@10, lock@20, port 0@20",
        summary
    );
}

// 39. A block B part switched to a drum kit by an XG part program change gets its locked drum map back,
// As a part SysEx that addresses part 17 from this track like the file's message.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(
        MIDIUtils.reset(0, "xg"),
        // Part 17 (channel 16): drum kit bank, then the program change
        MIDIUtils.xgMessage(10, 0x08, 16, 0x01, [127]),
        MIDIUtils.xgMessage(20, 0x08, 16, 0x03, [0])
    );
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
    check(
        "39. the locked drum map of a block B part is written again for that part",
        relock.length === 1 &&
            relock[0].type === "Channel MIDI Param" &&
            relock[0].part === 16 &&
            relock[0].value === 2,
        JSON.stringify(relock)
    );
}

// 40. A note track without any port event can't get a port wrap.
// Its first port event would change how the file's ports get their channels.
// The kept block B program change needs none, it goes back as a tone number from the track's port A.
// The routing stays the same.
{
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
    check(
        "40. no port wrap on a note track without a port event, the program goes back as a tone number",
        !track1.some((e) => isPort(e)) &&
            programs.length === 1 &&
            programs[0].type === "Program Change" &&
            programs[0].part === 16 &&
            programs[0].value === 33 &&
            offsetsBefore.join(",") === offsetsAfter.join(","),
        `ports ${track1.filter((e) => isPort(e)).length}, ${programs.length} programs, offsets ${offsetsBefore.join(",")} -> ${offsetsAfter.join(",")}`
    );
}

// 41. Wraps with a kept event between them don't join, the event stays on the track's own port.
// Parts 32 and 33 as in 38, the locks come back right after the file's pans on channels 0 and 1 at 10 and 20
{
    const midi = newFile();
    midi.tracks[1].pushEvents(rxPortA(32), rxPortA(33));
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
    check(
        "41. an event between two wraps keeps them apart",
        summary ===
            "port 0@0, pan@10, port 2@10, lock@10, port 0@10, pan@20, port 2@20, lock@20, port 0@20",
        summary
    );
}

// 42. Format 2: with the system cleared, the setup goes on the track of the first note, not after the first track's end.
// The tracks play one after another, so a setup on track 0 at the first note's tick would make track 0 longer
// And move every later track on write
{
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
    const back = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
    check(
        "42. a format 2 setup goes on the first note's track and the timing survives a write",
        conductorEnd === 96 && noteTicks(back) === before && before === "112",
        `conductor end ${conductorEnd}, notes ${before} -> ${noteTicks(back)}`
    );
}

// 43. Format 2 with the system cleared: a velocity 0 note on doesn't count as the first note,
// The setup still goes on the track of the first sounding note
{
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
    check(
        "43. a velocity 0 note on doesn't decide where a format 2 setup goes",
        setupTrack === 1 && midi.tracks[0].events.at(-1)?.ticks === 96,
        `setup on track ${setupTrack}, track 0 ends at ${midi.tracks[0].events.at(-1)?.ticks}`
    );
}

// 30. A GS 50 reset from port C reaches nothing (the device ignores 5x from positions 2 and 3),
// So a missing reset is still added
{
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
    check(
        "30. a GS 50 reset from port C doesn't count, a reset is added to track 0",
        reset?.ticks === 0
    );
}

// 30b. A GS 50 reset from port B is a reset (the device takes 5x from positions A and B), no reset is added
{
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
    const added = midi.tracks[0].events.some(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (r) =>
                    r.type === "Global MIDI Param" && r.parameter === "system"
            )
    );
    check("30b. a GS 50 reset from port B counts, no reset is added", !added);
}

// 31. A locked Rx channel of a part in another group than the value can't be written there:
// The file's message stays and the lock reads back as the file's value
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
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
    check(
        "31. a cross-group Rx lock is not written as another channel",
        rx.length === 0,
        rx.map((r) => JSON.stringify(r)).join(" ")
    );
}

// 32. A locked Rx channel also freezes the port the part listens to (like the synth): the file's RX PORT for the
// Part is removed, so the written Rx keeps its meaning
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    check(
        "32. the RX PORT of a part with a locked Rx channel is removed",
        rxPorts.length === 0,
        rxPorts.map((r) => JSON.stringify(r)).join(" ")
    );
}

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

// 32b. A locked Rx channel on another port of the part's group is written as RX PORT, then Rx.
// GS, part 16 (B01) is locked to channel 2 of port A. The file's RX PORT for it goes, the lock goes in before the
// First message that reaches part 16, and the synth plays part 16 on channel 2
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    check(
        "32b. an Rx lock on another port of the group is written as RX PORT, then Rx",
        rx.join(", ") === "rxPort 0, rxChannel 2" &&
            synth.midiChannels[16].midiParameters.rxChannel === 2,
        `${rx.join(", ")}, synth part 16 receives ${synth.midiChannels[16].midiParameters.rxChannel}`
    );
}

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
// 44. GM2 receives NRPN, and a GM System On is replaced with GS, which receives it too:
// The drum parameters the editor writes with NRPN take effect
for (const system of ["gm2", "gm"] as const) {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, system));
    midi.noteOn(10, 1, 9, 38, 100);
    midi.noteOff(1000, 1, 9, 38);
    midi.flush();
    modify(midi, {
        channels: new Map([[9, { drumParams: new Map([[38, { level: 50 }]]) }]])
    });
    const level = playHalf(midi).midiChannels[9].drumParams[38].level;
    check(
        `44. ${system}: the drum level edit takes effect`,
        level === 50,
        `level ${level}`
    );
}

// 46. A locked patch selects its bank: in a GM span (the GM System On becomes GS) and in a GS file that sends
// Rx.BANK SELECT OFF for the part (the switch is not modeled, the message is ignored).
// A locked bank select controller gets it too
for (const [name, setup] of [
    ["gm span", [MIDIUtils.reset(0, "gm").data]],
    [
        "rx bank select off",
        [
            MIDIUtils.reset(0, "gs").data,
            new Uint8Array(MIDIUtils.gs(0x40, 0x11, 0x23, [0]))
        ]
    ]
] as const) {
    for (const viaController of [false, true]) {
        const midi = new MIDIBuilder({ name: "fixes", format: 1 });
        midi.addTrack("track 1");
        for (const data of setup) midi.systemExclusive(0, 1, [...data]);
        midi.noteOn(10, 1, 0, 60, 100);
        midi.noteOff(1000, 1, 0, 60);
        midi.flush();
        modify(midi, {
            channels: new Map([
                [
                    0,
                    viaController
                        ? {
                              controllers: new Map([
                                  [MIDIControllers.bankSelect, 8]
                              ])
                          }
                        : {
                              patch: {
                                  bankMSB: 8,
                                  bankLSB: 0,
                                  program: 25,
                                  isGMGSDrum: false
                              }
                          }
                ]
            ])
        });
        const patch = playHalf(midi).midiChannels[0].patch;
        check(
            `46. ${name}: the locked ${viaController ? "bank select controller" : "patch"} selects bank 8`,
            patch.bankMSB === 8 && (viaController || patch.program === 25),
            `${patch.bankMSB}:${patch.program}`
        );
    }
}

// 47. With GS requested, a GS exit (40 00 7F 7F, a GS reset here) becomes a real GS reset (40 00 7F 00):
// The SC-55, SC-55mkII, SC-8850 and SC-VA ignore GS exit
{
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
    check(
        "47. GS exit is replaced with a GS reset when GS is requested",
        modeSets.length === 2 && modeSets.every((v) => v === 0x00),
        modeSets.join(", ")
    );
}

// 48. A cleared system puts the setup before the first note on of the file, Rx OFF parts included.
// The editor doesn't follow Rx, so notes on a part with Rx OFF still play before the setup otherwise
{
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
    check(
        "48. the setup goes before the first note on, also a note on a part with Rx OFF",
        setupTicks.length > 0 && setupTicks.every((t) => t <= 30),
        `master volume at ${setupTicks.join(", ")}`
    );
}

// 49. The scan finds ahead of the walk the resets that get the setup: a reset followed by a note of a part
// That is not cleared before the next reset, or the last reset of a file without such notes.
// The walk writes the setup (here the master volume) right after each one, a meaningful GM reset is replaced first.
// The scan also says where a cleared system's setup goes. A missing reset is added before the scan's last pass,
// So the scan sees the file without it here and the walk checks the added one
{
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
    for (const c of cases) {
        const midi = new MIDIBuilder({ name: "scan", format: 1 });
        midi.addTrack("track 1");
        c.build(midi);
        midi.flush();
        const resets = resetsOf(midi).map(({ e }) => e);
        const scan = scanEdit(
            midi,
            parseModifications([{ ticks: 0, change: c.options }])
        );
        const scanned = resets.flatMap((e, i) =>
            scan.meaningfulResets.has(e) ? i : []
        );
        check(
            `49. ${c.name}: the scan`,
            scanned.join(",") === c.meaningful.join(",") &&
                JSON.stringify(scan.clearedSystemSetup) ===
                    JSON.stringify(c.clearedSetup),
            `meaningful ${scanned.join(",")}, ` +
                `setup ${JSON.stringify(scan.clearedSystemSetup)}`
        );

        modify(midi, c.options);
        const out = resetsOf(midi);
        const added = c.added === undefined ? undefined : out.shift();
        const walked = out.flatMap((r, i) => (isVolume(r.next) ? i : []));
        const systems = out.map((r) => systemOf(r.e));
        const volumes = midi.tracks.flatMap((t, track) =>
            t.events
                .filter((e) => isVolume(e))
                .map((e) => ({ track, ticks: e.ticks }))
        );
        check(
            `49. ${c.name}: the walk`,
            walked.join(",") === c.meaningful.join(",") &&
                systems.join(",") === c.systems.join(",") &&
                (c.added === undefined ||
                    (added !== undefined &&
                        systemOf(added.e) === c.added &&
                        isVolume(added.next))) &&
                (c.clearedSetup === undefined ||
                    JSON.stringify(volumes) ===
                        JSON.stringify([c.clearedSetup])),
            `setups after ${walked.join(",")}, systems ${systems.join(",")}, ` +
                `added ${added && systemOf(added.e)}, volumes ${JSON.stringify(volumes)}`
        );
    }
}

// 50. N/RPN locks are looked up for the parts that receive the data entry's channel.
// Part 0 moves to channel 15 and part 1 receives channel 0, so the locks of part 1 delete channel 0's NRPN data
// Entries and the same locks on part 0 leave them
for (const part of [1, 0]) {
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
        midi.controllerChange(10, 1, 0, MIDIControllers.dataEntryMSB, data);
    }
    midi.noteOn(20, 1, 0, 38, 100);
    midi.noteOff(40, 1, 0, 38);
    midi.flush();
    modify(midi, {
        channels: new Map([
            [
                part,
                {
                    controllers: new Map([[MIDIControllers.brightness, 64]]),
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
    const kept = dataEntries.includes(100) && dataEntries.includes(70);
    const deleted = !dataEntries.includes(100) && !dataEntries.includes(70);
    check(
        `50. channel 0's NRPN data entries follow the locks of the part that receives it (locks on part ${part})`,
        part === 1 ? deleted : kept,
        `data entries ${dataEntries.join(", ")}`
    );
}

// 51. A cleared system's setup on a track the walk emptied (its only event was the deleted reset)
// Goes in through the walk, so the walk doesn't handle the setup as the file's own events
{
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
    check(
        "51. the locked reverb is written on a track the walk emptied",
        reverbs.length === 1 && reverbs[0].value === 100,
        `reverb levels ${reverbs.map((r) => r.value).join(", ")}`
    );
}

// 52. The editor's state tracker follows the output: after the edit its part state equals a new tracker walked
// Over the written file. The file has a selection the editor writes back before a kept NRPN data entry
// (after the fine tune RPN at the first note), a CC 11 lock written again after CC 121, two block B program
// Changes written back as tone numbers from port A, a GM System On that becomes a GS reset,
// A locked bank select and a drum edit on a part whose Rx.NRPN the file turns off
{
    const build = () => {
        const midi = new MIDIBuilder({ name: "fixes", format: 1 });
        midi.addTrack("port A");
        midi.tracks[0].pushEvents(
            MIDIUtils.reset(0, "gm"),
            // Part 10 ignores NRPN, parts 1 and 2 of block B get a tone number each
            MIDIUtils.gsMessage(5, 0x40, 0x10, 0x0a, [0]),
            MIDIUtils.gsMessage(10, 0x50, 0x11, 0x00, [5, 33]),
            MIDIUtils.gsMessage(20, 0x50, 0x12, 0x00, [5, 34])
        );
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
    // Every field of every part
    const state = (t: MIDIStateTracker) =>
        t.parts.map((p) =>
            Object.entries(p).map(([key, v]) => `${key} ${JSON.stringify(v)}`)
        );
    // The same with a requested or cleared system and with an XG GM replacement
    for (const [name, options] of [
        ["no system", {}],
        ["gs requested", { midiParams: { system: "gs" } }],
        ["xg requested", { midiParams: { system: "xg" } }],
        ["system cleared", { midiParams: { system: "clear" } }],
        ["xg fallback", { fallbackReset: "xg" }]
    ] as const) {
        const midi = build();
        let tracker: MIDIStateTracker | undefined;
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
            reportTracker: (t) => (tracker = t)
        });
        const output = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
        const fresh = new MIDIStateTracker(output);
        output.iterate((e, track) => fresh.process(e, track));
        const editorState = tracker ? state(tracker) : [];
        const outputState = state(fresh);
        const differs = outputState.findIndex(
            (fields, i) => fields.join(",") !== editorState[i]?.join(",")
        );
        const fieldDiff =
            differs === -1
                ? "nothing"
                : outputState[differs]
                      .filter((f, i) => f !== editorState[differs]?.[i])
                      .map((f) => f.split(" ", 1)[0])
                      .join(", ");
        check(
            `52. ${name}: the editor's tracker part state equals a tracker over the output`,
            tracker !== undefined &&
                editorState.length === outputState.length &&
                differs === -1 &&
                tracker.system === fresh.system,
            tracker === undefined
                ? "no tracker"
                : `system ${tracker.system}/${fresh.system}, part ${differs} differs in ${fieldDiff}`
        );
        if (name !== "no system") continue;
        // The file covers what the check is about: what the output has, no wrap on track 0
        const wraps = withPorts(midi)
            .filter(({ e }) => isPort(e))
            .map(({ e }) => `${e.data[0]}@${e.ticks}`)
            .join(" ");
        check(
            "52. the output has the bank lock, the relock, the GS reset and no port wrap",
            fresh.parts[2].controllers[MIDIControllers.bankSelect] >> 7 === 3 &&
                fresh.parts[1].controllers[MIDIControllers.expression] >> 7 ===
                    90 &&
                fresh.parts[16].patch.program === 33 &&
                fresh.parts[17].patch.program === 34 &&
                fresh.system === "gs" &&
                wraps === "0@0",
            `wraps ${wraps}, system ${fresh.system}`
        );
    }
}

// 53. Parts that receive one channel keep their own selections. Part 9 selects the drum level NRPN (MSB 26)
// On its channel, then Rx moves it to channel 3 where part 3 has NRPN MSB 20. The file selects the LSB only on
// Channel 3 and has two kept data entries. The part that reads them is part 3, which the edit leaves alone,
// So nothing is written. Writing MSB 20 would change what part 9 reads, a message can't give layered parts
// Different values. Both with an unrelated edit and with a cleared drum edit that deletes part 9's selection
for (const [name, change] of [
    ["an unrelated edit", [0, { keyShift: 1 }]],
    ["a cleared drum edit on the moved part", [9, { drumParams: "clear" }]]
] as const) {
    const midi = new MIDIBuilder({ name: "layer", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents(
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
    );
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
            (e) => e.ticks >= 55 && (e.statusByte & 0xf) === 3 && isCC(e, nrpn)
        );
    check(
        `53. ${name}: no selection is written for layered parts`,
        msbs.length === 0,
        `${msbs.length} NRPN MSB writes on channel 3`
    );
}

// 54. The restore follows the Rx of the edited file. A locked Rx moves part 0 to channel 5, so no part reads the
// Data entries on channel 0 in the output and they need no selection (part 0 holds channel 5's selection there)
{
    const midi = new MIDIBuilder({ name: "rx lock", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    check(
        "54. no selection is written for data entries nothing receives",
        msbs.length === 0,
        `${msbs.length} NRPN MSB writes on channel 0`
    );
}

// 55. Clearing a selection controller throws, the editor never writes it back or deletes it
{
    const midi = new MIDIBuilder({ name: "cleared cc", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    let error = "";
    try {
        modify(midi, {
            channels: new Map<number, ChannelModification>([
                [0, { controllers: new Map([[nrpn, "clear"]]) }]
            ])
        });
    } catch (error_) {
        error = String(error_);
    }
    check(
        "55. clearing a selection controller throws",
        error.includes("Controller 99 (NRPN MSB)"),
        error || "no error"
    );
}

// 56. Locked Rx moves part 0 to channel 5 and part 3 to channel 0. Both locks go in before the first message on
// Channel 0, so part 3 reads channel 0's selection (NRPN MSB 1) in the output like in the file (the file followed
// With the same locks) and the data entries need no selection written again
{
    const nrpn = MIDIControllers.nonRegisteredParameterMSB;
    const nrpnLSB = MIDIControllers.nonRegisteredParameterLSB;
    const midi = new MIDIBuilder({ name: "swap", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    check(
        "56. the Rx locks go in before channel 0's selection, part 3 reads it without a restore",
        msbs.length === 0 && part3MSB === 1 && part3Rx === 0,
        `NRPN MSB writes on channel 0: ${msbs.map((e) => e.data[1]).join(", ")}, part 3 MSB ${part3MSB} Rx ${part3Rx}`
    );
}

// 57. The options clear part 3's Rx channel and the file moves part 3 to channel 7: part 3 stays on channel 3,
// So the selections of channel 7 are never written on channel 3
{
    const nrpn = MIDIControllers.nonRegisteredParameterMSB;
    const nrpnLSB = MIDIControllers.nonRegisteredParameterLSB;
    const midi = new MIDIBuilder({ name: "rx clear", format: 1 });
    midi.addTrack("port A");
    midi.tracks[0].pushEvents(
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
    );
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
    check(
        "57. no selection of another channel is written on the channel",
        msbs.every((e) => e.data[1] === 20),
        `NRPN MSB writes on channel 3: ${msbs.map((e) => e.data[1]).join(", ")}`
    );
}

/**
 * Plays an edited file in a synth without a sound bank up to a time, written and read back first.
 */
function playTo(midi: BasicMIDI, seconds: number) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([BasicMIDI.fromArrayBuffer(midi.writeMIDI())]);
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

// 58. A lock that can't be written at the part's first note is tried again.
// Part 16 listens to channel 0 (RX PORT A) for a while, then goes back to port B where its first note plays,
// So its pitch bend range lock lands there.
{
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
    midi.tracks[1].pushEvents(rxPort(0, 0));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.tracks[1].pushEvents(rxPort(1, 300));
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
    check(
        "58. part 16 ends with its locked pitch bend range",
        range === 7,
        `range ${range}`
    );
}

// 59. Reset All Controllers on a channel two parts receive: part 0 locks expression to 77 and part 16 listens to
// Channel 0 through RX PORT. Expression has no part SysEx and a lock written again after the file's event never
// Goes on a channel other parts share, so part 16 keeps the reset the file gave it.
// Part 0 loses its lock there, the editor warns about it at the end
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 16,
                parameter: "rxPort",
                value: 0
            },
            0
        )
    );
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
    check(
        "59. the part that shares the channel keeps the file's reset",
        expression === 127,
        `part 16 expression ${expression}`
    );
}

// 60. A lock written again after the file's event that can't be placed there is tried again later.
// Part 32 (port C, which the file doesn't name) listens to channel 0 through RX PORT and has a relative fine tune.
// The file's fine tune on channel 0 reaches parts 0 and 32 while both receive it, so the lock waits.
// Part 0 then stops receiving (Rx OFF) and part 32's lock goes in before the next note on channel 0.
// The tune is worked out from the fine tune the file gave channel 32, the file's fine tune that reaches the part
// Through Rx is not followed yet
{
    const midi = newFile();
    const rx0 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents(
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
    );
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "60. the fine tune lock of part 32 goes in before its next note",
        note !== -1 && tune.length === 1,
        `${tune.length} fine tune selections`
    );
}

// 61. A locked patch is written whole: part 0 doesn't receive anything at its first note (Rx OFF),
// GS has no program change SysEx, so the bank selects and the program change wait together
// And go in before the next note that reaches the part
{
    const midi = newFile();
    const rx0 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents(rx0(0x10, 0));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents(rx0(0x00, 1000));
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
    check(
        "61. the locked patch goes in whole once the part receives the channel",
        banks.length === 1 &&
            programs.length === 1 &&
            banks[0].e.ticks === 1200 &&
            programs[0].index > banks[0].index &&
            patch.bankMSB === 8 &&
            patch.program === 5,
        `banks at ${banks.map(({ e }) => e.ticks).join(",")}, programs at ${programs.map(({ e }) => e.ticks).join(",")}, ` +
            `synth bank ${patch.bankMSB} program ${patch.program}`
    );
}

// 62. Drum locks wait the same way: part 9 doesn't receive anything at its first note (Rx OFF) and drum setups
// Have only NRPN, so the level goes in before the next note that reaches the part
{
    const midi = newFile();
    const rx9 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x10, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents(rx9(0x10, 0));
    midi.noteOn(480, 1, 9, 36, 100);
    midi.noteOff(600, 1, 9, 36);
    midi.tracks[1].pushEvents(rx9(0x09, 1000));
    midi.noteOn(1200, 1, 9, 36, 100);
    midi.noteOff(96 * 40, 1, 9, 36);
    midi.flush();
    modify(midi, {
        channels: new Map([[9, { drumParams: new Map([[36, { level: 20 }]]) }]])
    });
    const nrpn = channelEvents(midi, 9).filter(({ e }) =>
        isCC(e, MIDIControllers.nonRegisteredParameterMSB)
    );
    check(
        "62. the drum level lock goes in once the part receives the channel",
        nrpn.length === 1 && nrpn[0].e.ticks === 1200,
        `NRPN selections at ${nrpn.map(({ e }) => e.ticks).join(",")}`
    );
}

// 63. Reset All Controllers resets locked parameters, they are written again right after it, once
{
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
    check(
        "63. the pitch wheel, pressure and expression locks come back right after the reset, once",
        reset !== -1 &&
            after === expected &&
            events[reset + 1].index === events[reset].index + 1 &&
            expression.length === 1 &&
            expression[0].e.data[1] === 80,
        `after the reset: ${after}`
    );
}

// 64. An XG program change on a drum bank switches the part to drums, a locked drum map comes back right after it, once
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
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
    check(
        "64. the locked drum map comes back right after the program change, once",
        program !== -1 && maps.length === 1 && maps[0].index === program + 1,
        `${maps.length} drum map writes, at ${maps.map(({ index }) => index).join(",")}, program at ${program}`
    );
}

// 65. A GS tone number (bank select and program change) for a part that locks its bank select:
// The file's bank goes, the program change stays with the locked bank select right before it, which is not written again
// After it (the tone number writes no bank select in the edited file). The first note writes every lock
{
    const midi = newFile();
    midi.tracks[0].pushEvents(
        MIDIUtils.gsMessage(10, 0x40, 0x11, 0x00, [5, 33])
    );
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
    check(
        "65. the locked bank select is written before the program change and at the first note",
        banks.map((e) => `${e.data[1]}@${e.ticks}`).join(",") === "8@10,8@480",
        `banks ${banks.map((e) => `${e.data[1]}@${e.ticks}`).join(",")}`
    );
}

// 66. A lock written before an event reaches the output tracker at once. Part 32's fine tune waits while part 0
// Shares channel 0 with it. The file selects the pitch bend range RPN while both receive the channel, part 0 goes
// Rx OFF, then the file's data entry comes. The fine tune RPN goes in right before the data entry,
// So the file's selection has to be written again after it and the data entry still sets the pitch bend range
{
    const midi = newFile();
    const rx0 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [value]), {
            ticks
        });
    midi.tracks[1].pushEvents(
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
    );
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents(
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
    );
    midi.controllerChange(800, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    midi.controllerChange(800, 1, 0, MIDIControllers.registeredParameterLSB, 0);
    midi.tracks[1].pushEvents(rx0(0x10, 900));
    midi.controllerChange(950, 1, 0, MIDIControllers.dataEntryMSB, 5);
    midi.noteOn(1200, 1, 0, 62, 100);
    midi.noteOff(96 * 40, 1, 0, 62);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[32, { fineTune: 30 }]]) });
    const range = playTo(midi, seconds).midiChannels[32].midiParameters
        .pitchWheelRange;
    check(
        "66. the file's data entry after a lock still sets the pitch bend range",
        range === 5,
        `range ${range}`
    );
}

// 67. A locked patch goes in whole or not at all. Part 2 receives channel 0 with part 0 and locks a drum patch with
// Bank LSB 1, which GS can only write as channel messages. At its first note they go on channel 0 (a lock without a
// Part SysEx), the file's later program change on channel 0 can't be undone for part 2 alone.
// The drum mode is not written again without the patch it belongs to
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x13, 0x02, [0x00]), {
            ticks: 0
        })
    );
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
    check(
        "67. no drum mode without its patch",
        drumModes.join(",") === "200",
        `drum mode messages at ${drumModes.join(",")}`
    );
}

// 68. A bank select changes nothing until the next program change, so a locked patch comes back after the
// File's program change and not after its bank select. XG, part 16 receives channel 0 with part 0 (Rcv CHANNEL)
// And locks its patch, part 0 keeps the file's bank and program
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "68. the locked patch comes back once, after the file's program change",
        programs.join(",") === "50,200" &&
            synth.midiChannels[16].patch.program === 24 &&
            synth.midiChannels[0].patch.program === 5,
        `part 16 programs at ${programs.join(",")}, parts 0 and 16 play ${synth.midiChannels[0].patch.program} ` +
            `and ${synth.midiChannels[16].patch.program}`
    );
}

// 69. A relative fine tune adds to the part's own fine tune in the file. XG, part 0 receives nothing (Rcv CHANNEL
// Off) while part 5 plays channel 0 and gets the file's fine tunes as they are. Once part 0 receives channel 0
// Again, its first note writes its tune: 150 cents on top of 0 (it never received the file's tunes), so one semitone
// In the notes and 50 cents
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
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
    midi.tracks[1].pushEvents(rx(0, -1, 0), rx(5, 0, 0), ...fineTune(30, 100));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents(
        ...fineTune(20, 700),
        rx(0, 0, 800),
        rx(5, 5, 800)
    );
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
    check(
        "69. part 0's relative fine tune goes on its own file tune, part 5 keeps the file's",
        keys.join(",") === "60@480,61@1200" && tunes.join(",") === "30,20,50",
        `notes ${keys.join(",")}, tunes ${tunes.join(",")}`
    );
}

// 70. Open locks are tried again before the events that reach the part in the output. Part 3 locks Rx to channel 5
// And its pitch wheel, both go in at its first note (the pitch wheel on channel 3, then the Rx lock).
// Reset All Controllers on channel 5 resets the pitch wheel of both parts, the lock can't come back on the shared
// Channel. The file then moves part 5 to channel 6, so the notes on channel 5 reach part 3 alone in the output
// And no part in the file. The lock goes in before the next one
{
    const midi = newFile();
    midi.noteOn(100, 1, 3, 60, 100);
    midi.noteOff(150, 1, 3, 60);
    midi.controllerChange(200, 1, 5, MIDIControllers.resetAllControllers, 0);
    midi.tracks[1].pushEvents(
        MIDIUtils.gsMessage(300, 0x40, 0x16, 0x02, [0x06])
    );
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
    check(
        "70. the pitch wheel lock comes back before a note that only reaches the part in the output",
        pitchWheel === 1000,
        `part 3 pitch wheel ${pitchWheel}`
    );
}

// 71. A lock that can't be written again is tried again apart from the part's other open locks.
// Part 32 listens to channel 0 (RX PORT A) with part 0 and locks its volume and patch.
// The file's volume on channel 0 reaches both parts on track 1, which has no MIDI Port event and notes,
// So it can't wrap a message for port C and port A can't address part 32: the volume lock waits.
// On track 2 a GS tone number for part 0 loses its bank select (part 0 locks it), the program change goes back as a
// Channel message that part 32 also receives. GS has no program change SysEx, so the patch lock waits too.
// Track 2 can wrap, the volume lock goes in on port C before the next note there
{
    const midi = newFile();
    const track1 = midi.tracks[1];
    track1.deleteEvent(track1.events.findIndex((e) => isPort(e)));
    track1.pushEvents(
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            0
        )
    );
    midi.controllerChange(100, 1, 0, MIDIControllers.mainVolume, 40);
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(500, 1, 0, 60);
    midi.addTrack("port A", 0);
    midi.tracks[2].pushEvents(
        MIDIUtils.gsMessage(200, 0x40, 0x11, 0x00, [8, 5])
    );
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
    check(
        "71. the volume lock goes in while the patch lock still waits",
        volume === 90,
        `part 32 volume ${volume}`
    );
}

// 72. A fine tune unit that waits keeps the file's fine tune whole, -100 cents too (see 69).
// The key shift has none of the tune's semitones while the unit waits
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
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
    midi.tracks[1].pushEvents(rx(0, -1), rx(5, 0));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(600, 1, 0, 60);
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "72. a waiting fine tune unit keeps the file's -100 cents",
        tune === -100,
        `part 5 fine tune ${tune}`
    );
}

// 73. A lock with only a part SysEx is wrapped onto a port that addresses the part, also when the part has a channel
// Of its own on another port. Part 32 listens to channel 0 with part 0 (RX PORT A) and locks random pan on.
// The file's pan on channel 0 stays for part 0 and turns it off, port A can't address part 32, so the lock comes back
// Right after the pan as a part pan SysEx between MIDI Port events for port C
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        gsPartMessage(
            {
                type: "Channel MIDI Param",
                part: 32,
                parameter: "rxPort",
                value: 0
            },
            0
        )
    );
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
    check(
        "73. the random pan lock comes back right after the pan, wrapped for port C",
        randomPan,
        `part 32 random pan ${randomPan}`
    );
}

/**
 * RX PORT A for part 16 at tick 0, so it listens to channel 0 with part 0.
 */
const rxPortA16 = () => rxPortA(16);

// 74. Part 16 listens to channel 0 (RX PORT A) and locks its fine tune to 30. The file's fine tune on channel 0 is
// Written again with part 0's relative fine tune added. That copy reaches part 16 too, so part 16's lock comes back
// Right after it
{
    const midi = newFile();
    midi.tracks[1].pushEvents(rxPortA16());
    midi.noteOn(100, 1, 0, 60, 100);
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "74. part 16 keeps its fine tune lock after part 0's corrected fine tune",
        tune === 30,
        `part 16 fine tune ${tune}`
    );
}

// 75. A patch lock of a part that shares its channel goes in as a GS tone number. Part 16 listens to channel 0
// (RX PORT A) and locks a patch, the note on port B doesn't reach it, so the patch goes in right before its first
// Note on channel 0 as a part SysEx. The file's GS tone number for part 0 loses its bank select (part 0 locks it) and
// Its program goes back as a tone number for part 0 alone. Part 0 keeps the file's program
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
        rxPortA16(),
        MIDIUtils.gsMessage(200, 0x40, 0x11, 0x00, [8, 5])
    );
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
    check(
        "75. part 0 keeps the file's program, part 16's patch doesn't go on channel 0",
        program === 5,
        `part 0 program ${program}`
    );
}

// 76. A lock that can't be written again is not tried again until the routing or the track changed.
// Part 16 listens to channel 0 (RX PORT A) and locks its pitch wheel. Track 1 has notes and no MIDI Port event, so
// Nothing on it reaches part 16 alone, and each of the 20 000 pitch bends on channel 0 writes the pitch wheel again
{
    const midi = newFile();
    const track1 = midi.tracks[1];
    track1.deleteEvent(track1.events.findIndex((e) => isPort(e)));
    track1.pushEvents(rxPortA16());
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
    const start = performance.now();
    modify(midi, {
        channels: new Map([[16, { midiParams: { pitchWheel: 1000 } }]])
    });
    const time = performance.now() - start;
    // About 30 ms when the failed tries are skipped, seconds when each one runs again
    check(
        "76. 20 000 write backs that can't be placed stay fast",
        time < 1000,
        `${Math.round(time)} ms`
    );
}

// 78. A cleared fine tune makes the file's tune count as 0 for the relative one. Channel 0 has the file's fine tune
// +40 before its first note and +90 between its notes, both deleted by the edit. Part 0 plays 20 cents, and the
// Second note stays unshifted
{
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
    midi.tracks[1].pushEvents(...fineTune(40, 10));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(150, 1, 0, 60);
    midi.tracks[1].pushEvents(...fineTune(90, 200));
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
    check(
        "78. a cleared fine tune adds the relative one to 0",
        tune === 20 && keys.join(",") === "60,60",
        `part 0 fine tune ${tune}, notes ${keys.join(",")}`
    );
}

// 79. A lock written again opens the part's later locks that its messages overwrote. Part 2 locks a drum kit and
// Drum map 2, its first note on channel 2 writes both. Then the file moves part 2 to channel 0 (part 0 Rx OFF) and
// Sends a program change there. The patch comes back right after it, its drum mode message sets drum map 1,
// So the drum map lock comes back after it
{
    const midi = newFile();
    // Part 0 Rx OFF
    midi.tracks[1].pushEvents(MIDIUtils.gsMessage(0, 0x40, 0x11, 0x02, [0x10]));
    midi.noteOn(100, 1, 2, 60, 100);
    midi.noteOff(150, 1, 2, 60);
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "79. the drum map lock comes back after the patch lock it was overwritten by",
        drumMap === 2,
        `part 2 drum map ${drumMap}`
    );
}

// 80. Locks opened by the writes before an event go in before it too, so the event plays with them.
// XG, part 3 listens to channel 0 and locks a drum kit, part 0 locks program 82. Part 0's first note writes its
// Patch on channel 0, which part 3 hears too. Part 3's patch comes back as part SysEx before the note, not after it
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "80. part 3's patch lock goes in before the note that part 0's first note locks reach it with",
        program !== -1 && program < note,
        `part 3 program at ${program}, note at ${note}`
    );
}

// 81. The Rx lock goes in after the part's other locks at its first note, whatever the key order of the options.
// Part 3 locks Rx to channel 5 and its pitch wheel, its first note is the first message on channel 5. The pitch wheel
// Goes on channel 3 before the Rx lock, so part 5 keeps its own and both key orders write the same file
{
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
    check(
        "81. the Rx lock goes in last, so the other locks don't reach the parts of the new channel",
        same && part3 === 1000 && part5 !== 1000,
        `same file ${same}, part 3 pitch wheel ${part3}, part 5 pitch wheel ${part5}`
    );
}

// 82. Parts that receive one channel play its notes with the lead part's shift, the others get the difference as
// Their key shift. Part 0 has a relative fine tune of +150 cents and locks Rx to channel 2, so it plays channel 2
// With part 2, the lead there (the channel's own part). The notes stay, part 0 gets a key shift of +1 and a fine
// Tune of +50. Part 5's Rx change later changes the routing again, part 0 keeps its key shift and nothing warns
{
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(150, 1, 0, 60);
    midi.noteOn(200, 1, 2, 62, 100);
    midi.noteOff(250, 1, 2, 62);
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "82. the part that plays another part's channel gets the difference as its key shift, no warning",
        notes === "62,64" &&
            parameter(0).keyShift === 1 &&
            Math.round(parameter(0).fineTune) === 50 &&
            parameter(2).keyShift === 0 &&
            Math.round(parameter(2).fineTune) === 0 &&
            warnings.every((w) => !w.includes("semitones")),
        `notes ${notes}, part 0 ${parameter(0).keyShift}/${parameter(0).fineTune}, ` +
            `part 2 ${parameter(2).keyShift}/${parameter(2).fineTune}, warnings ${warnings.join(" | ")}`
    );
}

// 83. Controllers that select banks, write parameters or are channel mode messages can't be locked or cleared.
// A normal controller still works, and a snapshot with such a locked controller applies without writing it.
{
    const blocked = [
        6, 38, 96, 97, 98, 99, 100, 101, 120, 121, 122, 123, 124, 125, 126, 127
    ];
    const throwsFor = (cc: number, value: number | "clear") => {
        const midi = newFile();
        midi.noteOn(480, 1, 0, 60, 100);
        midi.noteOff(720, 1, 0, 60);
        midi.flush();
        try {
            modify(midi, {
                channels: new Map([
                    [
                        0,
                        {
                            controllers: new Map([
                                [cc as MIDIController, value]
                            ])
                        }
                    ]
                ])
            });
        } catch (error) {
            return error instanceof Error && error.message.includes(`${cc} (`);
        }
        return false;
    };
    const failures = blocked.filter(
        (cc) => !throwsFor(cc, 5) || !throwsFor(cc, "clear")
    );
    let normalError = "";
    const normal = newFile();
    normal.noteOn(480, 1, 0, 60, 100);
    normal.noteOff(720, 1, 0, 60);
    normal.flush();
    try {
        modify(normal, {
            channels: new Map([
                [
                    0,
                    {
                        controllers: new Map([[MIDIControllers.mainVolume, 90]])
                    }
                ]
            ])
        });
    } catch (error) {
        normalError = String(error);
    }
    const volume = normal.tracks.flatMap((t) =>
        t.events.filter((e) => isCC(e, MIDIControllers.mainVolume))
    );
    check(
        "83. a blocked controller throws for a lock and a clear, a normal one still works",
        failures.length === 0 &&
            normalError === "" &&
            volume.some((e) => e.data[1] === 90),
        `no throw for ${failures.join(",")} ${normalError}`
    );

    const applyLocked = (
        cc: MIDIController,
        setup?: (m: MIDIBuilder) => void
    ) => {
        const midi = newFile();
        setup?.(midi);
        midi.noteOn(480, 1, 0, 60, 100);
        midi.noteOff(720, 1, 0, 60);
        midi.flush();
        const synth = new SpessaSynthProcessor(44_100);
        synth.midiChannels[0].controllerChange(cc, 0);
        synth.midiChannels[0].lockController(cc, true);
        const warnings = new Array<string>();
        const warn = SpessaLog.logFunctions.warn;
        SpessaLog.logFunctions.warn = (...message: unknown[]) => {
            warnings.push(message.join(" "));
        };
        SpessaLog.setLogLevel(false, true, false);
        let error = "";
        try {
            midi.applySnapshot(synth.getSnapshot());
        } catch (error_) {
            error = String(error_);
        }
        SpessaLog.logFunctions.warn = warn;
        SpessaLog.setLogLevel(false, false, false);
        return { midi, warnings, error };
    };
    const dataEntry = applyLocked(MIDIControllers.dataEntryMSB);
    const writtenData = dataEntry.midi.tracks.flatMap((t) =>
        t.events.filter((e) => isCC(e, MIDIControllers.dataEntryMSB))
    );
    check(
        "83. a snapshot with a locked CC 6 applies, writes none and warns",
        dataEntry.error === "" &&
            writtenData.length === 0 &&
            dataEntry.warnings.some((w) => w.includes("Channel 0")),
        `${dataEntry.error} ${writtenData.length} written, ${dataEntry.warnings.length} warnings`
    );
    // A locked CC 126 warns and is skipped, the file's mode messages stay as they are
    const mono = applyLocked(MIDIControllers.monoModeOn, (m) => {
        m.controllerChange(100, 1, 0, MIDIControllers.polyModeOn, 0);
    });
    const modes = mono.midi.tracks
        .flatMap((t) => t.events)
        .filter(
            (e) =>
                isCC(e, MIDIControllers.polyModeOn) ||
                isCC(e, MIDIControllers.monoModeOn)
        );
    check(
        "83. a snapshot with a locked CC 126 warns and leaves the file's mode messages",
        mono.error === "" &&
            mono.warnings.some((w) => w.includes("Channel 0")) &&
            modes.length === 1 &&
            modes.filter((e) => e.ticks === 100).length === 1,
        `${mono.error} ${modes.length} mode messages, ${mono.warnings.length} warnings`
    );

    // A cleared poly mode removes the file's CC 126 and 127
    const cleared = newFile();
    cleared.noteOn(90, 1, 0, 62, 100);
    cleared.controllerChange(100, 1, 0, MIDIControllers.polyModeOn, 0);
    cleared.controllerChange(110, 1, 0, MIDIControllers.monoModeOn, 0);
    cleared.noteOff(115, 1, 0, 62);
    cleared.noteOn(480, 1, 0, 60, 100);
    cleared.noteOff(720, 1, 0, 60);
    cleared.flush();
    modify(cleared, {
        channels: new Map<number, ChannelModification>([
            [0, { midiParams: { polyMode: "clear" } }]
        ])
    });
    const left = cleared.tracks.flatMap((t) =>
        t.events.filter(
            (e) =>
                (isCC(e, MIDIControllers.polyModeOn) ||
                    isCC(e, MIDIControllers.monoModeOn)) &&
                e.ticks >= 100
        )
    );
    const notesOff = cleared.tracks.flatMap((t) =>
        t.events.filter(
            (e) =>
                isCC(e, MIDIControllers.allNotesOff) &&
                (e.statusByte & 0xf) === 0 &&
                e.ticks >= 100 &&
                e.ticks <= 110
        )
    );
    check(
        "83. a cleared poly mode removes the file's CC 126 and 127 and leaves an all notes off at their ticks",
        left.length === 0 &&
            notesOff.map((e) => e.ticks).join(",") === "100,110",
        `${left.length} mode messages left, all notes off at ${notesOff.map((e) => e.ticks).join(",")}`
    );
}

/**
 * A tracker walked over the written file, it tells what each part receives and holds at the end.
 */
function outputTracker(midi: BasicMIDI) {
    const output = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
    const tracker = new MIDIStateTracker(output);
    output.iterate((e, track) => tracker.process(e, track));
    return tracker;
}

// 84. A receive channel lock routes the part's other locks. Part 2 is locked to channel 0 and locks its volume.
// With a message on channel 0 before the first note, the Rx lock goes in before that message, so at the note part 2
// Shares channel 0 and gets its volume as a part SysEx. Without one, the volume goes on channel 2, which part 2
// Still has alone at its first note, then the Rx lock
for (const earlier of [true, false]) {
    const midi = newFile();
    if (earlier) midi.controllerChange(10, 1, 0, MIDIControllers.pan, 30);
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    modify(midi, {
        channels: new Map<number, ChannelModification>([
            [
                2,
                {
                    controllers: new Map([[MIDIControllers.mainVolume, 90]]),
                    midiParams: { rxChannel: 0 }
                }
            ]
        ])
    });
    const events = midi.tracks[1].events;
    const at = (find: (e: MIDIMessage) => boolean) => events.findIndex(find);
    const rxIndex = at(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (r) =>
                    r.type === "Channel MIDI Param" &&
                    r.parameter === "rxChannel"
            )
    );
    const volumeSysEx = at(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (r) =>
                    r.type === "Controller Change" &&
                    r.part === 2 &&
                    r.controller === MIDIControllers.mainVolume &&
                    r.value === 90
            )
    );
    const volumeCC = (channel: number) =>
        at(
            (e) =>
                isCC(e, MIDIControllers.mainVolume) &&
                (e.statusByte & 0xf) === channel
        );
    const pan = at((e) => isCC(e, MIDIControllers.pan));
    const note = at((e) => isNoteOn(e));
    const tracker = outputTracker(midi);
    check(
        `84. an Rx lock routes the part's other locks (${earlier ? "message before the note" : "note first"})`,
        (earlier
            ? rxIndex < pan && volumeSysEx > pan && volumeSysEx < note
            : volumeCC(2) !== -1 && volumeCC(2) < rxIndex && rxIndex < note) &&
            volumeCC(0) === -1 &&
            tracker.parts[2].rxChannel === 0 &&
            tracker.parts[2].controllers[MIDIControllers.mainVolume] >> 7 ===
                90 &&
            tracker.parts[0].controllers[MIDIControllers.mainVolume] >> 7 !==
                90,
        `Rx at ${rxIndex}, volume SysEx ${volumeSysEx}, CC on 2 ${volumeCC(2)}, CC on 0 ${volumeCC(0)}, pan ${pan}, note ${note}`
    );
}

/**
 * Runs an edit and returns the warnings it logged.
 */
function warningsOf(edit: () => void) {
    const warnings = new Array<string>();
    const warn = SpessaLog.logFunctions.warn;
    SpessaLog.logFunctions.warn = (...message: unknown[]) => {
        warnings.push(message.join(" "));
    };
    SpessaLog.setLogLevel(false, true, false);
    try {
        edit();
    } finally {
        SpessaLog.logFunctions.warn = warn;
        SpessaLog.setLogLevel(false, false, false);
    }
    return warnings;
}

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
    midi.tracks[1].pushEvents(...messages);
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

// 85. A part's locks go in before the first note it hears. Part 16 listens to channel 0 of port A (RX PORT), its CC 7
// Lock is one GS part volume right before the first note on channel 0, part 0 hears no CC 7
{
    const midi = twoPortFile([rxPortA16()], [100]);
    modify(midi, { channels: new Map([[16, volumeLock()]]) });
    const volumes = partVolumes(midi, 16);
    const note = midi.tracks[1].events.findIndex((e) => isNoteOn(e));
    const cc = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => isCC(e, MIDIControllers.mainVolume));
    check(
        "85. first note per part: one part volume for part 16 before the first note on channel 0, no CC 7",
        volumes.length === 1 &&
            volumes[0].value === 90 &&
            volumes[0].index === note - 1 &&
            cc.length === 0,
        `${JSON.stringify(volumes)}, note at ${note}, ${cc.length} CC 7`
    );
}

// 86. A part alone on its own channel gets its lock as a channel message there
{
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
    check(
        "86. own channel: b3 07 before the first note on channel 3, no SysEx",
        isCC(events[note - 1], MIDIControllers.mainVolume) &&
            (events[note - 1].statusByte & 0xf) === 3 &&
            events[note - 1].data[1] === 90 &&
            sysEx.length === 0,
        `before the note ${events[note - 1].statusByte.toString(16)}, ${sysEx.length} SysEx`
    );
}

// 87. XG: part 17 listens to channel 0 (Rcv CHANNEL), its CC 7 lock is an XG part volume (08 11 0B)
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "87. xg layer: part 17's volume lock is an XG part volume",
        xg.length === 1,
        `${xg.length} XG part volumes`
    );
}

// 88. A reset puts the parts back on their own channels. Part 2 listens to channel 0 until a GS reset, its lock
// Goes in as a part SysEx before the first note on channel 0, and as b2 07 before the first note on channel 2 after
// The reset
{
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(2, 0, 0));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.tracks[1].pushEvents(
        Object.assign(MIDIUtils.reset(500, "gs"), { ticks: 500 })
    );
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
    check(
        "88. reset restores Rx: part SysEx in the first span, b2 07 after the reset",
        volumes.join(",") === "100" && cc.join(",") === "600",
        `part volumes at ${volumes.join(",")}, b2 07 at ${cc.join(",")}`
    );
}

/**
 * A GS file where parts 0 and 2 receive channel 0, with the file's CC 7 at ticks 200 (50) and 300 (60).
 */
function layeredVolumeFile() {
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(2, 0, 0));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.controllerChange(200, 1, 0, MIDIControllers.mainVolume, 50);
    midi.controllerChange(300, 1, 0, MIDIControllers.mainVolume, 60);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    return midi;
}

// 89. A lock on a layer: parts 0 and 2 receive channel 0 and part 2 locks CC 7. The file's CC 7 stays for part 0,
// Part 2 gets its volume back right after each one as a GS part volume
{
    const midi = layeredVolumeFile();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[2, volumeLock()]]) });
    const events = midi.tracks[1].events;
    const fileCC = events
        .map((e, index) => ({ e, index }))
        .filter(({ e }) => isCC(e, MIDIControllers.mainVolume));
    const volumes = partVolumes(midi, 2);
    const after = fileCC.every(({ index }) =>
        volumes.some((v) => v.index === index + 1 && v.value === 90)
    );
    const synth = playTo(midi, seconds);
    const volumeOf = (part: number) =>
        Math.round(
            synth.midiChannels[part].midiControllers[
                MIDIControllers.mainVolume
            ] / 128
        );
    check(
        "89. lock on a layer: the file's CC 7 stays, part 2 gets 90 back right after each",
        fileCC.map(({ e }) => e.data[1]).join(",") === "50,60" &&
            after &&
            volumeOf(0) === 60 &&
            volumeOf(2) === 90,
        `file CC 7 ${fileCC.map(({ e }) => e.data[1]).join(",")}, part volumes ${JSON.stringify(volumes)}, ` +
            `synth ${volumeOf(0)}/${volumeOf(2)}`
    );
}

// 90. When every part that receives the channel locks CC 7, the file's CC 7 goes
{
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
    check(
        "90. all locked: the file's CC 7 goes",
        fileCC.length === 0,
        `${fileCC.length} file CC 7 left`
    );
}

// 91. Clearing a part on a layered channel: part 1 listens to channel 0.
// Clearing part 0 keeps channel 0's notes (part 1 plays them) and turns part 0's Rx off before them, so it hears
// Nothing. Clearing part 1 removes its Rx message, so it hears channel 1 again and its notes there go
for (const cleared of [0, 1]) {
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(1, 0, 0));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.noteOn(100, 1, 1, 62, 100);
    midi.noteOff(200, 1, 1, 62);
    midi.flush();
    modify(midi, { channels: new Map([[cleared, "clear"]]) });
    const events = midi.tracks[1].events;
    const notes = events
        .filter((e) => isNoteOn(e))
        .map((e) => e.statusByte & 0x0f);
    const rxOff = events.findIndex(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (x) =>
                    x.type === "Channel MIDI Param" &&
                    x.part === 0 &&
                    x.parameter === "rxChannel" &&
                    x.value === -1
            )
    );
    const firstNote = events.findIndex((e) => isNoteOn(e));
    const tracker = outputTracker(midi);
    check(
        `91. clear on a layer: clearing part ${cleared} of a layered channel`,
        cleared === 0
            ? notes.join(",") === "0,1" &&
                  rxOff !== -1 &&
                  rxOff < firstNote &&
                  tracker.parts[0].rxChannel === -1 &&
                  tracker.parts[1].rxChannel === 0
            : notes.join(",") === "0" &&
                  rxOff === -1 &&
                  tracker.parts[1].rxChannel === 1,
        `notes on ${notes.join(",")}, Rx OFF at ${rxOff}, Rx ${tracker.parts[0].rxChannel}/${tracker.parts[1].rxChannel}`
    );
}

// 92. A lock with no part SysEx on a shared channel goes there at the part's first note, with one warning.
// Part 16 listens to channel 0 (RX PORT A) and locks its pitch wheel
{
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
    check(
        "92. no form: the pitch wheel goes on channel 0 once, with one warning",
        wheels.length === 1 &&
            wheels[0].ticks === 100 &&
            (wheels[0].data[1] << 7) + wheels[0].data[0] === 1000 &&
            shared.length === 1,
        `${wheels.length} pitch wheels, warnings: ${warnings.join(" | ")}`
    );
}

/**
 * A GS file with two note tracks routed by their names (A01 on port A, C01 on port C) and no port events.
 * Track 2 (C01) moves part 32 onto port A with RX PORT at tick 0, so it listens to channel 0 there with part 0.
 * Track 1 plays notes on channel 0 from tick 10, track 2 one on channel 9 of port C at tick 100,
 * and the given messages.
 */
function nameRoutedLayer(...messages: MIDIMessage[]) {
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
    midi.addTrack("A01", 0);
    midi.noteOn(10, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.addTrack("C01", 2);
    midi.tracks[2].pushEvents(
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
    );
    midi.noteOn(100, 2, 9, 62, 100);
    midi.noteOff(96 * 40, 2, 9, 62);
    for (const track of [midi.tracks[1], midi.tracks[2]])
        track.events = track.events.filter((e) => !isPort(e));
    midi.flush();
    return midi;
}

// 93. A lock nothing can carry yet: part 32 (port C) listens to channel 0 of port A in a file that routes its tracks
// By their names. Port A can't address part 32 and the note track can't get MIDI Port events, so the CC 7 lock
// Waits. With a later message for part 32 on the port C track it goes in there, otherwise it warns once at the end
for (const later of [false, true]) {
    const midi = nameRoutedLayer(
        ...(later
            ? MIDIUtils.fromAnalyzedMessage(
                  {
                      type: "Controller Change",
                      part: 32,
                      controller: MIDIControllers.pan,
                      value: 30
                  },
                  { ticks: 200, port: 2, preferredSystem: "gs" }
              )
            : [])
    );
    const warnings = warningsOf(() =>
        modify(midi, { channels: new Map([[32, volumeLock()]]) })
    );
    const written = midi.tracks[2].events.filter(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data, 2).some(
                (x) =>
                    x.type === "Controller Change" &&
                    x.part === 32 &&
                    x.controller === MIDIControllers.mainVolume
            )
    );
    const ends = warnings.filter((w) => w.includes("ends without"));
    check(
        `93. lock waits: ${later ? "written before the later port C message" : "one warning at the end"}`,
        midi.getPortOffset(midi.tracks[2].port) === 32 &&
            (later
                ? written.length === 1 &&
                  written[0].ticks === 200 &&
                  ends.length === 0
                : written.length === 0 && ends.length === 1),
        `${written.length} part volumes, warnings: ${warnings.join(" | ")}`
    );
}

// 94. A relative fine tune adds to the part's fine tune in the file, also when it comes from another channel.
// Part 1 has a relative fine tune of 20 and its first note on channel 1 writes it. Then the file moves part 1 to
// Channel 0 (Rx) and sends a fine tune of 30 cents there, which the edit keeps for part 0.
// It reaches part 1 too, so part 1's lock comes back right after it with 20 + 30 cents
{
    const midi = newFile();
    midi.noteOn(100, 1, 1, 60, 100);
    midi.noteOff(150, 1, 1, 60);
    midi.tracks[1].pushEvents(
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
    );
    midi.noteOn(400, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[1, { fineTune: 20 }]]) });
    const tune = Math.round(
        playTo(midi, seconds).midiChannels[1].midiParameters.fineTune
    );
    check(
        "94. part 1 gets its relative fine tune on top of the file's tune from channel 0",
        tune === 50,
        `part 1 fine tune ${tune}`
    );
}

// 95. A part whose Rx is locked doesn't get the fine tune of the channel the file moves it to. Part 0 has a relative
// Fine tune of +50 and Rx locked to channel 0. The file's Rx message moving it to channel 1 goes, and the fine tune of
// +60 cents on channel 1 after part 0's first note is for part 1 only
{
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(150, 1, 0, 60);
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "95. an Rx-locked part keeps its own tune, the moved channel's fine tune is for the part there",
        tune(0) === 50 && tune(1) === 60,
        `fine tunes ${tune(0)}/${tune(1)}`
    );
}

// 96. A fine tune data entry split in two halves on a channel that a part with a relative fine tune receives
// From another part: part 1 (+30 cents) receives channel 0, the file sends 60 cents there as data MSB, then LSB.
// Part 0 keeps both, part 1 gets its lock back after each and ends on 60 + 30
{
    const tune = Math.round(60 * 81.92 + 8192);
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(1, 0, 0));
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
    check(
        "96. split halves: part 1 ends on the file's 60 cents plus its 30",
        cents(0) === 60 && cents(1) === 90,
        `fine tunes ${cents(0)}/${cents(1)}`
    );
}

// 97. A bank select every receiving part locks goes, even when one has a locked patch and the other a locked
// Bank select. Part 0 locks its patch (bank 8), part 16 its bank select (3), both receive channel 0
{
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
    check(
        "97. a bank select locked for every receiving part goes",
        fileBank.length === 0 &&
            tracker.parts[0].patch.bankMSB === 8 &&
            tracker.parts[16].controllers[MIDIControllers.bankSelect] >> 7 ===
                3,
        `${fileBank.length} file bank selects, part 0 bank ${tracker.parts[0].patch.bankMSB}, ` +
            `part 16 bank select ${tracker.parts[16].controllers[MIDIControllers.bankSelect] >> 7}`
    );
}

// 98. A part fine tune SysEx between the two halves of an RPN fine tune on the channel the part receives:
// Part 0 listens to channel 5 (part 5 to nothing) and has a relative tune of +20.
// The SysEx ends the pending half, the RPN's second half still completes the RPN,
// So the part ends on the RPN value (25.78 cents) plus 20, like in the file where it ends on the RPN value
{
    const tune = Math.round(10 * 81.92 + 8192);
    const midi = newFile();
    midi.tracks[1].pushEvents(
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
    );
    midi.noteOn(480, 1, 5, 60, 100);
    midi.noteOff(96 * 40, 1, 5, 60);
    midi.flush();
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const fineTune = playHalf(midi).midiChannels[0].midiParameters.fineTune;
    const rpnCents = ((80 << 7) + 64 - 8192) / 81.92;
    check(
        "98. the RPN's second half after a part fine tune SysEx still completes the RPN",
        Math.abs(fineTune - (rpnCents + 20)) < 0.1,
        `fine tune ${fineTune}, expected ${rpnCents + 20}`
    );
}

// 99. XG: a program change kept for another part doesn't undo the locked kit and drum map of a part.
// Part 1 locks a drum kit and Drum Setup 2 (map 3), part 17 also receives channel 1.
// The file's later bank select and program change on channel 1 would reset part 1's map, it goes back right after.
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("port A", 0);
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "99. XG: the part keeps its locked kit and drum map after another part's program change",
        tracker.parts[1].drumMap === 3 &&
            tracker.parts[1].patch.program === 5 &&
            tracker.parts[17].patch.program === 10,
        `part 1 map ${tracker.parts[1].drumMap} program ${tracker.parts[1].patch.program}, part 17 program ${tracker.parts[17].patch.program}`
    );
}

// 100. A patch lock on a layer: parts 0 and 2 receive channel 0 and part 2 locks its patch. The file's program
// Changes stay for part 0, part 2 gets its patch as a GS tone number before its first note and right after each one
{
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(2, 0, 0));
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
    check(
        "100. patch on a layer: the file's program changes stay, part 2 gets its patch as a tone number",
        filePrograms === "10@200,20@300" &&
            toneNumbers === "100,200,300" &&
            program(0) === 20 &&
            program(2) === 24,
        `file programs ${filePrograms}, tone numbers at ${toneNumbers}, synth ${program(0)}/${program(2)}`
    );
}

// 101. A file's part fine tune corrected by the relative tune goes back as a part SysEx when the part shares its
// Channel. Part 16 listens to channel 0 too, part 0 has a relative tune of +20 cents.
// The file sets part 0's fine tune to 30 cents with 40 11 2A after the first note, it becomes 50 for part 0 alone.
// The relative tune at the first note (20 over the file's 0) goes as a part SysEx too, part 16 stays at 0
{
    const midi = newFile();
    const tune = Math.round(30 * 81.92 + 8192);
    midi.tracks[1].pushEvents(
        rxPortA16(),
        MIDIUtils.gsMessage(600, 0x40, 0x11, 0x2a, [tune >> 7, tune & 0x7f])
    );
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
    check(
        "101. the corrected part fine tune goes back as a part SysEx for part 0 alone",
        Math.abs(part0 - 50) < 0.1 && Math.abs(part16) < 0.1,
        `fine tunes ${part0}/${part16}`
    );
}

// 102. A file's fine tune SysEx corrected by the relative tune goes where a lock would (see findPlaceForPart):
// Part 0 alone receives channel 0, so it is an RPN fine tune there, the file's 30 cents plus 20
{
    const tune = Math.round(30 * 81.92 + 8192);
    const midi = newFile();
    midi.tracks[1].pushEvents(
        MIDIUtils.gsMessage(600, 0x40, 0x11, 0x2a, [tune >> 7, tune & 0x7f])
    );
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
    check(
        "102. the corrected fine tune is an RPN on the part's own channel",
        sysEx.length === 0 &&
            rpn.startsWith("101=0 100=1 6=") &&
            Math.abs(fineTune - 50) < 0.1,
        `${sysEx.length} SysEx, CC at 600: ${rpn}, synth ${fineTune}`
    );
}

/**
 * Parts 0 and 2 on channel 0 (part 2's Rx is channel 0), notes on channel 0 at 100 and 400 (key 60).
 */
function layeredTuneFile() {
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(2, 0, 0));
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

// 103. Ruling R25: part 2 listens to channel 0, then the file tunes channel 0 by +40 cents (RPN) before any note.
// Part 0 has a relative fine tune of +20, the file's tune is left to its fine tune unit (60 cents, as part 0's
// Fine tune). Part 2 gets its own +40 back at its first note
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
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
    );
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[0, { fineTune: 20 }]]) });
    const tuning = tuningOf(midi, seconds);
    check(
        "103. a part on the lead's channel keeps the file's fine tune of the channel",
        tuning(0) === "0/60" && tuning(2) === "0/40",
        `part 0 ${tuning(0)}, part 2 ${tuning(2)}`
    );
}

// 104. Two parts on one channel with their own relative key shifts: the notes get the lead's (part 0, +2),
// Part 2 (+5) gets the difference (+3) as its key shift
{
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
    check(
        "104. each part on a channel plays its own key shift",
        notes === "62,62" && tuning(0) === "0/0" && tuning(2) === "3/0",
        `notes ${notes}, part 0 ${tuning(0)}, part 2 ${tuning(2)}`
    );
}

// 105. A file key shift (RPN coarse tune +1) on a layered channel stays, part 2 (relative key shift +3) gets
// 1 + 3 right after it
{
    const midi = layeredTuneFile();
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "105. the file's key shift stays, the layered part's difference follows right after it",
        coarse !== -1 &&
            entries.length === 1 &&
            entries[0].type === "Channel MIDI Param" &&
            entries[0].parameter === "keyShift" &&
            entries[0].part === 2 &&
            entries[0].value === 4 &&
            tuning(0) === "1/0" &&
            tuning(2) === "4/0",
        `file key shift at ${coarse}, after it ${JSON.stringify(entries)}, part 0 ${tuning(0)}, part 2 ${tuning(2)}`
    );
}

// 106. A relative fine tune of +150 on the lead (part 0): the notes go up a semitone and part 0 gets +50 cents.
// Part 2 has no options, it doesn't take the lead's semitone (key shift -1) or its cents
{
    const midi = layeredTuneFile();
    midi.flush();
    const seconds = midi.duration * 0.9;
    modify(midi, { channels: new Map([[0, { fineTune: 150 }]]) });
    const notes = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
        .map((e) => e.data[0])
        .join(",");
    const tuning = tuningOf(midi, seconds);
    check(
        "106. the layered part doesn't take the lead's whole semitone",
        notes === "61,61" && tuning(0) === "0/50" && tuning(2) === "-1/0",
        `notes ${notes}, part 0 ${tuning(0)}, part 2 ${tuning(2)}`
    );
}

// 107. Nothing layered: a relative tuning adds no messages for the other parts. Part 0 alone on channel 0 gets its
// Fine tune as an RPN, part 1 on channel 1 gets nothing, no part SysEx is written
{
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
    check(
        "107. nothing layered: no part SysEx, nothing new on channel 1",
        sysEx === 0 && channel1 === "91,81",
        `${sysEx} SysEx on track 1, channel 1: ${channel1}`
    );
}

// 108. The routing moves a part with a relative key shift (part 2, +3) onto part 0's channel and back.
// On channel 0 the notes get part 0's shift (0), so part 2 gets a key shift of +3 when it moves there.
// Back on its own channel it leads again, its notes get +3 and its key shift goes back to 0
{
    const midi = newFile();
    midi.noteOn(100, 1, 2, 60, 100);
    midi.noteOff(200, 1, 2, 60);
    midi.tracks[1].pushEvents(gsRx(2, 0, 300), gsRx(2, 2, 96 * 20));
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
    check(
        "108. a part that moves onto another part's channel gets the key shift difference, and loses it moving back",
        notes === "2:63,0:60,2:63" && before === "3/0" && after === "0/0",
        `notes ${notes}, part 2 on channel 0 ${before}, back on channel 2 ${after}`
    );
}

/**
 * The key shift values of the part SysEx entries on track 1 for a part.
 */
const keyShiftEntries = (midi: BasicMIDI, part: number) =>
    midi.tracks[1].events
        .filter((e) => e.statusByte === MIDIMessageTypes.systemExclusive)
        .flatMap((e) => MIDIUtils.analyzeSysEx(e.data))
        .filter(
            (entry) =>
                entry.type === "Channel MIDI Param" &&
                entry.parameter === "keyShift" &&
                entry.part === part
        )
        .map((entry) => (entry as { value: number }).value);

// 109. A drum part on a channel whose lead has a note shift: melodic part 0 (+2) leads channel 0, GS drum part 9
// Listens to channel 0 too. The drum part has no key shift for the difference, so it gets none and a warning
{
    const midi = newFile();
    midi.tracks[1].pushEvents(gsRx(9, 0, 0));
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(96 * 40, 1, 0, 60);
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, { channels: new Map([[0, { keyShift: 2 }]]) })
    );
    const shifts = keyShiftEntries(midi, 9);
    check(
        "109. a drum part on a shifted lead's channel gets no key shift, with a warning",
        shifts.length === 0 &&
            warnings.some((w) =>
                w.startsWith(
                    "Drum part 9 plays channel 0 with part 0's key shift"
                )
            ),
        `key shifts of part 9: ${shifts.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 110. The difference goes beyond what a part takes: part 0 (-12) leads channel 0, part 2 (+12) listens to it and
// The file shifts channel 0 by +3, so part 2 would need 3 + 24 = 27. It gets 24 (the part message's limit), warned.
// The file's data entry MSB and LSB both set the coarse tune, so it goes in after each
{
    const midi = newFile();
    midi.tracks[1].pushEvents(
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
    );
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
    check(
        "110. a key shift difference beyond 24 semitones is limited to 24, with a warning",
        shifts.length > 0 &&
            shifts.every((value) => value === 24) &&
            warnings.some((w) => w.includes("parts take -24 to 24")),
        `key shifts of part 2: ${shifts.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 111. A key shift that isn't a whole number of semitones is refused
{
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.flush();
    let error = "";
    try {
        modify(midi, { channels: new Map([[0, { keyShift: 1.5 }]]) });
    } catch (error_) {
        error = (error_ as Error).message;
    }
    check(
        "111. a key shift of 1.5 semitones throws",
        error.includes("must be a whole number of semitones"),
        `error: ${error || "none"}`
    );
}

// 112. A snapshot with a channel key shift of 1.5 semitones applies its whole part, as the synth plays it
{
    const midi = newFile();
    midi.noteOn(100, 1, 0, 60, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.flush();
    const synth = new SpessaSynthProcessor(44_100);
    synth.midiChannels[0].setSystemParameter("keyShift", 1.5);
    let error = "";
    try {
        midi.applySnapshot(synth.getSnapshot());
    } catch (error_) {
        error = String(error_);
    }
    const notes = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
        .map((e) => e.data[0])
        .join(",");
    check(
        "112. a snapshot key shift of 1.5 applies as 1",
        error === "" && notes === "61",
        `error: ${error || "none"}, notes ${notes}`
    );
}

// 113. XG: part 2 listens to channel 0, where part 0 (+2) leads, so it gets -2. Then the file selects a drum kit on
// Channel 0 (bank 127) and part 2 becomes a drum part: a drum part takes no difference, its key shift goes back to
// The file's (0). Then a melodic voice (bank 0) brings the difference back
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "113. a part that becomes a drum part loses the key shift difference, and gets it back as melodic",
        shifts.join(",") === "-2,0,-2",
        `key shifts of part 2: ${shifts.join(",") || "none"}`
    );
}

// 114. A tuning unit tried in a pass opens again in the same pass, a controller lock does not (only for the part's
// Earlier lock). The editor can't give a lead's fine tune its first place after a layered part's key shift in one
// Pass from real files (a lead's fine tune goes in at its first note), so this asks openUnit directly
{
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
    check(
        "114. a key shift tried in the pass opens again, a controller lock doesn't",
        waiting === "keyShift",
        `waiting: ${waiting || "none"}`
    );
}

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

// 115. XG: part 2 listens to channel 0, where part 0 leads. Both have a relative fine tune, and XG has no part fine
// Tune, so both go on channel 0 at the first note. The lead's goes last and the channel keeps it, part 2's lock is
// Reported unwritten at the end
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "115. XG: the lead's fine tune stays on the shared channel, the other part's lock is reported",
        tuning(0) === "0/20" &&
            warnings.some((w) =>
                w.startsWith("Part 2 ends without its fineTune lock")
            ),
        `part 0 ${tuning(0)}, part 2 ${tuning(2)}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 116. Part 0 (the lead of channel 0) and part 2 (on channel 0 too) both lock the pitch wheel. The pitch wheel has
// No part message, so both go on channel 0 at the first note. The lead's goes last and the channel keeps it, part 2's
// Lock is reported unwritten at the end
{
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
    check(
        "116. the lead's pitch wheel lock stays on the shared channel, the other part's lock is reported",
        wheels.at(-1) === 1000 &&
            warnings.some((w) =>
                w.startsWith("Part 2 ends without its pitchWheel lock")
            ),
        `pitch wheels up to the first note: ${wheels.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 117. Decision B: only part 2 locks the pitch wheel, the lead of channel 0 (part 0) has no value of its own.
// Part 2's lock goes on channel 0 at the first note with the shared warning, and stays
{
    const midi = layeredTuneFile();
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([[2, { midiParams: { pitchWheel: 3000 } }]])
        })
    );
    const wheels = pitchWheelsBeforeNote(midi);
    check(
        "117. a lock the lead has no value for goes on the shared channel with a warning",
        wheels.at(-1) === 3000 &&
            warnings.every((w) => !w.includes("ends without")) &&
            warnings.length > 0,
        `pitch wheels up to the first note: ${wheels.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 118. Part 2 listens to channel 0 and locks its key shift to 5, no part has a relative tuning. Its first note runs
// Before the lead's (part 0), the lock still goes in for it
{
    const midi = layeredTuneFile();
    midi.flush();
    const warnings = warningsOf(() =>
        modify(midi, {
            channels: new Map([[2, { midiParams: { keyShift: 5 } }]])
        })
    );
    const shifts = keyShiftEntries(midi, 2);
    check(
        "118. a locked key shift of a part on another part's channel is written",
        shifts.join(",") === "5" &&
            warnings.every((w) => !w.includes("ends without")),
        `key shifts of part 2: ${shifts.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 119. The same with a relative fine tune of +150 on the lead (part 0): part 2's key shift waits for the lead's first
// Note and then goes in as 5 + 0 - 1 = 4, after the lead's fine tune and before the note
{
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
    check(
        "119. a waiting key shift goes in after the lead's first note, before the note",
        keyShiftEntries(midi, 2).join(",") === "4" &&
            leadTune !== -1 &&
            leadTune < keyShift &&
            keyShift < note &&
            tuning(2) === "4/0" &&
            warnings.every((w) => !w.includes("ends without")),
        `lead tune at ${leadTune}, key shift at ${keyShift}, note at ${note}, part 2 ${tuning(2)}, ` +
            `warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 120. XG: part 0 (+2) leads channel 0 and part 2 listens to it. The file selects bank 126 (the SFX kit) on channel 0:
// Part 2 gets Drum Setup 2 but the drum flag stays off. XG devices play it as drums, so it is a drum part: no key
// Shift difference, and the warning
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "120. the XG SFX kit off channel 10 is a drum part, it gets no key shift difference and the warning",
        shifts.at(-1) === 0 && warnings.some((w) => w.includes("Drum part 2")),
        `key shifts of part 2: ${shifts.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 121. XG: part 9 (part 10) listens to channel 0 where part 0 (+2) leads, and the file selects bank 0 on channel 0.
// Part 10 keeps Drum Setup 1 and its drum flag (the program change turns the drum request into the drum bank, so bank 0
// Doesn't make it melodic without a sound bank lookup). It stays a drum part: no difference, and the warning
{
    const midi = new MIDIBuilder({ name: "fixes", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "121. part 10 keeps its drum flag with bank 0, it gets no key shift difference and the warning",
        shifts.length === 0 && warnings.some((w) => w.includes("Drum part 9")),
        `key shifts of part 9: ${shifts.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 122. GS: a melodic patch lock on part 10, a drum part. The editor reads the part's drum map from the edited file,
// Where it is still drums, so it writes USE FOR RHYTHM PART off before the patch and the synth plays the program
{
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
        .filter(
            (r) =>
                r.type === "Channel MIDI Param" &&
                r.part === 9 &&
                r.parameter === "drumMap"
        )
        .map((r) => (r as { value: number }).value);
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
    check(
        "122. a melodic patch on GS part 10 turns its drums off, the synth plays the program",
        drumModes.length === 1 &&
            drumModes[0] === 0 &&
            !ch.drumChannel &&
            ch.patch.program === 5,
        `drum modes ${drumModes.join(",") || "none"}, drums ${ch.drumChannel}, program ${ch.patch.program}`
    );
}

// 123. GS: part 4 gets a drum patch with a lock on key 36, part 10 plays map 1. Part 4 is melodic in the edited file
// Until its first note writes the drum patch, so a map 1 edit of key 36 before that stays for part 10
{
    const midi = newFile();
    midi.tracks[0].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "123. a map 1 edit before the first note of a part that gets a drum patch stays for part 10",
        mapEdits.length === 1 && mapEdits[0].ticks === 0,
        `${mapEdits.length} map edits`
    );
}

// 124. GS: part 4 is cleared and the file puts it on map 2, part 10 (map 1) locks key 36. The edit deletes part 4's
// Drum map message, so the edited file has it on another map than the file. A cleared part locks no key, so the map 2
// Edit of key 36 stays, and the map 1 edit goes for part 10's lock
{
    const midi = newFile();
    midi.tracks[0].pushEvents(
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
    );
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
    const maps = entries
        .filter((r) => r.type === "Map Drum Setup")
        .map((r) => (r as { drumMap: number }).drumMap);
    check(
        "124. a cleared part's drum map message goes, the map edits are decided by the parts left on each map",
        drumModes.length === 0 && maps.length === 1 && maps[0] === 2,
        `${drumModes.length} drum map messages, map edits on ${maps.join(",") || "none"}`
    );
}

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
    for (let i = from; i < events.length - 2; i++) {
        const [a, b, c] = [events[i], events[i + 1], events[i + 2]];
        if (
            [a, b, c].every((e) => e.statusByte === (0xb0 | channel)) &&
            isCC(a, MIDIControllers.nonRegisteredParameterMSB) &&
            a.data[1] === NonRegisteredParameterTypesMSB.drumLevel &&
            isCC(b, MIDIControllers.nonRegisteredParameterLSB) &&
            isCC(c, MIDIControllers.dataEntryMSB)
        )
            found.push(`${b.data[1]}=${c.data[1]}@${a.ticks}`);
    }
    return found;
}

// 125. GS: part 11 gets a drum patch (map 1) and locks key 38's level, part 10 plays map 1 without a lock.
// A map 1 edit of key 38's level after their first notes stays for part 10.
// Part 11's lock goes right after it on its own channel.
// The synth plays part 10 with the file's level and part 11 with the lock
{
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
    check(
        "125. a map edit that part 10 needs stays, part 11 gets its lock back right after it",
        edit !== -1 &&
            after[0] === "38=100@480" &&
            file === 50 &&
            locked === 100,
        `map edit at ${edit}, NRPNs after it ${after.join(",") || "none"}, part 10 ${file}, part 11 ${locked}`
    );
}

// 126. The same with a lock on part 10 too: every part on map 1 locks key 38's level, so the map edit goes
{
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
    check(
        "126. a map edit that every part on the map locks goes",
        mapEdits.length === 0 &&
            synth.midiChannels[9].drumParams[38].level === 90 &&
            synth.midiChannels[10].drumParams[38].level === 100,
        `${mapEdits.length} map edits`
    );
}

// 127. Part 10 clears key 38 (and locks key 40), part 11 plays map 1 without a lock. The map edit stays for part 11.
// Part 10 has no value to get back: a warning, and nothing written after the edit
{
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
    check(
        "127. a map edit stays over a cleared key, with a warning and nothing written back",
        mapEdits.length === 1 &&
            after.length === 0 &&
            warnings.filter((w) =>
                w.includes("Part 9 hears the file's drum setup of key 38")
            ).length === 1,
        `${mapEdits.length} map edits, key 38 NRPNs ${after.join(",") || "none"}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 128. Parts 10 and 26 both receive channel 10 of port A (RX PORT A for part 26), both on map 1. Part 10 locks key
// 38's level, part 26 has no lock. Part 10 has no message of its own to get its lock back after a map 1 edit of key
// 38's level, so the edit can't keep both. The lock wins: the edit goes, with a warning that names part 26
{
    const midi = newFile();
    midi.tracks[1].pushEvents(rxPortA(25));
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.tracks[1].pushEvents(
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
    const warned = warnings.some(
        (w) =>
            w.includes("drum setup of key 38 on drum map 1") &&
            w.includes("parts 9 lock it") &&
            w.includes("Parts 25 lose")
    );
    check(
        "128. a map edit goes when a locking part shares its channel, with a warning naming the part that loses it",
        mapEdits.length === 0 && locked === 100 && warned,
        `${mapEdits.length} map edits, part 10 ${locked}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 129. Track 1 plays port A with no MIDI Port event, so it can't take a port wrap, and carries a map 1 edit of key
// 38's level after the first notes. Part 17 (port B, a channel of its own) gets a drum patch and locks key 38's level,
// Part 10 has no lock. Part 17's lock can't go back on track 1, but the part has a channel of its own.
// So the edit stays for part 10, and part 17's lock goes in right before its next note, on its own track
{
    const midi = newFile();
    midi.tracks[1].events = midi.tracks[1].events.filter((e) => !isPort(e));
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.tracks[1].pushEvents(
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
            isCC(track3[i - 2], MIDIControllers.nonRegisteredParameterMSB) &&
            track3[i - 2].data[1] === NonRegisteredParameterTypesMSB.drumLevel
    );
    const note = track3.findIndex((e) => e.ticks === 600 && isNoteOn(e));
    const synth = playStart(midi);
    const file = synth.midiChannels[9].drumParams[38].level;
    const locked = synth.midiChannels[16].drumParams[38].level;
    check(
        "129. a map edit stays when the locking part has a channel of its own, its lock goes in before its next note",
        mapEdits.length === 1 &&
            writeBack !== -1 &&
            writeBack < note &&
            file === 50 &&
            locked === 100 &&
            warnings.every((w) => !w.includes("removes the file's drum setup")),
        `${mapEdits.length} map edits, write back at ${writeBack} (${track3[writeBack]?.ticks}), note at ${note}, ` +
            `part 10 ${file}, part 17 ${locked}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

/**
 * A GS file where parts 10 and 11 play key 38 on map 1 (part 11 through a drum patch lock), part 10 locks key 38's
 * level and goes Rx OFF before a map 1 edit of key 38's level. With `rxBack`, part 10 receives that channel
 * (of port A) after the edit and plays key 38 once more.
 */
function rxOffMapEditFile(rxBack: number | undefined) {
    const midi = newFile();
    const rx9 = (value: number, ticks: number) =>
        Object.assign(MIDIUtils.gsMessage(0, 0x40, 0x10, 0x02, [value]), {
            ticks
        });
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(240, 1, 9, 38);
    midi.noteOn(0, 1, 10, 38, 100);
    midi.noteOff(240, 1, 10, 38);
    midi.tracks[1].pushEvents(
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
    );
    if (rxBack !== undefined) midi.tracks[1].pushEvents(rx9(rxBack, 600));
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

// 130. Part 10 locks key 38's level and has Rx OFF when the map 1 edit comes. It hears nothing then.
// So the edit stays for part 11, which doesn't lock it, and no warning says the edit goes
{
    const { mapEdits, part11, warnings } = rxOffMapEditFile(undefined);
    check(
        "130. a map edit stays when the only locking part has Rx OFF",
        mapEdits === 1 &&
            part11 === 50 &&
            warnings.every((w) => !w.includes("removes the file's drum setup")),
        `${mapEdits} map edits, part 11 ${part11}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 131. The same, and part 10 receives channel 10 again after the edit. Its lock goes in before its next note
{
    const { mapEdits, part10, part11, warnings } = rxOffMapEditFile(9);
    check(
        "131. a part that gets Rx back after a map edit gets its drum lock back",
        mapEdits === 1 && part10 === 100 && part11 === 50,
        `${mapEdits} map edits, part 10 ${part10}, part 11 ${part11}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

// 132. Part 10 comes back on channel 11, which part 11 receives too. No message reaches it alone,
// So its lock is lost and the end warning says why
{
    const { mapEdits, part10, warnings } = rxOffMapEditFile(10);
    check(
        "132. a part that comes back on a shared channel after a map edit loses its drum lock, with a warning",
        mapEdits === 1 &&
            part10 === 50 &&
            warnings.some((w) =>
                w.includes(
                    "Part 9 ends without its drum lock of key 38 (level): a map's drum setup changed it"
                )
            ),
        `${mapEdits} map edits, part 10 ${part10}, warnings: ${warnings.join(" | ") || "none"}`
    );
}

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
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, system));
    midi.tracks[0].pushEvents(MIDIMessage.systemExclusive(10, dump));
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

// 133. XG: a MULTI PART dump for part 1 with program 0x10, and the edit locks part 1's program to 0x20.
// The dump goes, its program with it, and the poly mode comes back as XG part SysEx (no CC 126/127, no CC 0).
// The synth plays part 1 with the locked program
{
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
    check(
        "133. XG dump with a locked program: the poly mode comes back as XG SysEx, no CC 126/127 or CC 0 from the dump",
        !oldProgram &&
            poly?.system === "xg" &&
            !allEvents.some((e) => isModeChange(e)) &&
            channelMessages.every((e) => !isBankSelect(e)) &&
            synth.midiChannels[1].patch.program === 0x20,
        `old program ${oldProgram}, poly ${poly?.system}, channel messages at the dump ` +
            `${channelMessages.map((e) => `${e.statusByte.toString(16)}:${e.data[0]}`).join(",")}, ` +
            `program ${synth.midiChannels[1].patch.program}`
    );
}

// 134. XG: the same dump with a volume lock on part 1. The bank selects stay, as XG part SysEx
{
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
    check(
        "134. XG dump with a locked volume: the bank selects come back as XG SysEx, no CC 0/32 or CC 126/127",
        msb?.system === "xg" &&
            lsb?.system === "xg" &&
            !allEvents.some((e) => isBankSelect(e) || isModeChange(e)) &&
            synth.midiChannels[1].patch.program === 0x10 &&
            synth.midiChannels[1].midiControllers[MIDIControllers.mainVolume] >>
                7 ===
                90,
        `bank ${msb?.system}/${lsb?.system}, program ${synth.midiChannels[1].patch.program}`
    );
}

// 135. GS: a SYSTEM/PATCH packet that holds part 1 (channel 0) with program 0x10, and the edit locks its program to
// 0x20. The poly mode comes back as GS part SysEx, the synth plays the locked program
{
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
    check(
        "135. GS packet with a locked program: the poly mode comes back as GS SysEx, no CC 126/127 or CC 0 from it",
        !oldProgram &&
            poly?.system === "gs" &&
            !allEvents.some((e) => isModeChange(e)) &&
            channelMessages.every((e) => !isBankSelect(e)) &&
            synth.midiChannels[0].patch.program === 0x20,
        `old program ${oldProgram}, poly ${poly?.system}, channel messages at the packet ` +
            `${channelMessages.map((e) => `${e.statusByte.toString(16)}:${e.data[0]}`).join(",")}, ` +
            `program ${synth.midiChannels[0].patch.program}`
    );
}

// 136. GS: a packet that holds part 1 (program 0x10) and the start of part 2 (program 0x30).
// The edit clears part 1. Part 1's entries go, part 2's stay, its bank as GS part SysEx
{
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
    check(
        "136. a cleared part loses its entries of a GS packet, the other part keeps its own",
        partOne.length === 0 &&
            channelMessages.every((e) => (e.statusByte & 0x0f) !== 0) &&
            bank?.system === "gs" &&
            channelMessages.every(
                (e) => !(isBankSelect(e) || isModeChange(e))
            ) &&
            synth.midiChannels[1].patch.program === 0x30 &&
            synth.midiChannels[1].midiControllers[MIDIControllers.mainVolume] >>
                7 ===
                100,
        `part 1 results ${partOne.length}, bank ${bank?.system}, program ${synth.midiChannels[1].patch.program}`
    );
}

// 137. A dump with nothing locked or cleared in it keeps its bytes, XG and GS
for (const system of ["xg", "gs"] as const) {
    const dump =
        system === "xg"
            ? xgMultiPartDump()
            : gsPacket(GS_PART_ONE, gsPartRecord(0x10, 0));
    const midi = dumpFile(
        system,
        dump,
        [1, 3],
        new Map([
            [3, { controllers: new Map([[MIDIControllers.mainVolume, 90]]) }]
        ])
    );
    const kept = midi.tracks[0].events.filter(
        (e) =>
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            e.data.length === dump.length &&
            e.data.every((b, i) => b === dump[i])
    );
    check(
        `137. an untouched ${system.toUpperCase()} dump keeps its bytes`,
        kept.length === 1 && kept[0].ticks === 10,
        `${kept.length} copies`
    );
}

// 138. GS: a packet with the extension records of part 1 (channel 0) and part 2 (channel 1).
// Each has a tone map number and a TONE MAP-0 NUMBER.
// Part 1's patch is locked, so both of its entries go, like its bank selects.
// Part 2 keeps both, the tone map number (CC 32) as GS part SysEx
{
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
    check(
        "138. a locked patch removes the part's tone map entries of a GS packet, the other part keeps them",
        toneMap0(0) === undefined &&
            toneMap(0) === undefined &&
            toneMap0(1)?.system === "gs" &&
            toneMap(1)?.system === "gs" &&
            atDump(midi).channelMessages.every((e) => !isBankSelect(e)),
        `part 1 ${toneMap(0)?.system}/${toneMap0(0)?.system}, part 2 ${toneMap(1)?.system}/${toneMap0(1)?.system}`
    );
}

// 139. XG dump in a file the edit writes as GS (the requested system).
// The kept poly mode and bank selects of the dump follow the output, they come back as GS part SysEx
{
    const midi = new MIDIBuilder({ name: "dump", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(
        MIDIUtils.reset(0, "xg"),
        MIDIMessage.systemExclusive(10, xgMultiPartDump())
    );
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
    check(
        "139. an XG dump in a GS output: the poly mode and the bank come back as GS part SysEx",
        poly?.system === "gs" &&
            msb?.system === "gs" &&
            !midi.tracks[0].events.some(
                (e) => isBankSelect(e) || isModeChange(e)
            ) &&
            synth.midiChannels[1].patch.program === 0x10,
        `poly ${poly?.system}, bank ${msb?.system}, program ${synth.midiChannels[1].patch.program}`
    );
}

// 140. XG dumps that hold only part of the MULTI PART block: one from 08 01 01 (bank MSB to mono/poly mode) and a short
// One from 08 01 00 with a wrong byte count and checksum, both received like S-YXG50.
// A locked program removes the dump's patch entries, the rest comes back. With nothing locked the bytes stay
{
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
    const dumps: [string, number[]][] = [
        ["mid-block", partial(0x01, [0x00, 0x00, 0x10, 0x01, 0x01])],
        ["short", partial(0x00, [0x02, 0x00, 0x00, 0x10])]
    ];
    for (const [name, dump] of dumps) {
        const midi = dumpFile("xg", dump, [1], new Map([[1, LOCKED_PROGRAM]]));
        const { results } = atDump(midi);
        const synth = playStart(midi);
        check(
            `140. a ${name} XG dump with a locked program: the dump and its program go, the rest comes back as XG SysEx`,
            partResult(results, 1, "Program Change") === undefined &&
                partResult(results, 1, "Controller Change") === undefined &&
                !midi.tracks[0].events.some(
                    (e) =>
                        e.data.length === dump.length &&
                        e.data.every((b, i) => b === dump[i])
                ) &&
                (name === "short" ||
                    partResult(results, 1, "Channel MIDI Param", "polyMode")
                        ?.system === "xg") &&
                synth.midiChannels[1].patch.program === 0x20,
            `program ${synth.midiChannels[1].patch.program}`
        );
        const untouched = dumpFile(
            "xg",
            dump,
            [1, 3],
            new Map([
                [
                    3,
                    { controllers: new Map([[MIDIControllers.mainVolume, 90]]) }
                ]
            ])
        );
        const kept = untouched.tracks[0].events.filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.systemExclusive &&
                e.data.length === dump.length &&
                e.data.every((b, i) => b === dump[i])
        );
        check(
            `140. an untouched ${name} XG dump keeps its bytes`,
            kept.length === 1 &&
                playStart(untouched).midiChannels[1].patch.program === 0x10,
            `${kept.length} copies`
        );
    }
}

// 141. The synth resets the drum parameters of a drum part on every program change, so the locked ones go in again right
// After the file's one. Not before the part's first note, which writes them all, and not for a melodic part
{
    const drumFile = (channel: number, programTicks: number[]) => {
        const midi = newFile();
        for (const ticks of programTicks)
            midi.programChange(ticks, 1, channel, 8);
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
    const drumWrites = (midi: BasicMIDI) =>
        midi.tracks[1].events
            .filter((e) => isCC(e, MIDIControllers.nonRegisteredParameterMSB))
            .map((e) => e.ticks)
            .join(",");

    // The synth resets them only when it finds a drum preset, so this needs a sound bank with one
    const drums = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    for (const preset of drums.presets) preset.isGMGSDrum = true;
    const changed = drumFile(9, [480]);
    const { level, pan } = playStart(changed, drums).midiChannels[9]
        .drumParams[38];
    check(
        "141. locked drum parameters come back after the file's program change",
        level === 20 && pan === 30 && drumWrites(changed) === "240,240,480,480",
        `level ${level}, pan ${pan}, written at ${drumWrites(changed)}`
    );
    const before = drumWrites(drumFile(9, [0]));
    check(
        "141. a program change before the first note writes them only once",
        before === "240,240",
        `written at ${before}`
    );
    const melodic = drumWrites(drumFile(0, [480]));
    check(
        "141. a program change on a melodic part writes nothing again",
        melodic === "240,240",
        `written at ${melodic}`
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
