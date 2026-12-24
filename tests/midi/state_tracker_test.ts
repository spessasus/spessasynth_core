// Assertion tests for the MIDI state tracker, and checks that compare it with the synthesizer.
import { describe, expect, test } from "vitest";
import {
    BasicMIDI,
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
    type MIDIStateTrackerOptions,
    type TrackerResult
} from "../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { seekStopIndex } from "../../src/sequencer/seek";
import { UserDrumSet } from "../../src/synthesizer/audio_engine/user_drum_set";
import { CONTROLLER_TABLE_SIZE } from "../../src/synthesizer/audio_engine/synth_constants";
import {
    channelParameterId,
    PART_PARAMETER_COUNT,
    PITCH_WHEEL_PARAMETER,
    POLY_MODE_PARAMETER,
    PRESSURE_PARAMETER
} from "../../src/midi/midi_tools/state_tracker/part_parameters";
import { bankOfPatches, COMMON_PATCHES } from "../utils/bank_of_patches";
import { GM_ON, GS_RESET, midiFile, XG_ON } from "../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const GM_OFF = [0x7e, 0x7f, 0x09, 0x02, 0xf7];
const GM2_ON = [0x7e, 0x7f, 0x09, 0x03, 0xf7];

// Sends the whole song to the tracker. The tracker reuses its result, so onEvent has to copy what it keeps
function walk(
    tracker: MIDIStateTracker,
    midi: BasicMIDI,
    onEvent?: (result: TrackerResult, event: MIDIMessage) => void
) {
    tracker.reset();
    for (const { tr, ev } of midi.timeline) {
        const event = midi.tracks[tr].events[ev];
        const result = tracker.process(event, tr);
        onEvent?.(result, event);
    }
}

// Sends the song up to and including a System Exclusive, and returns the result for that one
function walkTo(tracker: MIDIStateTracker, midi: BasicMIDI, syx: number[]) {
    tracker.reset();
    for (const { tr, ev } of midi.timeline) {
        const event = midi.tracks[tr].events[ev];
        const result = tracker.process(event, tr);
        if (
            event.statusByte === MIDIMessageTypes.systemExclusive &&
            syx.every((b, i) => event.data[i] === b)
        )
            return result;
    }
    throw new Error("The song doesn't have the System Exclusive");
}

describe("the parts that receive a channel", () => {
    test("follow Rx CHANNEL, a reset puts them back", () => {
        const rx = MIDIUtils.gs(0x40, 0x12, 0x02, [0]);
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, rx);
            m.systemExclusive(10, 1, GS_RESET);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        walkTo(tracker, midi, rx);
        expect(tracker.receiversOf(0)).toEqual([0, 1]);
        walk(tracker, midi);
        expect(tracker.receiversOf(0)).toEqual([0]);
    });

    test("can be on another port with RX PORT", () => {
        const midi = midiFile([0], (m) => {
            m.addTrack("B", 1);
            // B01 listens to port A
            m.systemExclusive(0, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
            m.programChange(10, 1, 0, 21);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            // A note on port B keeps its channels in the song (the channel count does not follow Rx yet)
            m.noteOn(30, 2, 5, 60, 100);
            m.noteOff(480, 2, 5, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        walk(tracker, midi);
        expect(tracker.parts).toHaveLength(32);
        expect(tracker.parts[16].rxPort).toBe(0);
        expect(tracker.receiversOf(0)).toEqual([0, 16]);
        expect(tracker.soleChannelOf(0)).toBeUndefined();
        expect(tracker.soleChannelOf(16)).toBeUndefined();
        expect(tracker.soleChannelOf(17)).toBe(17);
    });

    test("all get its notes and controllers", () => {
        const midi = midiFile([0], (m) => {
            // Part 11
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x1a, 0x02, [0]));
            m.controllerChange(5, 1, 0, MIDIControllers.mainVolume, 50);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        const receivers = new Array<readonly number[]>();
        walk(tracker, midi, (r) => {
            if (r.kind === "voice") receivers.push(r.receivers);
        });
        expect(receivers).toEqual([
            [0, 10],
            [0, 10],
            [0, 10]
        ]);
        for (const part of [0, 10]) {
            const { portamentoNote, controllers } = tracker.parts[part];
            expect(portamentoNote, `part ${part}`).toBe(60);
            expect(
                controllers[MIDIControllers.mainVolume],
                `part ${part}`
            ).toBe(50 << 7);
        }
    });

    test("can change between two notes", () => {
        const midi = midiFile([0], (m) => {
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(100, 1, 0, 60);
            // Part 2 takes channel 0 over from part 1
            m.systemExclusive(200, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.systemExclusive(200, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
            m.noteOn(300, 1, 0, 62, 100);
            m.noteOff(400, 1, 0, 62);
        });
        const tracker = new MIDIStateTracker(midi);
        const receivers = new Array<readonly number[]>();
        walk(tracker, midi, (r, event) => {
            if (event.statusByte >> 4 === 0x9) receivers.push(r.receivers);
        });
        expect(receivers).toEqual([[0], [1]]);
        expect(tracker.parts[0].portamentoNote).toBe(60);
        expect(tracker.parts[1].portamentoNote).toBe(62);
    });
});

test("a GS Rx of 0x10 or more and an XG one of 0x7f are off, an XG 0x40 and an RX PORT of 4 are ignored", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x1f, 0x02, [0x11]));
        m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x02, 0x04, [0x7f]));
        m.systemExclusive(2, 1, MIDIUtils.xg(0x08, 0x03, 0x04, [0x40]));
        m.systemExclusive(2, 1, MIDIUtils.gs(0x00, 0x01, 0x04, [4]));
        m.noteOn(20, 1, 15, 60, 100);
        m.noteOff(480, 1, 15, 60);
    });
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    expect(tracker.parts[15]).toMatchObject({
        rxChannel: -1,
        portamentoNote: -1
    });
    expect(tracker.receiversOf(15)).toEqual([]);
    expect(tracker.parts[2].rxChannel).toBe(-1);
    expect(tracker.parts[3]).toMatchObject({ rxChannel: 3, rxPort: 0 });
});

