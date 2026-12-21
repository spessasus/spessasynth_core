// Assertion tests for the MIDI state tracker, and checks that compare it with the synthesizer.
// Usage: npx tsx tests/midi/state_tracker_test.ts
import {
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIPatchTools,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";
import {
    MIDIStateTracker,
    type MIDIStateTrackerOptions
} from "../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { UserDrumSet } from "../../src/synthesizer/audio_engine/user_drum_set";
import { CONTROLLER_TABLE_SIZE } from "../../src/synthesizer/audio_engine/synth_constants";
import {
    channelParameterId,
    PART_PARAMETER_COUNT,
    PITCH_WHEEL_PARAMETER,
    POLY_MODE_PARAMETER,
    PRESSURE_PARAMETER
} from "../../src/midi/midi_tools/state_tracker/part_parameters";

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

const GM_ON = [0x7e, 0x7f, 0x09, 0x01, 0xf7];
const GM_OFF = [0x7e, 0x7f, 0x09, 0x02, 0xf7];
const GM2_ON = [0x7e, 0x7f, 0x09, 0x03, 0xf7];
const resetOf = (system: "gs" | "xg") => [...MIDIUtils.reset(0, system).data];

const sysex = (m: MIDIBuilder, ticks: number, track: number, data: number[]) =>
    m.addEvent(ticks, track, MIDIMessageTypes.systemExclusive, data);

const parse = (m: MIDIBuilder) => {
    m.flush();
    return BasicMIDI.fromArrayBuffer(m.writeMIDI());
};

// Walks the tracker over the timeline up to (not including) the stop index
function walk(
    tracker: MIDIStateTracker,
    midi: BasicMIDI,
    stop = midi.timeline.length
) {
    tracker.reset();
    for (let i = 0; i < stop; i++) {
        const { tr, ev } = midi.timeline[i];
        tracker.process(midi.tracks[tr].events[ev], tr);
    }
}

// Finds the timeline index of the first SysEx whose data starts with the bytes
function indexOfSysEx(midi: BasicMIDI, bytes: number[]) {
    return midi.timeline.findIndex(({ tr, ev }) => {
        const e = midi.tracks[tr].events[ev];
        return (
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            bytes.every((b, i) => e.data[i] === b)
        );
    });
}

// Processes events up to and including the timeline index, returns the result of that last event
function walkTo(tracker: MIDIStateTracker, midi: BasicMIDI, index: number) {
    tracker.reset();
    for (let i = 0; i < index; i++) {
        const { tr, ev } = midi.timeline[i];
        tracker.process(midi.tracks[tr].events[ev], tr);
    }
    const { tr, ev } = midi.timeline[index];
    return tracker.process(midi.tracks[tr].events[ev], tr);
}

const same = (a: readonly number[], b: number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);

// B01 (channel 16) listens to port A, sent from port B, which only has a note on channel 5
function rxPortLayerFile() {
    const m = new MIDIBuilder({ name: "rx port layer", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B setup", 1);
    sysex(m, 0, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.programChange(10, 1, 0, 21);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    // A note on port B keeps its channels in the song (the channel count does not follow Rx yet)
    m.noteOn(30, 2, 5, 60, 100);
    m.noteOff(480, 2, 5, 60);
    return parse(m);
}

// Step 1: unit checks

// Receivers follow Rx
{
    const m = new MIDIBuilder({ name: "rx", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    sysex(m, 10, 1, resetOf("gs"));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const rx = indexOfSysEx(midi, [0x41, 0x10, 0x42, 0x12, 0x40, 0x12]);
    walk(tracker, midi, rx + 1);
    const before = [...tracker.receiversOf(0)];
    walk(tracker, midi);
    check(
        "receivers follow Rx",
        same(before, [0, 1]) && same(tracker.receiversOf(0), [0]),
        `${before.join(",")} / ${tracker.receiversOf(0).join(",")}`
    );
}

// RX PORT layer: port B has a note, so the song has its channels
{
    const midi = rxPortLayerFile();
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    check(
        "RX PORT layer",
        tracker.parts.length === 32 &&
            tracker.parts[16].rxPort === 0 &&
            same(tracker.receiversOf(0), [0, 16]) &&
            tracker.soleChannelOf(16) === undefined &&
            tracker.soleChannelOf(0) === undefined &&
            tracker.soleChannelOf(17) === 17,
        `${tracker.parts[16]?.rxPort} ${tracker.receiversOf(0).join(",")} ${tracker.soleChannelOf(16)} ${tracker.soleChannelOf(0)} ${tracker.soleChannelOf(17)}`
    );
}

// Layer: part 11 listens to channel 0 too, a note reaches both parts and sets both portamento notes
{
    const m = new MIDIBuilder({ name: "layer", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x1a, 0x02, [0]));
    m.controllerChange(5, 1, 0, MIDIControllers.mainVolume, 50);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const seen = new Array<string>();
    tracker.reset();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (r.kind === "voice") seen.push(r.receivers.join("+"));
    }
    check(
        "layer",
        same(tracker.receiversOf(0), [0, 10]) &&
            seen.join(",") === "0+10,0+10,0+10" &&
            tracker.parts[0].portamentoNote === 60 &&
            tracker.parts[10].portamentoNote === 60 &&
            tracker.parts[10].controllers[MIDIControllers.mainVolume] ===
                50 << 7,
        `${seen.join(",")} ${tracker.parts[0].portamentoNote} ${tracker.parts[10].portamentoNote}`
    );
}

// Off values: GS 0x10 and above are OFF, an XG value 0x7f is OFF, XG 0x40 and RX PORT 4 are ignored
{
    const m = new MIDIBuilder({ name: "off values", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x1f, 0x02, [0x11]));
    sysex(m, 1, 1, MIDIUtils.xg(0x08, 0x02, 0x04, [0x7f]));
    sysex(m, 2, 1, MIDIUtils.xg(0x08, 0x03, 0x04, [0x40]));
    sysex(m, 2, 1, MIDIUtils.gs(0x00, 0x01, 0x04, [4]));
    m.noteOn(20, 1, 15, 60, 100);
    m.noteOff(480, 1, 15, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    const t = tracker.parts;
    check(
        "off values",
        t[15].rxChannel === -1 &&
            same(tracker.receiversOf(15), []) &&
            t[2].rxChannel === -1 &&
            t[3].rxChannel === 3 &&
            t[3].rxPort === 0 &&
            t[15].portamentoNote === -1,
        `${t[15].rxChannel} ${t[2].rxChannel} ${t[3].rxChannel} ${t[3].rxPort}`
    );
}

// Mid-song: Rx changes between two notes, the first reaches the old receivers and the second the new ones
{
    const m = new MIDIBuilder({ name: "mid-song", format: 1 });
    m.addTrack("A", 0);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    sysex(m, 200, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    sysex(m, 200, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
    m.noteOn(300, 1, 0, 62, 100);
    m.noteOff(400, 1, 0, 62);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const seen = new Array<string>();
    tracker.reset();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (r.kind === "voice" && e.statusByte >> 4 === 0x9)
            seen.push(r.receivers.join("+"));
    }
    check(
        "mid-song",
        seen.join(",") === "0,1" &&
            tracker.parts[0].portamentoNote === 60 &&
            tracker.parts[1].portamentoNote === 62,
        seen.join(",")
    );
}

// Resets: every reset puts a moved part back on its own channel and port
{
    const resets: [string, (m: MIDIBuilder, ticks: number) => void][] = [
        ["GS reset", (m, t) => sysex(m, t, 1, resetOf("gs"))],
        ["GM System On", (m, t) => sysex(m, t, 1, GM_ON)],
        ["GM2 System On", (m, t) => sysex(m, t, 1, GM2_ON)],
        ["XG System On", (m, t) => sysex(m, t, 1, resetOf("xg"))]
    ];
    for (const [name, reset] of resets) {
        const m = new MIDIBuilder({ name: "resets", format: 1 });
        m.addTrack("A", 0);
        m.addTrack("B", 1);
        // Part 1 listens to port B (channel 16), part 2 to channel 0, part 3 is OFF
        sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
        sysex(m, 0, 1, MIDIUtils.gs(0x00, 0x01, 0x01, [1]));
        sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0x10]));
        m.noteOn(5, 2, 0, 60, 100);
        m.noteOff(6, 2, 0, 60);
        reset(m, 10);
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
        const midi = parse(m);
        const tracker = new MIDIStateTracker(midi);
        const moved = indexOfSysEx(midi, [0x41, 0x10, 0x42, 0x12, 0x40, 0x13]);
        walk(tracker, midi, moved + 1);
        const t = tracker.parts;
        const isMoved =
            t[0].rxChannel === 16 &&
            t[0].rxPort === 1 &&
            t[1].rxChannel === 0 &&
            t[2].rxChannel === -1;
        walk(tracker, midi);
        check(
            `resets: ${name}`,
            isMoved &&
                t.every((p) => p.rxChannel === p.channel) &&
                t.every((p) => p.rxPort === p.channel >> 4) &&
                same(tracker.receiversOf(0), [0]),
            `${isMoved} ${t[0].rxChannel} ${t[0].rxPort} ${t[1].rxChannel} ${t[2].rxChannel}`
        );
    }
}

// A target at or above the channel count: the part receives nothing the song can send
{
    const m = new MIDIBuilder({ name: "past", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, MIDIUtils.gs(0x00, 0x01, 0x02, [1]));
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(480, 1, 1, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    check(
        "rx past the channels",
        midi.midiChannelCount === 16 &&
            tracker.parts[1].rxChannel === 17 &&
            same(tracker.receiversOf(1), []) &&
            tracker.soleChannelOf(1) === undefined &&
            tracker.parts[1].portamentoNote === -1,
        `${tracker.parts[1].rxChannel} ${tracker.soleChannelOf(1)}`
    );
}

// Sole: undefined for both parts of a layer, the moved channel for a moved part,
// And undefined for a part that listens to a device port that no port of the file addresses
{
    const m = new MIDIBuilder({ name: "sole moved", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 2);
    // Part 2 listens to channel 0 (layer with part 1), part 3 to channel 7 (part 8 is OFF),
    // Part 4 to port B, which no port of the file addresses
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [7]));
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x18, 0x02, [0x10]));
    sysex(m, 0, 1, MIDIUtils.gs(0x00, 0x01, 0x04, [1]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.noteOn(20, 2, 0, 60, 100);
    m.noteOff(480, 2, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    check(
        "sole moved",
        midi.midiChannelCount === 48 &&
            tracker.soleChannelOf(0) === undefined &&
            tracker.soleChannelOf(1) === undefined &&
            tracker.soleChannelOf(2) === 7 &&
            tracker.soleChannelOf(3) === undefined &&
            tracker.soleChannelOf(4) === 4 &&
            tracker.soleChannelOf(7) === undefined,
        [0, 1, 2, 3, 4, 7].map((p) => tracker.soleChannelOf(p)).join(",")
    );
}

// GM receives GS and XG part messages, it only ignores the channel bank selects and NRPN
{
    const m = new MIDIBuilder({ name: "gm sysex", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, GM_ON);
    sysex(m, 10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    sysex(m, 20, 1, GM_OFF);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const rx = indexOfSysEx(midi, [0x41, 0x10, 0x42, 0x12, 0x40, 0x12]);
    const result = walkTo(tracker, midi, rx);
    const action = result.sysExAction;
    const parts = result.parts.length;
    const analyzed = result.analyzed.length;
    const rxInGM = tracker.parts[1].rxChannel;
    const gmSystem = tracker.system;
    walk(tracker, midi);
    check(
        "gm sysex",
        gmSystem === "gm" &&
            action === "apply" &&
            parts === 1 &&
            rxInGM === 0 &&
            analyzed === 1 &&
            tracker.system === "gs" &&
            tracker.parts[1].rxChannel === 1,
        `${gmSystem} ${action} ${parts} ${rxInGM} ${tracker.system}`
    );
}

// Device ID
{
    const m = new MIDIBuilder({ name: "device id", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, GM_ON);
    // Device 0x10
    sysex(m, 10, 1, resetOf("gs"));
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi, { deviceID: 0x11 });
    const result = walkTo(tracker, midi, indexOfSysEx(midi, [0x41, 0x10]));
    const action = result.sysExAction;
    walk(tracker, midi);
    check(
        "device ID",
        action === "ignore" && tracker.system === "gm",
        `${action} ${tracker.system}`
    );
}

// Routing flag
{
    const m = new MIDIBuilder({ name: "routing", format: 1 });
    m.addTrack("A", 0);
    const routing = [
        // Rx
        MIDIUtils.gs(0x40, 0x12, 0x02, [0]),
        // RX PORT
        MIDIUtils.gs(0x00, 0x01, 0x12, [1]),
        // Drum map
        MIDIUtils.gs(0x40, 0x12, 0x15, [1]),
        // EFX assign
        MIDIUtils.gs(0x40, 0x42, 0x22, [1]),
        // EFX type
        MIDIUtils.gs(0x40, 0x03, 0x00, [0x01, 0x10]),
        // XG Rcv CHANNEL
        MIDIUtils.xg(0x08, 0x02, 0x04, [0x00]),
        // XG insertion 1 part number
        MIDIUtils.xg(0x03, 0x00, 0x0c, [0x00]),
        // XG variation part number
        MIDIUtils.xg(0x02, 0x01, 0x5b, [0x00]),
        // XG variation connection (insertion)
        MIDIUtils.xg(0x02, 0x01, 0x5a, [0x00])
    ];
    for (const [i, data] of routing.entries()) sysex(m, i, 1, data);
    // GS part volume
    sysex(m, 10, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
    m.controllerChange(11, 1, 0, MIDIControllers.mainVolume, 50);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const flags = new Array<boolean>();
    const kinds = new Array<string>();
    tracker.reset();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (!(
            e.statusByte === MIDIMessageTypes.systemExclusive ||
            e.statusByte === (MIDIMessageTypes.controllerChange as number)
        )) {
            continue;
        }

        flags.push(r.routingChanged);
        kinds.push(r.kind);
    }
    // The XG Rcv in GS mode applies too, it is routing
    check(
        "routing flag",
        same(
            flags.map((f) => (f ? 1 : 0)),
            [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]
        ) &&
            kinds.at(-1) === "voice" &&
            kinds[0] === "sysex",
        flags.join(",")
    );
}

// Part mode messages report the parts they made select a preset again: a GS map change does,
// The same map again doesn't, an XG part mode refused on the protected drum part doesn't
{
    const m = new MIDIBuilder({ name: "part mode parts", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [1]));
    m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [1]));
    m.systemExclusive(7, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(8, 1, MIDIUtils.xg(0x08, 0x09, 0x07, [0]));
    m.systemExclusive(9, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [2]));
    // Drums to melodic keeps the program
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const reported = new Array<string>();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (e.statusByte === MIDIMessageTypes.systemExclusive)
            reported.push(r.partModeParts.join(" "));
    }
    check(
        "part mode parts",
        reported.join(",") === ",10,,,,3,3",
        reported.join(",")
    );
}

// A drum setup message reaches the parts that use its map: the GS map 1 is drum part 10 (and part 11 after it
// Turns into a drum part on map 1), the XG drum setup 1 of parts 10 and 11 after the part mode
{
    const m = new MIDIBuilder({ name: "drum setup parts", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x41, 0x04, 36, [100]));
    m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x1b, 0x15, [1]));
    m.systemExclusive(7, 1, MIDIUtils.gs(0x41, 0x04, 36, [90]));
    m.systemExclusive(8, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(9, 1, MIDIUtils.xg(0x08, 0x0b, 0x07, [0x02]));
    m.systemExclusive(10, 1, MIDIUtils.xg(0x30, 36, 0x04, [90]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const reported = new Array<string>();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            r.analyzed.some((a) => a.type === "Map Drum Setup")
        )
            reported.push(r.parts.join(" "));
    }
    check(
        "drum setup parts",
        reported.join(",") === "9,9 11,9 11",
        reported.join(",")
    );
}

// Replace system
{
    const m = new MIDIBuilder({ name: "replace", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, resetOf("gs"));
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi, { replaceSystem: () => "xg" });
    walk(tracker, midi);
    // The starting system is replaced too
    const fresh = new MIDIStateTracker(midi, {
        system: "gs",
        replaceSystem: (s) => (s === "gs" ? "gm2" : s)
    });
    check(
        "replace system",
        tracker.system === "xg" &&
            tracker.parts[9].patch.bankMSB === 127 &&
            fresh.system === "gm2",
        `${tracker.system} ${fresh.system}`
    );
}

// Dropped: a file's F5 is ignored, a voice message on a port without the song's channels reaches nothing
{
    const m = new MIDIBuilder({ name: "dropped", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("silent B", 1);
    sysex(m, 0, 1, [0xf5, 0x02, 0xf7]);
    m.controllerChange(1, 2, 0, MIDIControllers.mainVolume, 10);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    tracker.reset();
    const seen = new Array<string>();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (e.statusByte === MIDIMessageTypes.systemExclusive)
            seen.push(`${r.kind} ${r.sysExAction} ${r.analyzed.length}`);
        if (tr === 2 && r.kind === "voice")
            seen.push(`voice ${r.channel} ${r.receivers.length}`);
    }
    check(
        "dropped",
        midi.midiChannelCount === 16 &&
            seen.join(",") === "sysex ignore 0,voice -1 0" &&
            tracker.parts[0].controllers[MIDIControllers.mainVolume] ===
                100 << 7,
        seen.join(",")
    );
}

// Channel: a dropped voice message has channel -1, one that no part listens to keeps its channel
{
    const m = new MIDIBuilder({ name: "channel", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("silent B", 1);
    // Part 1 (channel 0) Rx OFF
    sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
    m.controllerChange(1, 1, 0, MIDIControllers.mainVolume, 50);
    m.controllerChange(2, 2, 3, MIDIControllers.mainVolume, 10);
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(480, 1, 1, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    const seen = new Array<string>();
    for (const { tr, ev } of midi.timeline) {
        const e = midi.tracks[tr].events[ev];
        const r = tracker.process(e, tr);
        if (r.kind === "voice" && e.statusByte >> 4 === 0xb)
            seen.push(`${r.channel}:${r.receivers.length}`);
    }
    check(
        "voice channel",
        midi.midiChannelCount === 16 &&
            seen.join(",") === "0:0,-1:0" &&
            tracker.parts[0].controllers[MIDIControllers.mainVolume] ===
                100 << 7,
        seen.join(",")
    );
}

// Sole channel: a part's own channel, unless it is on a device port that no file port addresses.
// Notes on ports 0 and 2 keep port 2 on C, so B is in the song's channels without a port of the file
{
    const m = new MIDIBuilder({ name: "sole", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 2);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.noteOn(20, 2, 0, 60, 100);
    m.noteOff(480, 2, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    check(
        "sole channel on an unnamed port",
        midi.midiChannelCount === 48 &&
            tracker.soleChannelOf(1) === 1 &&
            tracker.soleChannelOf(17) === undefined &&
            tracker.soleChannelOf(33) === 33 &&
            tracker.soleChannelOf(48) === undefined,
        `${midi.midiChannelCount} ${tracker.soleChannelOf(1)} ${tracker.soleChannelOf(17)} ${tracker.soleChannelOf(33)}`
    );
}

// Reset event: a system reset (FF) changes nothing, the sequencer ignores it (a file can't hold one)
{
    const m = new MIDIBuilder({ name: "reset event", format: 1 });
    m.addTrack("A", 0);
    sysex(m, 0, 1, resetOf("xg"));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    const xg = tracker.system;
    const r = tracker.process(
        new MIDIMessage(500, MIDIMessageTypes.reset, new Uint8Array(0)),
        1
    );
    check(
        "reset event",
        xg === "xg" &&
            r.kind === "other" &&
            r.sysExAction === undefined &&
            tracker.system === "xg",
        `${xg} ${r.kind} ${r.sysExAction} ${tracker.system}`
    );
}

// Locked Rx: part 2 locked to channel 0 and part 16 to channel 3 (port A) start there, ignore the file's Rx CHANNEL
// And RX PORT (nothing noted as written, no routing change) and keep both through a reset. Part 5 is unlocked
{
    const m = new MIDIBuilder({ name: "locked rx", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    sysex(m, 0, 1, resetOf("gs"));
    // Part 2 to channel 5, part 16 to port B, part 5 to channel 7
    sysex(m, 10, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [5]));
    sysex(m, 11, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
    sysex(m, 12, 1, MIDIUtils.gs(0x40, 0x16, 0x02, [7]));
    sysex(m, 20, 1, resetOf("gs"));
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.noteOn(30, 2, 5, 60, 100);
    m.noteOff(480, 2, 5, 60);
    const midi = parse(m);
    const tracker = new MIDIStateTracker(midi, {
        lockedRx: new Map([
            [2, 0],
            [16, 3]
        ])
    });
    const start = [tracker.parts[2].rxChannel, tracker.parts[16].rxChannel];
    const rx = indexOfSysEx(midi, [0x41, 0x10, 0x42, 0x12, 0x40, 0x13]);
    const ignored = walkTo(tracker, midi, rx);
    const ignoredRoute = ignored.routingChanged;
    const ignoredWrites = ignored.written.length;
    const rxPort = indexOfSysEx(midi, [0x41, 0x10, 0x42, 0x12, 0x00, 0x01]);
    walk(tracker, midi, rxPort + 1);
    const afterMoves = [
        tracker.parts[2].rxChannel,
        tracker.parts[16].rxChannel,
        tracker.parts[16].rxPort
    ];
    const rx5 = indexOfSysEx(midi, [0x41, 0x10, 0x42, 0x12, 0x40, 0x16]);
    walk(tracker, midi, rx5 + 1);
    const unlocked = tracker.parts[5].rxChannel;
    walk(tracker, midi);
    check(
        "locked rx: start, ignored messages, reset",
        same(start, [0, 3]) &&
            !ignoredRoute &&
            ignoredWrites === 0 &&
            same(afterMoves, [0, 3, 0]) &&
            unlocked === 7 &&
            same(tracker.receiversOf(0), [0, 2]) &&
            same(tracker.receiversOf(3), [3, 16]) &&
            tracker.parts[16].rxPort === 0 &&
            tracker.parts[5].rxChannel === 5,
        `start ${start.join(",")}, routing ${ignoredRoute}, written ${ignoredWrites}, ` +
            `after moves ${afterMoves.join(",")}, part 5 ${unlocked}, ` +
            `receivers ${tracker.receiversOf(0).join(",")} / ${tracker.receiversOf(3).join(",")}`
    );
}

// Step 2: compare with the synthesizer

// A bank built in code: melodic 0:0:0, 8:0:0 (bank 8) and 0:0:16, GM/GS kits 0 and 16, an XG kit and a GM2 kit
function makeTestBank() {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
    const patches: [number, number, number, boolean][] = [
        [0, 0, 0, false],
        [8, 0, 0, false],
        [0, 0, 16, false],
        [0, 0, 0, true],
        [0, 0, 16, true],
        [127, 0, 0, false],
        [120, 0, 0, false]
    ];
    for (const [bankMSB, bankLSB, program, isGMGSDrum] of patches) {
        const preset = new BasicPreset(bank);
        preset.name = `${bankMSB}:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
        preset.bankMSB = bankMSB;
        preset.bankLSB = bankLSB;
        preset.program = program;
        preset.isGMGSDrum = isGMGSDrum;
        preset.createZone(inst);
        bank.addPresets([preset]);
    }
    bank.flush();
    return bank;
}
const bank = makeTestBank();
check(
    "helper bank is XG with an XG kit",
    bank.isXGBank &&
        bank.presets.some((p) => p.bankMSB === 127 && p.isDrum) &&
        bank.presets.some((p) => p.bankMSB === 120 && p.isDrum)
);

interface ProtectedChannel {
    activeToneMap: number;
    lastParameterIsRegistered: boolean;
    lastPortamentoNote: number;
    lastMonoNote: number;
}

// Plays every event of the file into a synth through the sequencer's playback dispatch, up to where a seek to the end
// Stops, walks the tracker to the same index and returns the differences.
// Not a seek: a seek takes the note state from its own tracker, so it couldn't show a tracker mistake
function synthDiffs(
    midi: BasicMIDI,
    withBank: boolean,
    options: Partial<MIDIStateTrackerOptions>,
    prepare?: (synth: SpessaSynthProcessor) => void
) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    if (withBank) synth.soundBankManager.addSoundBank(bank, "main");
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([midi]);
    seq.pause();
    // Host settings like locks, once the song's channels exist
    prepare?.(synth);
    const internal = seq as unknown as {
        seekStopIndex: (time: number, ticks: number | undefined) => number;
        processEvent: (event: MIDIMessage, track: number) => void;
    };
    const stop = internal.seekStopIndex(midi.duration, undefined);
    const tracker = new MIDIStateTracker(midi, options);
    tracker.reset();
    const synthTable = synth as unknown as {
        receiversOf: (channel: number) => { channel: number }[];
    };
    const tableDiffs = new Array<string>();
    for (let i = 0; i < stop; i++) {
        const { tr, ev } = midi.timeline[i];
        const event = midi.tracks[tr].events[ev];
        internal.processEvent(event, tr);
        tracker.process(event, tr);
        // The receive tables must agree after every event, not only at the end of the song
        for (let c = 0; c < midi.midiChannelCount; c++) {
            const mine = tracker.receiversOf(c).join(",");
            const theirs = synthTable
                .receiversOf(c)
                .map((ch) => ch.channel)
                .join(",");
            if (mine !== theirs)
                tableDiffs.push(
                    `event ${i} channel ${c}: tracker [${mine}], synth [${theirs}]`
                );
        }
    }
    return [
        ...compareStates(tracker, synth, midi.midiChannelCount),
        ...tableDiffs.slice(0, 4)
    ];
}

function compareStates(
    tracker: MIDIStateTracker,
    synth: SpessaSynthProcessor,
    count: number
) {
    const diffs = new Array<string>();
    const diff = (
        what: string,
        a: number | boolean | string,
        b: number | boolean | string
    ) => {
        if (a !== b)
            diffs.push(`${what}: tracker ${String(a)}, synth ${String(b)}`);
    };
    diff("system", tracker.system, synth.midiParameters.system);
    diff(
        "master key shift",
        tracker.masterKeyShift,
        synth.midiParameters.keyShift
    );
    diff("part count", tracker.parts.length, count);
    for (let p = 0; p < count; p++) {
        const t = tracker.parts[p];
        const ch = synth.midiChannels[p];
        const hidden = ch as unknown as ProtectedChannel;
        diff(`${p} bank MSB`, t.patch.bankMSB, ch.patch.bankMSB);
        diff(`${p} bank LSB`, t.patch.bankLSB, ch.patch.bankLSB);
        diff(`${p} program`, t.patch.program, ch.patch.program);
        diff(`${p} GM/GS drum`, t.patch.isGMGSDrum, ch.patch.isGMGSDrum);
        diff(`${p} drum flag`, t.drumFlag, ch.drumChannel);
        diff(`${p} drum map`, t.drumMap, ch.midiParameters.drumMap);
        diff(`${p} rx channel`, t.rxChannel, ch.midiParameters.rxChannel);
        diff(`${p} rx port`, t.rxPort, ch.rxPort);
        diff(`${p} key shift`, t.keyShift, ch.midiParameters.keyShift);
        diff(`${p} fine tune`, t.fineTune, ch.midiParameters.fineTune);
        diff(`${p} tone map 0`, t.toneMap0, ch.midiParameters.toneMap0);
        diff(
            `${p} pitch offset fine`,
            t.pitchOffsetFine,
            ch.midiParameters.pitchOffsetFine
        );
        diff(`${p} tone map in effect`, t.activeToneMap, hidden.activeToneMap);
        diff(`${p} pitch wheel`, t.pitchWheel, ch.midiParameters.pitchWheel);
        diff(`${p} pressure`, t.pressure, ch.midiParameters.pressure);
        for (let cc = 0; cc < CONTROLLER_TABLE_SIZE; cc++)
            diff(`${p} CC ${cc}`, t.controllers[cc], ch.midiControllers[cc]);
        diff(
            `${p} registered`,
            t.isRegistered,
            hidden.lastParameterIsRegistered
        );
        if (!ch.drumChannel)
            diff(
                `${p} portamento note`,
                t.portamentoNote,
                hidden.lastPortamentoNote
            );
        const userDrum =
            ch.preset instanceof UserDrumSet
                ? synth.soundBankManager.userDrumSets.indexOf(ch.preset)
                : -1;
        diff(`${p} user drum set`, t.userDrumSet, userDrum);
        diff(`${p} has preset`, t.hasPreset, ch.preset !== undefined);
        diff(`${p} poly mode`, t.polyMode, ch.midiParameters.polyMode);
        diff(`${p} mono note`, t.lastMonoNote, hidden.lastMonoNote);
    }
    return diffs;
}

const bankOptions: Partial<MIDIStateTrackerOptions> = {
    getPreset: (p, s, c10) =>
        MIDIPatchTools.selectPatch(bank.presets, p, s, c10)
};

const cases: [string, () => BasicMIDI][] = [
    [
        "rx off then rx port",
        () => {
            const m = new MIDIBuilder({ name: "rx off port", format: 1 });
            m.addTrack("A", 0);
            m.addTrack("B", 1);
            // Part 2 is OFF, RX PORT 1 keeps it OFF. Part 3 listens to channel 3, RX PORT 1 gives channel 19
            sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x10]));
            sysex(m, 1, 1, MIDIUtils.gs(0x00, 0x01, 0x02, [1]));
            sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [3]));
            sysex(m, 3, 1, MIDIUtils.gs(0x00, 0x01, 0x03, [1]));
            m.programChange(5, 2, 3, 20);
            m.controllerChange(6, 2, 3, MIDIControllers.mainVolume, 60);
            m.noteOn(20, 2, 3, 60, 100);
            m.noteOff(480, 2, 3, 60);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 1, 60);
            return parse(m);
        }
    ],
    [
        "rx past the channels",
        () => {
            const m = new MIDIBuilder({ name: "rx past", format: 1 });
            m.addTrack("A", 0);
            // The song has 16 channels, part 2 listens to port B and receives nothing
            sysex(m, 0, 1, MIDIUtils.gs(0x00, 0x01, 0x02, [1]));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0x05]));
            m.controllerChange(5, 1, 1, MIDIControllers.mainVolume, 60);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 1, 60);
            return parse(m);
        }
    ],
    [
        "gs rx after xg and xg rcv after gs",
        () => {
            const m = new MIDIBuilder({ name: "mixed rx", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, resetOf("xg"));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.noteOn(5, 1, 0, 60, 100);
            m.noteOff(6, 1, 0, 60);
            sysex(m, 10, 1, resetOf("gs"));
            sysex(m, 11, 1, MIDIUtils.xg(0x08, 0x03, 0x04, [0x00]));
            m.programChange(12, 1, 0, 9);
            m.noteOn(20, 1, 0, 62, 100);
            m.noteOff(480, 1, 0, 62);
            return parse(m);
        }
    ],
    [
        "layer programs from part sysex",
        () => {
            const m = new MIDIBuilder({ name: "layer programs", format: 1 });
            m.addTrack("A", 0);
            // Part 11 layers part 1, each gets its own program from the GS tone number
            sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x1a, 0x02, [0]));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x11, 0x00, [0, 5]));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x1a, 0x00, [8, 16]));
            m.controllerChange(5, 1, 0, MIDIControllers.pan, 20);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "rx after reset",
        () => {
            const m = new MIDIBuilder({ name: "rx after reset", format: 1 });
            m.addTrack("A", 0);
            // Part 2 (channel 1) listens to channel 0, part 3 (channel 2) to nothing
            sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            sysex(m, 0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0x10]));
            m.controllerChange(5, 1, 0, MIDIControllers.mainVolume, 50);
            m.programChange(6, 1, 0, 16);
            sysex(m, 10, 1, resetOf("gs"));
            m.controllerChange(15, 1, 0, MIDIControllers.pan, 20);
            m.programChange(16, 1, 1, 16);
            sysex(m, 17, 1, MIDIUtils.gs(0x40, 0x14, 0x02, [0x01]));
            m.controllerChange(18, 1, 1, MIDIControllers.expression, 90);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "rx port",
        () => {
            const m = new MIDIBuilder({ name: "rx port", format: 1 });
            m.addTrack("A", 0);
            m.addTrack("B", 1);
            // B01 listens to port A from port B, B02 to port D (value 3) of the group
            sysex(m, 0, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
            sysex(m, 0, 2, MIDIUtils.gs(0x00, 0x01, 0x12, [3]));
            // A value above 3 is ignored
            sysex(m, 0, 2, MIDIUtils.gs(0x00, 0x01, 0x13, [4]));
            // Rx of B01 on the port it listens to (block A from port B)
            sysex(m, 1, 2, MIDIUtils.gs(0x40, 0x11, 0x02, [0x05]));
            m.programChange(10, 1, 5, 16);
            m.controllerChange(11, 1, 5, MIDIControllers.mainVolume, 77);
            m.noteOn(20, 1, 5, 60, 100);
            m.noteOn(20, 2, 2, 60, 100);
            m.noteOff(480, 1, 5, 60);
            m.noteOff(480, 2, 2, 60);
            // A GS reset puts everything back
            sysex(m, 500, 1, resetOf("gs"));
            sysex(m, 510, 2, MIDIUtils.gs(0x00, 0x01, 0x14, [0]));
            m.noteOn(520, 1, 0, 60, 100);
            m.noteOff(600, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "xg rcv channel",
        () => {
            const m = new MIDIBuilder({ name: "xg rcv channel", format: 1 });
            m.addTrack("A", 0);
            m.addTrack("B", 1);
            sysex(m, 0, 1, resetOf("xg"));
            // XG part 3 receives channel 0 and part 5 is OFF, an XG value 0x40 is ignored
            sysex(m, 1, 1, MIDIUtils.xg(0x08, 0x03, 0x04, [0x00]));
            sysex(m, 1, 1, MIDIUtils.xg(0x08, 0x05, 0x04, [0x7f]));
            sysex(m, 1, 1, MIDIUtils.xg(0x08, 0x06, 0x04, [0x40]));
            m.programChange(5, 1, 0, 16);
            m.controllerChange(6, 1, 0, MIDIControllers.mainVolume, 70);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOn(20, 1, 5, 62, 100);
            m.noteOn(20, 2, 0, 64, 100);
            m.noteOff(480, 1, 0, 60);
            m.noteOff(480, 1, 5, 62);
            m.noteOff(480, 2, 0, 64);
            return parse(m);
        }
    ],
    [
        "gm sysex",
        () => {
            const m = new MIDIBuilder({ name: "gm sysex", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, GM_ON);
            // GM receives the GS and XG part messages: a part key shift, an XG part volume
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x12, 0x16, [0x45]));
            sysex(m, 2, 1, MIDIUtils.xg(0x08, 0x03, 0x0b, [30]));
            sysex(m, 3, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [30]));
            // GM ignores bank selects
            m.controllerChange(4, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(5, 1, 0, 0);
            // Block B mode set from port A still passes in GM (it is a reset)
            sysex(m, 10, 1, GM_OFF);
            m.controllerChange(11, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(12, 1, 0, 0);
            sysex(m, 13, 1, MIDIUtils.gs(0x40, 0x13, 0x16, [0x3e]));
            sysex(m, 14, 1, GM_ON);
            sysex(m, 15, 1, MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "xg drums",
        () => {
            const m = new MIDIBuilder({ name: "xg drums", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, resetOf("xg"));
            // Part 3 picks the XG kit by the bank
            m.controllerChange(1, 1, 3, MIDIControllers.bankSelect, 127);
            m.programChange(2, 1, 3, 0);
            // The drum part protect refuses a melodic bank and the melodic part mode on part 10
            m.controllerChange(3, 1, 9, MIDIControllers.bankSelect, 0);
            m.programChange(4, 1, 9, 16);
            sysex(m, 5, 1, MIDIUtils.xg(0x08, 0x09, 0x07, [0x00]));
            // Part mode drums on part 5, then melodic again on part 6
            sysex(m, 6, 1, MIDIUtils.xg(0x08, 0x04, 0x07, [0x02]));
            sysex(m, 7, 1, MIDIUtils.xg(0x08, 0x05, 0x07, [0x01]));
            sysex(m, 8, 1, MIDIUtils.xg(0x08, 0x05, 0x07, [0x00]));
            // An XG part SysEx bank select and program change
            sysex(m, 9, 1, MIDIUtils.xg(0x08, 0x06, 0x01, [127]));
            sysex(m, 9, 1, MIDIUtils.xg(0x08, 0x06, 0x03, [0]));
            // The SFX kit bank on part 8, and a set drum flag that XG ignores
            m.controllerChange(10, 1, 7, MIDIControllers.bankSelect, 126);
            m.programChange(11, 1, 7, 0);
            sysex(m, 12, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [0x01]));
            // XG master transpose
            sysex(m, 13, 1, MIDIUtils.xg(0x00, 0x00, 0x06, [0x42]));
            m.noteOn(20, 1, 3, 36, 100);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 3, 36);
            m.noteOff(480, 1, 1, 60);
            return parse(m);
        }
    ],
    [
        "gm2 channel 10",
        () => {
            const m = new MIDIBuilder({ name: "gm2", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, GM2_ON);
            m.controllerChange(1, 1, 9, MIDIControllers.bankSelect, 121);
            m.programChange(2, 1, 9, 0);
            m.controllerChange(3, 1, 3, MIDIControllers.bankSelect, 120);
            m.programChange(4, 1, 3, 0);
            m.controllerChange(5, 1, 4, MIDIControllers.bankSelect, 126);
            m.programChange(6, 1, 4, 16);
            m.noteOn(20, 1, 9, 60, 100);
            m.noteOff(480, 1, 9, 60);
            return parse(m);
        }
    ],
    [
        "gs part mode",
        () => {
            const m = new MIDIBuilder({ name: "gs part mode", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, resetOf("gs"));
            m.controllerChange(1, 1, 2, MIDIControllers.bankSelect, 8);
            m.programChange(1, 1, 2, 16);
            sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0x01]));
            sysex(m, 3, 1, MIDIUtils.gs(0x40, 0x14, 0x15, [0x02]));
            sysex(m, 4, 1, MIDIUtils.gs(0x40, 0x14, 0x15, [0x01]));
            sysex(m, 5, 1, MIDIUtils.gs(0x40, 0x15, 0x15, [0x02]));
            sysex(m, 6, 1, MIDIUtils.gs(0x40, 0x15, 0x15, [0x00]));
            sysex(m, 7, 1, MIDIUtils.gs(0x40, 0x10, 0x15, [0x00]));
            // A GS tone number with the bank only, and one with the program
            sysex(m, 8, 1, MIDIUtils.gs(0x40, 0x16, 0x00, [0x08]));
            sysex(m, 9, 1, MIDIUtils.gs(0x40, 0x17, 0x00, [0x08, 0x10]));
            // Part key shift and the tone map (bank LSB)
            sysex(m, 10, 1, MIDIUtils.gs(0x40, 0x18, 0x16, [0x45]));
            sysex(m, 11, 1, MIDIUtils.gs(0x40, 0x19, 0x40, [0x01]));
            m.noteOn(20, 1, 2, 36, 100);
            m.noteOff(480, 1, 2, 36);
            return parse(m);
        }
    ],
    [
        "rp15",
        () => {
            const m = new MIDIBuilder({ name: "rp15", format: 1 });
            m.addTrack("A", 0);
            m.registeredParameter(0, 1, 0, 2, 70 << 7);
            m.controllerChange(1, 1, 0, MIDIControllers.modulationWheel, 100);
            m.controllerChange(1, 1, 0, MIDIControllers.sustainPedal, 127);
            m.controllerChange(1, 1, 0, MIDIControllers.modulationWheelLSB, 9);
            m.pitchWheel(2, 1, 0, 1000);
            m.channelPressure(2, 1, 0, 50);
            m.controllerChange(3, 1, 0, MIDIControllers.resetAllControllers, 0);
            // The selection is null after RP-15, the data entry does nothing
            m.controllerChange(4, 1, 0, MIDIControllers.dataEntryMSB, 80);
            // An NRPN selection on channel 1, then RP-15 makes it an RPN again
            m.controllerChange(
                5,
                1,
                1,
                MIDIControllers.nonRegisteredParameterMSB,
                1
            );
            m.controllerChange(
                5,
                1,
                1,
                MIDIControllers.nonRegisteredParameterLSB,
                0x20
            );
            m.controllerChange(6, 1, 1, MIDIControllers.dataEntryMSB, 30);
            m.controllerChange(7, 1, 1, MIDIControllers.resetAllControllers, 0);
            // An NRPN left selected on channel 2 with a data entry LSB, through a GS reset
            m.controllerChange(
                8,
                1,
                2,
                MIDIControllers.registeredParameterMSB,
                0
            );
            m.controllerChange(
                8,
                1,
                2,
                MIDIControllers.registeredParameterLSB,
                2
            );
            m.controllerChange(9, 1, 2, MIDIControllers.dataEntryMSB, 70);
            m.controllerChange(9, 1, 2, MIDIControllers.dataEntryLSB, 5);
            m.controllerChange(
                10,
                1,
                3,
                MIDIControllers.nonRegisteredParameterMSB,
                1
            );
            m.controllerChange(
                10,
                1,
                3,
                MIDIControllers.nonRegisteredParameterLSB,
                0x21
            );
            m.controllerChange(10, 1, 3, MIDIControllers.dataEntryMSB, 90);
            m.controllerChange(11, 1, 3, MIDIControllers.dataEntryLSB, 3);
            sysex(m, 12, 1, resetOf("gs"));
            m.controllerChange(
                13,
                1,
                4,
                MIDIControllers.nonRegisteredParameterMSB,
                1
            );
            m.controllerChange(
                13,
                1,
                4,
                MIDIControllers.nonRegisteredParameterLSB,
                0x63
            );
            m.controllerChange(13, 1, 4, MIDIControllers.dataEntryMSB, 10);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "user drums",
        () => {
            const m = new MIDIBuilder({ name: "user drums", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, resetOf("gs"));
            m.programChange(1, 1, 9, 64);
            // Part 11 becomes a drum part, bank LSB 1 (SC-55 map) refuses the user drum set
            sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [0x01]));
            m.controllerChange(3, 1, 10, MIDIControllers.bankSelectLSB, 1);
            m.programChange(4, 1, 10, 64);
            // Part 12 picks set 2, then the kit program 16 that the bank has
            sysex(m, 5, 1, MIDIUtils.gs(0x40, 0x1b, 0x15, [0x02]));
            m.programChange(6, 1, 11, 65);
            sysex(m, 7, 1, MIDIUtils.gs(0x40, 0x1c, 0x15, [0x01]));
            m.programChange(8, 1, 12, 65);
            m.programChange(9, 1, 12, 16);
            m.noteOn(20, 1, 9, 36, 100);
            m.noteOff(480, 1, 9, 36);
            return parse(m);
        }
    ],
    [
        "per group",
        () => {
            const m = new MIDIBuilder({ name: "per group", format: 1 });
            m.addTrack("A", 0);
            m.addTrack("F", 5);
            sysex(m, 0, 1, resetOf("xg"));
            // XG part 0x11 from port 5 is the second port of its group
            sysex(m, 1, 2, MIDIUtils.xg(0x08, 0x11, 0x03, [16]));
            sysex(m, 1, 2, MIDIUtils.xg(0x08, 0x12, 0x0b, [50]));
            sysex(m, 2, 2, MIDIUtils.xg(0x08, 0x13, 0x08, [0x3a]));
            // GS block B from port 5 (position B of its pair) reaches the port before it
            sysex(m, 3, 2, MIDIUtils.gs(0x50, 0x11, 0x19, [33]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOn(20, 2, 1, 60, 100);
            m.noteOff(480, 1, 0, 60);
            m.noteOff(480, 2, 1, 60);
            return parse(m);
        }
    ],
    [
        "nrpn in gm",
        () => {
            const m = new MIDIBuilder({ name: "nrpn gm", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, GM_ON);
            m.nonRegisteredParameter(1, 1, 0, (1 << 7) | 0x20, 100 << 7);
            m.registeredParameter(2, 1, 1, 2, 66 << 7);
            sysex(m, 3, 1, GM_OFF);
            m.nonRegisteredParameter(4, 1, 2, (1 << 7) | 0x20, 90 << 7);
            m.nonRegisteredParameter(4, 1, 3, (1 << 7) | 0x08, 30 << 7);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "bank select and nrpn in gm",
        () => {
            const m = new MIDIBuilder({ name: "gm banks", format: 1 });
            m.addTrack("A", 0);
            sysex(m, 0, 1, GM_ON);
            // The receive switch messages are ignored: GS Rx.NRPN and Rx.BANK SELECT on part 1,
            // XG Rcv NRPN and Rcv BANK SELECT on part 3. GM still ignores their NRPN and bank selects
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x11, 0x0a, [1]));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x11, 0x23, [1]));
            sysex(m, 1, 1, MIDIUtils.xg(0x08, 0x02, 0x37, [1]));
            sysex(m, 1, 1, MIDIUtils.xg(0x08, 0x02, 0x40, [1]));
            for (const channel of [0, 1, 2]) {
                m.nonRegisteredParameter(
                    2,
                    1,
                    channel,
                    (1 << 7) | 0x20,
                    (40 + channel) << 7
                );
                m.controllerChange(
                    3,
                    1,
                    channel,
                    MIDIControllers.bankSelect,
                    8
                );
                m.controllerChange(
                    3,
                    1,
                    channel,
                    MIDIControllers.bankSelectLSB,
                    1
                );
                m.programChange(4, 1, channel, 16);
            }
            // The bank SysEx are written in GM: XG bank select MSB and LSB on part 7,
            // The GS tone number and tone map on part 8, a program change keeps the stored bank
            sysex(m, 5, 1, MIDIUtils.xg(0x08, 0x06, 0x01, [8]));
            sysex(m, 5, 1, MIDIUtils.xg(0x08, 0x06, 0x02, [1]));
            m.programChange(6, 1, 6, 16);
            sysex(m, 7, 1, MIDIUtils.gs(0x40, 0x18, 0x00, [8, 16]));
            sysex(m, 7, 1, MIDIUtils.gs(0x40, 0x48, 0x00, [1]));
            m.controllerChange(8, 1, 7, MIDIControllers.bankSelect, 0);
            m.programChange(8, 1, 7, 0);
            // GM2 System On: bank select and NRPN are received
            sysex(m, 10, 1, GM2_ON);
            m.nonRegisteredParameter(11, 1, 4, (1 << 7) | 0x20, 30 << 7);
            m.controllerChange(12, 1, 4, MIDIControllers.bankSelect, 121);
            m.programChange(13, 1, 4, 16);
            m.noteOn(40, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "gs exit",
        () => {
            const m = new MIDIBuilder({ name: "gs exit", format: 1 });
            m.addTrack("A", 0);
            // GM, then GS exit: a GS reset, so the bank select is received again
            sysex(m, 0, 1, GM_ON);
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [0x7f]));
            m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(3, 1, 0, 16);
            m.noteOn(10, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "portamento and key shift",
        () => {
            const m = new MIDIBuilder({ name: "portamento", format: 1 });
            m.addTrack("A", 0);
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoControl, 50);
            m.noteOn(1, 1, 1, 62, 100);
            // GS master key shift +10 and the part's key shift +6 push note 120 out of range
            sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x00, 0x05, [74]));
            m.registeredParameter(3, 1, 2, 2, 70 << 7);
            m.noteOn(4, 1, 2, 64, 100);
            m.noteOn(5, 1, 2, 120, 100);
            // A velocity 0 note on is a note off
            m.noteOn(6, 1, 3, 70, 0);
            sysex(m, 7, 1, MIDIUtils.deviceControl(0x04, [0x00, 0x3e]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "mono mode",
        () => {
            const m = new MIDIBuilder({ name: "mono", format: 1 });
            m.addTrack("A", 0);
            // Mono on channel 0: release the sounding key while two are held, the highest plays again
            m.controllerChange(0, 1, 0, MIDIControllers.monoModeOn, 1);
            m.noteOn(1, 1, 0, 50, 100);
            m.noteOn(2, 1, 0, 60, 100);
            m.noteOn(3, 1, 0, 55, 100);
            m.noteOff(4, 1, 0, 55);
            // Channel 1: the GS mono SysEx, released keys of other notes change nothing
            sysex(m, 5, 1, MIDIUtils.gs(0x40, 0x12, 0x13, [0x00]));
            m.noteOn(6, 1, 1, 40, 100);
            m.noteOn(7, 1, 1, 45, 100);
            m.noteOn(8, 1, 1, 42, 100);
            m.noteOff(9, 1, 1, 45);
            m.noteOn(10, 1, 1, 47, 0);
            // Channel 2: mono, all notes off releases every key
            m.controllerChange(11, 1, 2, MIDIControllers.monoModeOn, 0);
            m.noteOn(12, 1, 2, 70, 100);
            m.noteOn(13, 1, 2, 72, 100);
            m.controllerChange(14, 1, 2, MIDIControllers.allNotesOff, 0);
            m.noteOn(15, 1, 2, 74, 100);
            m.noteOff(16, 1, 2, 74);
            // Channel 3 holds keys through an XG reset, which releases them
            m.controllerChange(17, 1, 3, MIDIControllers.monoModeOn, 1);
            m.noteOn(18, 1, 3, 60, 100);
            m.noteOn(19, 1, 3, 64, 100);
            sysex(m, 20, 1, resetOf("xg"));
            // Channel 4: the XG mono SysEx keeps the held keys and the table
            m.controllerChange(21, 1, 4, MIDIControllers.monoModeOn, 1);
            m.noteOn(22, 1, 4, 60, 100);
            m.noteOn(23, 1, 4, 64, 100);
            sysex(m, 24, 1, MIDIUtils.xg(0x08, 0x04, 0x05, [0x00]));
            m.noteOn(25, 1, 4, 67, 100);
            m.noteOff(26, 1, 4, 67);
            m.noteOn(30, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ],
    [
        "tone map 0",
        () => {
            const m = new MIDIBuilder({ name: "tone map 0", format: 1 });
            m.addTrack("A", 0);
            // Part 1 picks map 1 at its program change and keeps it over the GS reset and GM System On.
            // Part 2 has CC 32 = 2, part 10 is drums, both ignore it
            sysex(m, 0, 1, resetOf("gs"));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
            sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x42, 0x01, [1]));
            sysex(m, 3, 1, MIDIUtils.gs(0x40, 0x40, 0x01, [1]));
            m.controllerChange(4, 1, 1, MIDIControllers.bankSelectLSB, 2);
            m.programChange(5, 1, 0, 16);
            m.programChange(6, 1, 1, 16);
            m.programChange(7, 1, 9, 16);
            sysex(m, 8, 1, resetOf("gs"));
            sysex(m, 9, 1, GM_ON);
            sysex(m, 10, 1, resetOf("gs"));
            m.programChange(11, 1, 0, 16);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            // XG ignores it
            sysex(m, 481, 1, resetOf("xg"));
            m.programChange(482, 1, 0, 16);
            return parse(m);
        }
    ],
    [
        "pitch offset fine",
        () => {
            const m = new MIDIBuilder({
                name: "pitch offset fine",
                format: 1
            });
            m.addTrack("A", 0);
            // +12 Hz on part 1, -3.5 Hz on part 2 and part 10, then each reset sets them back
            sysex(m, 0, 1, resetOf("gs"));
            sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x11, 0x17, [0x0f, 0x08]));
            sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x12, 0x17, [0x06, 0x0d]));
            sysex(m, 3, 1, MIDIUtils.gs(0x40, 0x10, 0x17, [0x06, 0x0d]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(100, 1, 0, 60);
            sysex(m, 120, 1, resetOf("gs"));
            sysex(m, 121, 1, MIDIUtils.gs(0x40, 0x11, 0x17, [0x0f, 0x08]));
            sysex(m, 122, 1, GM_ON);
            sysex(m, 123, 1, MIDIUtils.gs(0x40, 0x12, 0x17, [0x0b, 0x02]));
            sysex(m, 124, 1, resetOf("xg"));
            sysex(m, 125, 1, MIDIUtils.gs(0x40, 0x11, 0x17, [0x0b, 0x02]));
            m.noteOn(140, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            return parse(m);
        }
    ]
];

for (const [name, make] of cases) {
    const midi = make();
    const diffs = synthDiffs(midi, true, bankOptions);
    check(
        `synth comparison: ${name}`,
        diffs.length === 0,
        diffs.slice(0, 8).join("; ")
    );
    // Without a lookup: the bank has a kit for every drum request of the cases
    const plain = synthDiffs(midi, true, {});
    check(
        `synth comparison without a lookup: ${name}`,
        plain.length === 0,
        plain.slice(0, 8).join("; ")
    );
}

// Written: every part value an event changes is in the event's written list (the external seek relies on it).
// The routing values (drum map) are left out, a change of them is a routing change.
// Random pan and the poly pressure aren't tracked, only reported, so there is no value to compare
function writtenGaps(
    midi: BasicMIDI,
    options: Partial<MIDIStateTrackerOptions>
) {
    const tracker = new MIDIStateTracker(midi, options);
    const parts = tracker.parts;
    const keyShift = channelParameterId("keyShift");
    const before = parts.map((p) => ({
        controllers: new Int16Array(p.controllers),
        pitchWheel: p.pitchWheel,
        pressure: p.pressure,
        keyShift: p.keyShift,
        polyMode: p.polyMode
    }));
    const gaps = new Array<string>();
    for (const { tr, ev } of midi.timeline) {
        const event = midi.tracks[tr].events[ev];
        for (const [i, p] of parts.entries()) {
            const b = before[i];
            b.controllers.set(p.controllers);
            b.pitchWheel = p.pitchWheel;
            b.pressure = p.pressure;
            b.keyShift = p.keyShift;
            b.polyMode = p.polyMode;
        }
        const written = new Set(tracker.process(event, tr).written);
        const expect = (part: number, parameter: number, what: string) => {
            if (!written.has(part * PART_PARAMETER_COUNT + parameter))
                gaps.push(
                    `${event.statusByte.toString(16)} at ${event.ticks}: part ${part} ${what}`
                );
        };
        for (const [i, p] of parts.entries()) {
            const b = before[i];
            for (let cc = 0; cc < CONTROLLER_TABLE_SIZE; cc++)
                if (b.controllers[cc] !== p.controllers[cc])
                    expect(i, cc, `CC ${cc}`);
            if (b.pitchWheel !== p.pitchWheel)
                expect(i, PITCH_WHEEL_PARAMETER, "pitch wheel");
            if (b.pressure !== p.pressure)
                expect(i, PRESSURE_PARAMETER, "pressure");
            if (b.keyShift !== p.keyShift) expect(i, keyShift, "key shift");
            if (b.polyMode !== p.polyMode)
                expect(i, POLY_MODE_PARAMETER, "poly mode");
        }
    }
    return gaps;
}

for (const [name, make] of cases) {
    const gaps = writtenGaps(make(), bankOptions);
    check(`written: ${name}`, gaps.length === 0, gaps.slice(0, 8).join("; "));
}

// No bank: the synth has no sound bank, the tracker's lookup finds nothing
{
    const m = new MIDIBuilder({ name: "no bank", format: 1 });
    m.addTrack("A", 0);
    m.programChange(0, 1, 0, 5);
    sysex(m, 1, 1, MIDIUtils.gs(0x40, 0x12, 0x15, [0x01]));
    sysex(m, 2, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0x02]));
    sysex(m, 3, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0x00]));
    sysex(m, 4, 1, MIDIUtils.gs(0x40, 0x10, 0x15, [0x00]));
    sysex(m, 10, 1, resetOf("xg"));
    m.controllerChange(11, 1, 4, MIDIControllers.bankSelect, 127);
    m.programChange(12, 1, 4, 0);
    sysex(m, 13, 1, MIDIUtils.xg(0x08, 0x05, 0x07, [0x02]));
    sysex(m, 14, 1, MIDIUtils.xg(0x08, 0x06, 0x07, [0x02]));
    sysex(m, 15, 1, MIDIUtils.xg(0x08, 0x06, 0x07, [0x00]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const diffs = synthDiffs(parse(m), false, { getPreset: () => undefined });
    check(
        "synth comparison: no bank",
        diffs.length === 0,
        diffs.slice(0, 8).join("; ")
    );
}

// Locked Rx against the synth with the same locks: part 2 locked to channel 0, part 16 to channel 3 of port A,
// Part 17 to OFF. The file moves them with Rx and RX PORT and resets in between
{
    const m = new MIDIBuilder({ name: "locked rx synth", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    sysex(m, 0, 1, resetOf("gs"));
    sysex(m, 10, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [5]));
    sysex(m, 11, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
    sysex(m, 11, 2, MIDIUtils.gs(0x00, 0x01, 0x12, [0]));
    sysex(m, 12, 2, MIDIUtils.gs(0x40, 0x11, 0x02, [4]));
    m.noteOn(15, 1, 0, 60, 100);
    m.noteOff(16, 1, 0, 60);
    sysex(m, 20, 1, resetOf("gs"));
    m.noteOn(30, 1, 3, 60, 100);
    m.noteOff(480, 1, 3, 60);
    m.noteOn(30, 2, 5, 60, 100);
    m.noteOff(480, 2, 5, 60);
    const locks = new Map([
        [2, 0],
        [16, 3],
        [17, -1]
    ]);
    const diffs = synthDiffs(
        parse(m),
        false,
        { getPreset: () => undefined, lockedRx: locks },
        (synth) => {
            for (const [part, rx] of locks) {
                const channel = synth.midiChannels[part];
                if (rx >= 0) channel.setRxPort(rx >> 4);
                channel.setMIDIParameter("rxChannel", rx);
                channel.lockMIDIParameter("rxChannel", true);
            }
        }
    );
    check(
        "synth comparison: locked rx",
        diffs.length === 0,
        diffs.slice(0, 8).join("; ")
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
