// Checks for the MIDI tools: reading the tempo, User Drum Set bulk dumps in the MIDI editor,
// Songs exported with the User Drum lock, and the log group of getUsedProgramsAndKeys.
// Usage: npx tsx tests/midi/midi_tools_test.ts
import {
    BasicSoundBank,
    MIDIBuilder,
    MIDIMessageTypes,
    MIDIUtils,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";
import { check, checkEqual, finish } from "../utils/check";

SpessaLog.setLogLevel(false, false, false);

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

console.info("The tempo of a Set Tempo message:");
{
    const midi = newFile();
    midi.setTempo(480, 150);
    const [initial, faster] = midi.tracks[0].events.filter(
        (e) => e.statusByte === MIDIMessageTypes.setTempo
    );
    checkEqual(MIDIUtils.getTempo(initial), 120, "the initial tempo");
    checkEqual(MIDIUtils.getTempo(faster), 150, "the tempo of a later change");
    let threw = false;
    try {
        MIDIUtils.getTempo(MIDIUtils.reset(0, "gs"));
    } catch {
        threw = true;
    }
    check(threw, "another message throws");
}

console.info("User Drum Set bulk dump with one locked key:");
{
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
            .map((x) => x.value)
            .join(",");
    check(
        levelsOf(0) === "50" && levelsOf(36) === "86" && levelsOf(39) === "89",
        `the other keys keep their levels (${levelsOf(0)}, ${levelsOf(36)}, ${levelsOf(39)})`
    );
    check(
        levelsOf(38) === "100",
        `the locked key only gets its locked level (${levelsOf(38)})`
    );
    // The kept keys take the place of the dump, after the GS reset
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
    const keptKeys = entries
        .filter((x) => x.midiNote !== 38)
        .map((x) => x.midiNote);
    check(
        reset !== -1 &&
            reset < firstUserDrum &&
            keptKeys.every((key, i) => key === i + (i >= 38 ? 1 : 0)),
        `the kept keys come after the GS reset, in key order (reset ${reset}, first key message ${firstUserDrum})`
    );
}

console.info("Song exported with the User Drum lock:");
{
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
    check(
        entries.every((x) => x.midiNote !== 36),
        "the song's binding of a default key is removed"
    );
    const levels = entries
        .filter((x) => x.midiNote === 40 && x.parameter === "level")
        .map((x) => x.value)
        .join(",");
    check(levels === "70", `a changed key gets the locked value (${levels})`);
}

console.info("getUsedProgramsAndKeys log group:");
{
    let depth = 0;
    const original = SpessaLog.logFunctions;
    SpessaLog.logFunctions = {
        ...original,
        group: () => depth++,
        groupCollapsed: () => depth++,
        groupEnd: () => depth--
    };
    SpessaLog.setLogLevel(false, false, true);
    const midi = newFile();
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(480, 1, 0, 60);
    midi.flush();
    let error = "";
    try {
        // A bank without presets can't select anything
        midi.getUsedProgramsAndKeys(new BasicSoundBank());
    } catch (error_) {
        error = String(error_);
    }
    SpessaLog.setLogLevel(false, false, false);
    SpessaLog.logFunctions = original;
    check(
        error !== "" && depth === 0,
        `the log group closes when the search throws (${error}, open groups: ${depth})`
    );
}

// A User Drum change after the program change that selects the set is heard only from the next one,
// So the used keys are those of the set as it was committed
{
    const midi = newFile();
    const track = midi.tracks[1];
    track.pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "User Drum Setup",
                drumSet: 0,
                midiNote: 36,
                parameter: "sourceNoteNumber",
                value: 40
            },
            { ticks: 10 }
        )
    );
    midi.programChange(20, 1, 9, 64);
    track.pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "User Drum Setup",
                drumSet: 0,
                midiNote: 36,
                parameter: "sourceNoteNumber",
                value: 50
            },
            { ticks: 30 }
        )
    );
    midi.noteOn(40, 1, 9, 36, 100);
    midi.noteOff(100, 1, 9, 36);
    midi.flush();
    const used = midi.getUsedProgramsAndKeys(
        SoundBankLoader.fromArrayBuffer(BasicSoundBank.getSampleSoundBankFile())
    );
    const notes = [...used.values()].flatMap((keys) => [...keys.keys()]);
    check(
        notes.length === 1 && notes[0] === 40,
        `a User Drum change after the program change doesn't change the used keys (${notes.join(", ")})`
    );
}

// The analyzer reads GS and XG messages like the synthesizer: the checksum and F7 may be missing.
// A message cut off before its data is not a parameter change
{
    const type = (syx: number[]) => MIDIUtils.analyzeSysEx(syx)[0].type;
    check(
        type([0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 100]) !==
            "Other With Data",
        "a GS message without the checksum and F7 is analyzed"
    );
    check(
        type([0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 100, 0xf7]) !==
            "Other With Data",
        "a GS message without the checksum is analyzed"
    );
    check(
        type([0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 0xf7]) ===
            "Other With Data",
        "a GS message cut off before the data is not analyzed"
    );
    check(
        type([0x43, 0x10, 0x4c, 0x00, 0x00, 0x04, 0xf7]) === "Other With Data",
        "an XG message cut off before the data is not analyzed"
    );
    check(
        type([0x43, 0x30, 0x4c, 0x00, 0x00, 0x04, 100]) === "Other With Data",
        "an XG parameter request is not analyzed, even with a byte where the data would be"
    );
}

finish("midi_tools_test");