describe("a moved part goes back to its own channel and port", () => {
    for (const [name, reset] of [
        ["GS reset", GS_RESET],
        ["GM System On", GM_ON],
        ["GM2 System On", GM2_ON],
        ["XG System On", XG_ON]
    ] satisfies [string, number[]][]) {
        test(`with ${name}`, () => {
            const off = MIDIUtils.gs(0x40, 0x13, 0x02, [0x10]);
            const midi = midiFile([0], (m) => {
                m.addTrack("B", 1);
                // Part 1 listens to port B (channel 16), part 2 to channel 0, part 3 is off
                m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
                m.systemExclusive(0, 1, MIDIUtils.gs(0x00, 0x01, 0x01, [1]));
                m.systemExclusive(0, 1, off);
                m.noteOn(5, 2, 0, 60, 100);
                m.noteOff(6, 2, 0, 60);
                m.systemExclusive(10, 1, reset);
                m.noteOn(20, 1, 0, 60, 100);
                m.noteOff(480, 1, 0, 60);
            });
            const tracker = new MIDIStateTracker(midi);
            const { parts } = tracker;
            walkTo(tracker, midi, off);
            expect(parts[0]).toMatchObject({ rxChannel: 16, rxPort: 1 });
            expect(parts[1].rxChannel).toBe(0);
            expect(parts[2].rxChannel).toBe(-1);
            walk(tracker, midi);
            expect(parts.map((p) => p.rxChannel)).toEqual(
                parts.map((p) => p.channel)
            );
            expect(parts.map((p) => p.rxPort)).toEqual(
                parts.map((p) => p.channel >> 4)
            );
            expect(tracker.receiversOf(0)).toEqual([0]);
        });
    }
});

// The channel that reaches only the given part
describe("the sole channel", () => {
    test("is the new one of a moved part, parts that share a channel have none", () => {
        const midi = midiFile([0], (m) => {
            m.addTrack("C", 2);
            // Part 2 listens to channel 0 like part 1, part 3 to channel 7 (part 8 is off).
            // Part 4 listens to port B, which no port of the file addresses
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [7]));
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x18, 0x02, [0x10]));
            m.systemExclusive(0, 1, MIDIUtils.gs(0x00, 0x01, 0x04, [1]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            m.noteOn(20, 2, 0, 60, 100);
            m.noteOff(480, 2, 0, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        walk(tracker, midi);
        expect(midi.midiChannelCount).toBe(48);
        const sole = [0, 1, 2, 3, 4, 7].map((p) => tracker.soleChannelOf(p));
        expect(sole).toEqual([
            undefined,
            undefined,
            7,
            undefined,
            4,
            undefined
        ]);
    });

    // Notes on ports 0 and 2 keep port 2 on C, so B is in the song's channels without a port of the file
    test("needs a port of the file", () => {
        const midi = midiFile([0], (m) => {
            m.addTrack("C", 2);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            m.noteOn(20, 2, 0, 60, 100);
            m.noteOff(480, 2, 0, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        walk(tracker, midi);
        expect(midi.midiChannelCount).toBe(48);
        expect(tracker.soleChannelOf(1)).toBe(1);
        expect(tracker.soleChannelOf(17)).toBeUndefined();
        expect(tracker.soleChannelOf(33)).toBe(33);
        expect(tracker.soleChannelOf(48)).toBeUndefined();
    });

    test("doesn't exist for a part that listens to a port the song doesn't have", () => {
        const midi = midiFile([0], (m) => {
            m.systemExclusive(0, 1, MIDIUtils.gs(0x00, 0x01, 0x02, [1]));
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 1, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        walk(tracker, midi);
        expect(midi.midiChannelCount).toBe(16);
        expect(tracker.parts[1]).toMatchObject({
            rxChannel: 17,
            portamentoNote: -1
        });
        expect(tracker.receiversOf(1)).toEqual([]);
        expect(tracker.soleChannelOf(1)).toBeUndefined();
    });
});

// It only ignores the channel bank selects and NRPN
test("GM receives a GS part message", () => {
    const rx = MIDIUtils.gs(0x40, 0x12, 0x02, [0]);
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GM_ON);
        m.systemExclusive(10, 1, rx);
        m.systemExclusive(20, 1, GM_OFF);
        m.noteOn(30, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const tracker = new MIDIStateTracker(midi);
    const { sysExAction, parts, analyzed } = walkTo(tracker, midi, rx);
    expect(tracker.system).toBe("gm");
    expect(sysExAction).toBe("apply");
    expect(parts).toEqual([1]);
    expect(analyzed).toHaveLength(1);
    expect(tracker.parts[1].rxChannel).toBe(0);
    walk(tracker, midi);
    expect(tracker.system).toBe("gs");
    expect(tracker.parts[1].rxChannel).toBe(1);
});

test("a reset for another device is ignored", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GM_ON);
        // Device 0x10
        m.systemExclusive(10, 1, GS_RESET);
        m.noteOn(30, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const tracker = new MIDIStateTracker(midi, { deviceID: 0x11 });
    expect(walkTo(tracker, midi, GS_RESET).sysExAction).toBe("ignore");
    walk(tracker, midi);
    expect(tracker.system).toBe("gm");
});

test("a message that changes the routing is reported as such", () => {
    const routing: [string, number[]][] = [
        ["Rx CHANNEL", MIDIUtils.gs(0x40, 0x12, 0x02, [0])],
        ["RX PORT", MIDIUtils.gs(0x00, 0x01, 0x12, [1])],
        ["GS drum map", MIDIUtils.gs(0x40, 0x12, 0x15, [1])],
        ["GS EFX assign", MIDIUtils.gs(0x40, 0x42, 0x22, [1])],
        ["GS EFX type", MIDIUtils.gs(0x40, 0x03, 0x00, [0x01, 0x10])],
        // These apply in GS too
        ["XG Rcv CHANNEL", MIDIUtils.xg(0x08, 0x02, 0x04, [0x00])],
        ["XG insertion part", MIDIUtils.xg(0x03, 0x00, 0x0c, [0x00])],
        ["XG variation part", MIDIUtils.xg(0x02, 0x01, 0x5b, [0x00])],
        ["XG variation connection", MIDIUtils.xg(0x02, 0x01, 0x5a, [0x00])]
    ];
    const midi = midiFile([0], (m) => {
        for (const [i, [, syx]] of routing.entries())
            m.systemExclusive(i, 1, syx);
        // GS part volume
        m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [60]));
        m.controllerChange(11, 1, 0, MIDIControllers.mainVolume, 50);
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const changedAt = new Array<number>();
    walk(new MIDIStateTracker(midi), midi, (r, event) => {
        if (r.routingChanged) changedAt.push(event.ticks);
    });
    expect(changedAt.map((ticks) => routing[ticks]?.[0])).toEqual(
        routing.map(([name]) => name)
    );
});

test("a part mode message reports its part when it selects a preset", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GS_RESET);
        // To map 1, then the same map again, which GS doesn't ignore
        m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [1]));
        m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [1]));
        m.systemExclusive(7, 1, XG_ON);
        // The protected drum part refuses the melodic mode
        m.systemExclusive(8, 1, MIDIUtils.xg(0x08, 0x09, 0x07, [0]));
        m.systemExclusive(9, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [2]));
        // XG ignores drums on a part that plays drums
        m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [2]));
        // Drums to melodic keeps the program
        m.systemExclusive(11, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0]));
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const reported = new Array<[number, number[]]>();
    walk(new MIDIStateTracker(midi), midi, (r, event) => {
        if (r.partModeParts.length > 0)
            reported.push([event.ticks, [...r.partModeParts]]);
    });
    expect(reported).toEqual([
        [5, [10]],
        [6, [10]],
        [9, [3]],
        [11, [3]]
    ]);
});

test("a drum setup message reaches the parts that use its map", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GS_RESET);
        m.systemExclusive(5, 1, MIDIUtils.gs(0x41, 0x04, 36, [100]));
        // Part 12 turns into a drum part on map 1
        m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x1b, 0x15, [1]));
        m.systemExclusive(7, 1, MIDIUtils.gs(0x41, 0x04, 36, [90]));
        m.systemExclusive(8, 1, XG_ON);
        m.systemExclusive(9, 1, MIDIUtils.xg(0x08, 0x0b, 0x07, [0x02]));
        m.systemExclusive(10, 1, MIDIUtils.xg(0x30, 36, 0x04, [90]));
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const reached = new Array<[number, number[]]>();
    walk(new MIDIStateTracker(midi), midi, (r, event) => {
        if (r.analyzed.some((a) => a.type === "Map Drum Setup"))
            reached.push([event.ticks, [...r.parts]]);
    });
    expect(reached).toEqual([
        [5, [9]],
        [7, [9, 11]],
        [10, [9, 11]]
    ]);
});

test("replaceSystem replaces the system of a reset and the one at the start", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, GS_RESET);
        m.noteOn(30, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const tracker = new MIDIStateTracker(midi, { replaceSystem: () => "xg" });
    walk(tracker, midi);
    expect(tracker.system).toBe("xg");
    expect(tracker.parts[9].patch.bankMSB).toBe(127);
    const fresh = new MIDIStateTracker(midi, {
        system: "gs",
        replaceSystem: (s) => (s === "gs" ? "gm2" : s)
    });
    expect(fresh.system).toBe("gm2");
});

test("a port select (F5) in a file is ignored", () => {
    const portSelect = [0xf5, 0x02, 0xf7];
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, portSelect);
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const tracker = new MIDIStateTracker(midi);
    expect(walkTo(tracker, midi, portSelect)).toMatchObject({
        kind: "sysex",
        sysExAction: "ignore",
        analyzed: []
    });
});

describe("a voice message that reaches no part", () => {
    test("keeps its channel, on a port without the song's channels it has -1", () => {
        const midi = midiFile([0], (m) => {
            m.addTrack("silent B", 1);
            // Part 1 (channel 0) is off
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
            m.controllerChange(1, 1, 0, MIDIControllers.mainVolume, 50);
            m.controllerChange(2, 2, 3, MIDIControllers.mainVolume, 10);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 1, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        const seen = new Array<[number, readonly number[]]>();
        walk(tracker, midi, (r, event) => {
            if (event.statusByte >> 4 === 0xb)
                seen.push([r.channel, r.receivers]);
        });
        expect(midi.midiChannelCount).toBe(16);
        expect(seen).toEqual([
            [0, []],
            [-1, []]
        ]);
        expect(tracker.parts[0].controllers[MIDIControllers.mainVolume]).toBe(
            100 << 7
        );
    });

    // The same channel number on port A must not get it
    test("changes nothing", () => {
        const midi = midiFile([0], (m) => {
            m.addTrack("silent B", 1);
            m.controllerChange(1, 2, 0, MIDIControllers.mainVolume, 10);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        });
        const tracker = new MIDIStateTracker(midi);
        walk(tracker, midi);
        expect(tracker.parts[0].controllers[MIDIControllers.mainVolume]).toBe(
            100 << 7
        );
    });
});

// The sequencer ignores it, a file can't hold one
test("a system reset (FF) changes nothing", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, XG_ON);
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    const tracker = new MIDIStateTracker(midi);
    walk(tracker, midi);
    expect(tracker.system).toBe("xg");
    const reset = new MIDIMessage(
        500,
        MIDIMessageTypes.reset,
        new Uint8Array(0)
    );
    expect(tracker.process(reset, 1)).toMatchObject({
        kind: "other",
        sysExAction: undefined
    });
    expect(tracker.system).toBe("xg");
});

describe("a part with a locked receive channel", () => {
    const partTo5 = MIDIUtils.gs(0x40, 0x13, 0x02, [5]);
    const partToPortB = MIDIUtils.gs(0x00, 0x01, 0x11, [1]);
    const unlockedTo7 = MIDIUtils.gs(0x40, 0x16, 0x02, [7]);
    const midi = midiFile([0], (m) => {
        m.addTrack("B", 1);
        m.systemExclusive(0, 1, GS_RESET);
        // Part 2 to channel 5, part 16 to port B, part 5 to channel 7
        m.systemExclusive(10, 1, partTo5);
        m.systemExclusive(11, 2, partToPortB);
        m.systemExclusive(12, 1, unlockedTo7);
        m.systemExclusive(20, 1, GS_RESET);
        m.noteOn(30, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
        m.noteOn(30, 2, 5, 60, 100);
        m.noteOff(480, 2, 5, 60);
    });
    // Part 2 is locked to channel 0 and part 16 to channel 3 (port A)
    const newTracker = () =>
        new MIDIStateTracker(midi, {
            lockedRx: new Map([
                [2, 0],
                [16, 3]
            ])
        });

    test("starts there", () => {
        const { parts } = newTracker();
        expect(parts[2].rxChannel).toBe(0);
        expect(parts[16].rxChannel).toBe(3);
    });

    test("ignores Rx CHANNEL and RX PORT, an unlocked one doesn't", () => {
        const tracker = newTracker();
        const { parts } = tracker;
        expect(walkTo(tracker, midi, partTo5)).toMatchObject({
            routingChanged: false,
            written: []
        });
        walkTo(tracker, midi, unlockedTo7);
        expect(parts[2].rxChannel).toBe(0);
        expect(parts[16]).toMatchObject({ rxChannel: 3, rxPort: 0 });
        expect(parts[5].rxChannel).toBe(7);
    });

    test("keeps it through a reset", () => {
        const tracker = newTracker();
        walk(tracker, midi);
        expect(tracker.receiversOf(0)).toEqual([0, 2]);
        expect(tracker.receiversOf(3)).toEqual([3, 16]);
        expect(tracker.parts[16].rxPort).toBe(0);
        expect(tracker.parts[5].rxChannel).toBe(5);
    });
});

const bank = bankOfPatches(COMMON_PATCHES);

// Without them the cases for XG and GM2 would show nothing
test("the test bank has an XG and a GM2 drum kit", () => {
    expect(bank.isXGBank).toBe(true);
    const drumBanks = bank.presets
        .filter((p) => p.isDrum)
        .map((p) => p.bankMSB);
    expect(drumBanks).toEqual(expect.arrayContaining([120, 127]));
});

interface ProtectedChannel {
    activeToneMap: number;
    lastParameterIsRegistered: boolean;
    lastPortamentoNote: number;
    lastMonoNote: number;
}

// Plays every event of the file into a synth through the sequencer's playback dispatch.
// It stops where a seek to the end stops. Then it walks the tracker to the same index and returns the differences.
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
        processEvent: (event: MIDIMessage, track: number) => void;
    };
    const stop = seekStopIndex.call(seq, midi.duration, undefined);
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
        diff(
            `${p} velocity sense depth`,
            t.velocitySenseDepth,
            ch.midiParameters.velocitySenseDepth
        );
        diff(
            `${p} velocity sense offset`,
            t.velocitySenseOffset,
            ch.midiParameters.velocitySenseOffset
        );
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

const cases: [string, (m: MIDIBuilder) => void][] = [
    [
        "Rx off, then RX PORT",
        (m) => {
            m.addTrack("B", 1);
            // Part 2 is OFF, RX PORT 1 keeps it OFF. Part 3 listens to channel 3, RX PORT 1 gives channel 19
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x10]));
            m.systemExclusive(1, 1, MIDIUtils.gs(0x00, 0x01, 0x02, [1]));
            m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [3]));
            m.systemExclusive(3, 1, MIDIUtils.gs(0x00, 0x01, 0x03, [1]));
            m.programChange(5, 2, 3, 20);
            m.controllerChange(6, 2, 3, MIDIControllers.mainVolume, 60);
            m.noteOn(20, 2, 3, 60, 100);
            m.noteOff(480, 2, 3, 60);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 1, 60);
        }
    ],
    [
        "Rx on a port without channels",
        (m) => {
            // The song has 16 channels, part 2 listens to port B and receives nothing
            m.systemExclusive(0, 1, MIDIUtils.gs(0x00, 0x01, 0x02, [1]));
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0x05]));
            m.controllerChange(5, 1, 1, MIDIControllers.mainVolume, 60);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 1, 60);
        }
    ],
    [
        "GS Rx in XG and XG Rcv CHANNEL in GS",
        (m) => {
            m.systemExclusive(0, 1, XG_ON);
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.noteOn(5, 1, 0, 60, 100);
            m.noteOff(6, 1, 0, 60);
            m.systemExclusive(10, 1, GS_RESET);
            m.systemExclusive(11, 1, MIDIUtils.xg(0x08, 0x03, 0x04, [0x00]));
            m.programChange(12, 1, 0, 9);
            m.noteOn(20, 1, 0, 62, 100);
            m.noteOff(480, 1, 0, 62);
        }
    ],
    [
        "programs of a layer from part System Exclusives",
        (m) => {
            // Part 11 layers part 1, each gets its own program from the GS tone number
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x1a, 0x02, [0]));
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x11, 0x00, [0, 5]));
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x1a, 0x00, [8, 16]));
            m.controllerChange(5, 1, 0, MIDIControllers.pan, 20);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "velocity sense before and after a reset",
        (m) => {
            const sense = (part: number) => [
                MIDIUtils.gs(0x40, 0x11 + part, 0x1a, [32]),
                MIDIUtils.gs(0x40, 0x11 + part, 0x1b, [84]),
                MIDIUtils.xg(0x08, part + 1, 0x0c, [100]),
                MIDIUtils.xg(0x08, part + 1, 0x0d, [50])
            ];
            // The reset clears those of parts 1 and 2, parts 3 and 4 keep theirs
            for (const syx of [...sense(0), GS_RESET, ...sense(2)])
                m.systemExclusive(0, 1, syx);
            m.noteOn(30, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "Rx before and after a reset",
        (m) => {
            // Part 2 (channel 1) listens to channel 0, part 3 (channel 2) to nothing
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
            m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0x10]));
            m.controllerChange(5, 1, 0, MIDIControllers.mainVolume, 50);
            m.programChange(6, 1, 0, 16);
            m.systemExclusive(10, 1, GS_RESET);
            m.controllerChange(15, 1, 0, MIDIControllers.pan, 20);
            m.programChange(16, 1, 1, 16);
            m.systemExclusive(17, 1, MIDIUtils.gs(0x40, 0x14, 0x02, [0x01]));
            m.controllerChange(18, 1, 1, MIDIControllers.expression, 90);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "RX PORT",
        (m) => {
            m.addTrack("B", 1);
            // B01 listens to port A from port B, B02 to port D (value 3) of the group
            m.systemExclusive(0, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
            m.systemExclusive(0, 2, MIDIUtils.gs(0x00, 0x01, 0x12, [3]));
            // A value above 3 is ignored
            m.systemExclusive(0, 2, MIDIUtils.gs(0x00, 0x01, 0x13, [4]));
            // Rx of B01 on the port it listens to (block A from port B)
            m.systemExclusive(1, 2, MIDIUtils.gs(0x40, 0x11, 0x02, [0x05]));
            m.programChange(10, 1, 5, 16);
            m.controllerChange(11, 1, 5, MIDIControllers.mainVolume, 77);
            m.noteOn(20, 1, 5, 60, 100);
            m.noteOn(20, 2, 2, 60, 100);
            m.noteOff(480, 1, 5, 60);
            m.noteOff(480, 2, 2, 60);
            // A GS reset puts everything back
            m.systemExclusive(500, 1, GS_RESET);
            m.systemExclusive(510, 2, MIDIUtils.gs(0x00, 0x01, 0x14, [0]));
            m.noteOn(520, 1, 0, 60, 100);
            m.noteOff(600, 1, 0, 60);
        }
    ],
    [
        "XG Rcv CHANNEL",
        (m) => {
            m.addTrack("B", 1);
            m.systemExclusive(0, 1, XG_ON);
            // XG part 3 receives channel 0 and part 5 is OFF, an XG value 0x40 is ignored
            m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x03, 0x04, [0x00]));
            m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x05, 0x04, [0x7f]));
            m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x06, 0x04, [0x40]));
            m.programChange(5, 1, 0, 16);
            m.controllerChange(6, 1, 0, MIDIControllers.mainVolume, 70);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOn(20, 1, 5, 62, 100);
            m.noteOn(20, 2, 0, 64, 100);
            m.noteOff(480, 1, 0, 60);
            m.noteOff(480, 1, 5, 62);
            m.noteOff(480, 2, 0, 64);
        }
    ],
    [
        "System Exclusives in GM",
        (m) => {
            m.systemExclusive(0, 1, GM_ON);
            // GM receives the GS and XG part messages: a part key shift, an XG part volume
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x12, 0x16, [0x45]));
            m.systemExclusive(2, 1, MIDIUtils.xg(0x08, 0x03, 0x0b, [30]));
            m.systemExclusive(3, 1, MIDIUtils.gs(0x40, 0x11, 0x19, [30]));
            // GM ignores bank selects
            m.controllerChange(4, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(5, 1, 0, 0);
            // Block B mode set from port A still passes in GM (it is a reset)
            m.systemExclusive(10, 1, GM_OFF);
            m.controllerChange(11, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(12, 1, 0, 0);
            m.systemExclusive(13, 1, MIDIUtils.gs(0x40, 0x13, 0x16, [0x3e]));
            m.systemExclusive(14, 1, GM_ON);
            m.systemExclusive(15, 1, MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "XG drums",
        (m) => {
            m.systemExclusive(0, 1, XG_ON);
            // Part 3 picks the XG kit by the bank
            m.controllerChange(1, 1, 3, MIDIControllers.bankSelect, 127);
            m.programChange(2, 1, 3, 0);
            // The drum part protect refuses a melodic bank and the melodic part mode on part 10
            m.controllerChange(3, 1, 9, MIDIControllers.bankSelect, 0);
            m.programChange(4, 1, 9, 16);
            m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x09, 0x07, [0x00]));
            // Part mode drums on part 5, then melodic again on part 6
            m.systemExclusive(6, 1, MIDIUtils.xg(0x08, 0x04, 0x07, [0x02]));
            m.systemExclusive(7, 1, MIDIUtils.xg(0x08, 0x05, 0x07, [0x01]));
            m.systemExclusive(8, 1, MIDIUtils.xg(0x08, 0x05, 0x07, [0x00]));
            // An XG part SysEx bank select and program change
            m.systemExclusive(9, 1, MIDIUtils.xg(0x08, 0x06, 0x01, [127]));
            m.systemExclusive(9, 1, MIDIUtils.xg(0x08, 0x06, 0x03, [0]));
            // The SFX kit bank on part 8, and a set drum flag that XG ignores
            m.controllerChange(10, 1, 7, MIDIControllers.bankSelect, 126);
            m.programChange(11, 1, 7, 0);
            m.systemExclusive(12, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [0x01]));
            // XG master transpose
            m.systemExclusive(13, 1, MIDIUtils.xg(0x00, 0x00, 0x06, [0x42]));
            m.noteOn(20, 1, 3, 36, 100);
            m.noteOn(20, 1, 1, 60, 100);
            m.noteOff(480, 1, 3, 36);
            m.noteOff(480, 1, 1, 60);
        }
    ],
    [
        "channel 10 in GM2",
        (m) => {
            m.systemExclusive(0, 1, GM2_ON);
            m.controllerChange(1, 1, 9, MIDIControllers.bankSelect, 121);
            m.programChange(2, 1, 9, 0);
            m.controllerChange(3, 1, 3, MIDIControllers.bankSelect, 120);
            m.programChange(4, 1, 3, 0);
            m.controllerChange(5, 1, 4, MIDIControllers.bankSelect, 126);
            m.programChange(6, 1, 4, 16);
            m.noteOn(20, 1, 9, 60, 100);
            m.noteOff(480, 1, 9, 60);
        }
    ],
    [
        "GS part mode",
        (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.controllerChange(1, 1, 2, MIDIControllers.bankSelect, 8);
            m.programChange(1, 1, 2, 16);
            m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0x01]));
            m.systemExclusive(3, 1, MIDIUtils.gs(0x40, 0x14, 0x15, [0x02]));
            m.systemExclusive(4, 1, MIDIUtils.gs(0x40, 0x14, 0x15, [0x01]));
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x15, 0x15, [0x02]));
            m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x15, 0x15, [0x00]));
            m.systemExclusive(7, 1, MIDIUtils.gs(0x40, 0x10, 0x15, [0x00]));
            // A GS tone number with the bank only, and one with the program
            m.systemExclusive(8, 1, MIDIUtils.gs(0x40, 0x16, 0x00, [0x08]));
            m.systemExclusive(
                9,
                1,
                MIDIUtils.gs(0x40, 0x17, 0x00, [0x08, 0x10])
            );
            // Part key shift and the tone map (bank LSB)
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x18, 0x16, [0x45]));
            m.systemExclusive(11, 1, MIDIUtils.gs(0x40, 0x19, 0x40, [0x01]));
            m.noteOn(20, 1, 2, 36, 100);
            m.noteOff(480, 1, 2, 36);
        }
    ],
    [
        "Reset All Controllers (RP-15)",
        (m) => {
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
            m.systemExclusive(12, 1, GS_RESET);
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
        }
    ],
    [
        "the data entry LSB of NRPNs",
        (m) => {
            const {
                brightness,
                dataEntryLSB,
                dataEntryMSB,
                nonRegisteredParameterLSB,
                nonRegisteredParameterMSB
            } = MIDIControllers;
            const select = (channel: number, msb: number, lsb: number) => {
                m.controllerChange(
                    1,
                    1,
                    channel,
                    nonRegisteredParameterMSB,
                    msb
                );
                m.controllerChange(
                    1,
                    1,
                    channel,
                    nonRegisteredParameterLSB,
                    lsb
                );
            };
            // SoundFont 2 keeps the LSB from before the selection
            m.controllerChange(0, 1, 2, dataEntryLSB, 100);
            select(2, 120, 17);
            m.controllerChange(2, 1, 2, dataEntryMSB, 64);
            // Only the MSB sets the brightness
            select(0, 1, 0x20);
            m.controllerChange(2, 1, 0, dataEntryLSB, 5);
            select(1, 1, 0x20);
            m.controllerChange(2, 1, 1, dataEntryMSB, 100);
            m.controllerChange(3, 1, 1, brightness, 30);
            m.controllerChange(4, 1, 1, dataEntryLSB, 5);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "User Drum Sets",
        (m) => {
            m.systemExclusive(0, 1, GS_RESET);
            m.programChange(1, 1, 9, 64);
            // Part 11 becomes a drum part, bank LSB 1 (SC-55 map) refuses the user drum set
            m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [0x01]));
            m.controllerChange(3, 1, 10, MIDIControllers.bankSelectLSB, 1);
            m.programChange(4, 1, 10, 64);
            // Part 12 picks set 2, then the kit program 16 that the bank has
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x1b, 0x15, [0x02]));
            m.programChange(6, 1, 11, 65);
            m.systemExclusive(7, 1, MIDIUtils.gs(0x40, 0x1c, 0x15, [0x01]));
            m.programChange(8, 1, 12, 65);
            m.programChange(9, 1, 12, 16);
            m.noteOn(20, 1, 9, 36, 100);
            m.noteOff(480, 1, 9, 36);
        }
    ],
    [
        "part numbers that count per port group",
        (m) => {
            m.addTrack("F", 5);
            m.systemExclusive(0, 1, XG_ON);
            // XG part 0x11 from port 5 is the second port of its group
            m.systemExclusive(1, 2, MIDIUtils.xg(0x08, 0x11, 0x03, [16]));
            m.systemExclusive(1, 2, MIDIUtils.xg(0x08, 0x12, 0x0b, [50]));
            m.systemExclusive(2, 2, MIDIUtils.xg(0x08, 0x13, 0x08, [0x3a]));
            // GS block B from port 5 (position B of its pair) reaches the port before it
            m.systemExclusive(3, 2, MIDIUtils.gs(0x50, 0x11, 0x19, [33]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOn(20, 2, 1, 60, 100);
            m.noteOff(480, 1, 0, 60);
            m.noteOff(480, 2, 1, 60);
        }
    ],
    [
        "NRPN in GM",
        (m) => {
            m.systemExclusive(0, 1, GM_ON);
            m.nonRegisteredParameter(1, 1, 0, (1 << 7) | 0x20, 100 << 7);
            m.registeredParameter(2, 1, 1, 2, 66 << 7);
            m.systemExclusive(3, 1, GM_OFF);
            m.nonRegisteredParameter(4, 1, 2, (1 << 7) | 0x20, 90 << 7);
            m.nonRegisteredParameter(4, 1, 3, (1 << 7) | 0x08, 30 << 7);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "bank selects and NRPN in GM and GM2",
        (m) => {
            m.systemExclusive(0, 1, GM_ON);
            // The receive switch messages are ignored: GS Rx.NRPN and Rx.BANK SELECT on part 1,
            // XG Rcv NRPN and Rcv BANK SELECT on part 3. GM still ignores their NRPN and bank selects
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x11, 0x0a, [1]));
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x11, 0x23, [1]));
            m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x02, 0x37, [1]));
            m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x02, 0x40, [1]));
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
            // The bank SysEx are written in GM: XG bank select MSB and LSB on part 7.
            // The GS tone number and tone map go on part 8, a program change keeps the stored bank
            m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x06, 0x01, [8]));
            m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x06, 0x02, [1]));
            m.programChange(6, 1, 6, 16);
            m.systemExclusive(7, 1, MIDIUtils.gs(0x40, 0x18, 0x00, [8, 16]));
            m.systemExclusive(7, 1, MIDIUtils.gs(0x40, 0x48, 0x00, [1]));
            m.controllerChange(8, 1, 7, MIDIControllers.bankSelect, 0);
            m.programChange(8, 1, 7, 0);
            // GM2 System On: bank select and NRPN are received
            m.systemExclusive(10, 1, GM2_ON);
            m.nonRegisteredParameter(11, 1, 4, (1 << 7) | 0x20, 30 << 7);
            m.controllerChange(12, 1, 4, MIDIControllers.bankSelect, 121);
            m.programChange(13, 1, 4, 16);
            m.noteOn(40, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "GS exit",
        (m) => {
            // GM, then GS exit: a GS reset, so the bank select is received again
            m.systemExclusive(0, 1, GM_ON);
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [0x7f]));
            m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
            m.programChange(3, 1, 0, 16);
            m.noteOn(10, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "portamento and key shift",
        (m) => {
            m.controllerChange(0, 1, 0, MIDIControllers.portamentoControl, 50);
            m.noteOn(1, 1, 1, 62, 100);
            // GS master key shift +10 and the part's key shift +6 push note 120 out of range
            m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x00, 0x05, [74]));
            m.registeredParameter(3, 1, 2, 2, 70 << 7);
            m.noteOn(4, 1, 2, 64, 100);
            m.noteOn(5, 1, 2, 120, 100);
            // A velocity 0 note on is a note off
            m.noteOn(6, 1, 3, 70, 0);
            m.systemExclusive(
                7,
                1,
                MIDIUtils.deviceControl(0x04, [0x00, 0x3e])
            );
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "mono mode",
        (m) => {
            // Mono on channel 0: release the sounding key while two are held, the highest plays again
            m.controllerChange(0, 1, 0, MIDIControllers.monoModeOn, 1);
            m.noteOn(1, 1, 0, 50, 100);
            m.noteOn(2, 1, 0, 60, 100);
            m.noteOn(3, 1, 0, 55, 100);
            m.noteOff(4, 1, 0, 55);
            // Channel 1: the GS mono SysEx, released keys of other notes change nothing
            m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x13, [0x00]));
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
            m.systemExclusive(20, 1, XG_ON);
            // Channel 4: the XG mono SysEx keeps the held keys and the table
            m.controllerChange(21, 1, 4, MIDIControllers.monoModeOn, 1);
            m.noteOn(22, 1, 4, 60, 100);
            m.noteOn(23, 1, 4, 64, 100);
            m.systemExclusive(24, 1, MIDIUtils.xg(0x08, 0x04, 0x05, [0x00]));
            m.noteOn(25, 1, 4, 67, 100);
            m.noteOff(26, 1, 4, 67);
            m.noteOn(30, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ],
    [
        "TONE MAP-0 NUMBER",
        (m) => {
            // Part 1 picks map 1 at its program change and keeps it over the GS reset and GM System On.
            // Part 2 has CC 32 = 2, part 10 is drums, both ignore it
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
            m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x42, 0x01, [1]));
            m.systemExclusive(3, 1, MIDIUtils.gs(0x40, 0x40, 0x01, [1]));
            m.controllerChange(4, 1, 1, MIDIControllers.bankSelectLSB, 2);
            m.programChange(5, 1, 0, 16);
            m.programChange(6, 1, 1, 16);
            m.programChange(7, 1, 9, 16);
            m.systemExclusive(8, 1, GS_RESET);
            m.systemExclusive(9, 1, GM_ON);
            m.systemExclusive(10, 1, GS_RESET);
            m.programChange(11, 1, 0, 16);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
            // XG ignores it
            m.systemExclusive(481, 1, XG_ON);
            m.programChange(482, 1, 0, 16);
        }
    ],
    [
        "PITCH OFFSET FINE",
        (m) => {
            // +12 Hz on part 1, -3.5 Hz on part 2 and part 10, then each reset sets them back
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(
                1,
                1,
                MIDIUtils.gs(0x40, 0x11, 0x17, [0x0f, 0x08])
            );
            m.systemExclusive(
                2,
                1,
                MIDIUtils.gs(0x40, 0x12, 0x17, [0x06, 0x0d])
            );
            m.systemExclusive(
                3,
                1,
                MIDIUtils.gs(0x40, 0x10, 0x17, [0x06, 0x0d])
            );
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(100, 1, 0, 60);
            m.systemExclusive(120, 1, GS_RESET);
            m.systemExclusive(
                121,
                1,
                MIDIUtils.gs(0x40, 0x11, 0x17, [0x0f, 0x08])
            );
            m.systemExclusive(122, 1, GM_ON);
            m.systemExclusive(
                123,
                1,
                MIDIUtils.gs(0x40, 0x12, 0x17, [0x0b, 0x02])
            );
            m.systemExclusive(124, 1, XG_ON);
            m.systemExclusive(
                125,
                1,
                MIDIUtils.gs(0x40, 0x11, 0x17, [0x0b, 0x02])
            );
            m.noteOn(140, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        }
    ]
];

describe("the tracker ends in the same state as the synthesizer", () => {
    for (const [name, build] of cases) {
        test(name, () => {
            const midi = midiFile([0], build);
            expect(synthDiffs(midi, true, bankOptions)).toEqual([]);
            // The bank has a kit for every drum request of these songs
            expect(
                synthDiffs(midi, true, {}),
                "without a preset lookup"
            ).toEqual([]);
        });
    }

    test("no sound bank", () => {
        const midi = midiFile([0], (m) => {
            m.programChange(0, 1, 0, 5);
            m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x12, 0x15, [0x01]));
            m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0x02]));
            m.systemExclusive(3, 1, MIDIUtils.gs(0x40, 0x13, 0x15, [0x00]));
            m.systemExclusive(4, 1, MIDIUtils.gs(0x40, 0x10, 0x15, [0x00]));
            m.systemExclusive(10, 1, XG_ON);
            m.controllerChange(11, 1, 4, MIDIControllers.bankSelect, 127);
            m.programChange(12, 1, 4, 0);
            m.systemExclusive(13, 1, MIDIUtils.xg(0x08, 0x05, 0x07, [0x02]));
            m.systemExclusive(14, 1, MIDIUtils.xg(0x08, 0x06, 0x07, [0x02]));
            m.systemExclusive(15, 1, MIDIUtils.xg(0x08, 0x06, 0x07, [0x00]));
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(480, 1, 0, 60);
        });
        expect(synthDiffs(midi, false, { getPreset: () => undefined })).toEqual(
            []
        );
    });

    // The file moves the parts with Rx and RX PORT and resets in between
    test("locked receive channels", () => {
        const midi = midiFile([0], (m) => {
            m.addTrack("B", 1);
            m.systemExclusive(0, 1, GS_RESET);
            m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [5]));
            m.systemExclusive(11, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
            m.systemExclusive(11, 2, MIDIUtils.gs(0x00, 0x01, 0x12, [0]));
            m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x02, [4]));
            m.noteOn(15, 1, 0, 60, 100);
            m.noteOff(16, 1, 0, 60);
            m.systemExclusive(20, 1, GS_RESET);
            m.noteOn(30, 1, 3, 60, 100);
            m.noteOff(480, 1, 3, 60);
            m.noteOn(30, 2, 5, 60, 100);
            m.noteOff(480, 2, 5, 60);
        });
        // Part 2 is locked to channel 0, part 16 to channel 3 of port A, part 17 is off
        const lockedRx = new Map([
            [2, 0],
            [16, 3],
            [17, -1]
        ]);
        const diffs = synthDiffs(
            midi,
            false,
            { getPreset: () => undefined, lockedRx },
            (synth) => {
                for (const [part, rx] of lockedRx) {
                    const channel = synth.midiChannels[part];
                    if (rx >= 0) channel.setRxPort(rx >> 4);
                    channel.setMIDIParameter("rxChannel", rx);
                    channel.lockMIDIParameter("rxChannel", true);
                }
            }
        );
        expect(diffs).toEqual([]);
    });
});

// The values the tracker follows, by their parameter number.
// The routing values (drum map) are left out, a change of them is a routing change.
// Random pan and the poly pressure aren't tracked, only reported, so there is no value to compare
const valuesOf = (part: MIDIStateTracker["parts"][number]) =>
    new Map<number, number | boolean>([
        ...part.controllers.entries(),
        [PITCH_WHEEL_PARAMETER, part.pitchWheel],
        [PRESSURE_PARAMETER, part.pressure],
        [channelParameterId("keyShift"), part.keyShift],
        [POLY_MODE_PARAMETER, part.polyMode]
    ]);

// The values that changed without being in the event's written list
function unreportedChanges(midi: BasicMIDI) {
    const tracker = new MIDIStateTracker(midi, bankOptions);
    const unreported = new Array<string>();
    for (const { tr, ev } of midi.timeline) {
        const event = midi.tracks[tr].events[ev];
        const before = tracker.parts.map((part) => valuesOf(part));
        const written = new Set(tracker.process(event, tr).written);
        for (const [i, part] of tracker.parts.entries())
            for (const [parameter, value] of valuesOf(part))
                if (
                    value !== before[i].get(parameter) &&
                    !written.has(i * PART_PARAMETER_COUNT + parameter)
                )
                    unreported.push(
                        `${event.statusByte.toString(16)} at ${event.ticks}: part ${i} parameter ${parameter}`
                    );
    }
    return unreported;
}

// The external seek relies on it
describe("an event reports every part value it changes", () => {
    for (const [name, build] of cases) {
        test(name, () => {
            expect(unreportedChanges(midiFile([0], build))).toEqual([]);
        });
    }
});
