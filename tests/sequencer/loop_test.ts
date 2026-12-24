// Assertion tests for loops: where they end, what the jump does and how a seek treats the loop end.
import { describe, expect, test } from "vitest";
import {
    type BasicMIDI,
    type MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    SpessaLog,
    type SpessaSynthSequencer
} from "../../src";
import { bankOfPatches } from "../utils/bank_of_patches";
import { describeMessage } from "../utils/describe_message";
import { addMarker, addNote, addPort, midiFile } from "../utils/midi_file";
import {
    controllerOf,
    makeExternalSequencer,
    makeSequencer,
    playFor,
    STOP_MESSAGES
} from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

const { mainVolume } = MIDIControllers;

// Goes to the tick like an app that sets the time in ticks, which isn't public
const seekToTick = (seq: SpessaSynthSequencer, ticks: number) => {
    (seq as unknown as { setTimeTicks(t: number): void }).setTimeTicks(ticks);
};

// The new loop counts that the sequencer reports
function loopCountsOf(seq: SpessaSynthSequencer) {
    const counts = new Array<number>();
    seq.onEventCall = (e) => {
        if (e.type === "loopCountChange") counts.push(e.data.newCount);
    };
    return counts;
}

// A song whose event times add up to a tiny bit less than its duration, because of the tempo change
const songWithRounding = (build?: (m: MIDIBuilder) => void) =>
    midiFile(
        [0],
        (m) => {
            for (let i = 0; i < 11; i++)
                addNote(m, 10 + i * 77, 40 + i * 77, 1, 0);
            m.addEvent(500, 0, MIDIMessageTypes.setTempo, [0x07, 0x1a, 0x13]);
            build?.(m);
            addNote(m, 900, 1333, 1, 0, 61);
        },
        113
    );

describe("the loop end", () => {
    // Its tick is the one of the loop start again
    test("comes before the events of its tick", () => {
        const midi = midiFile([0], (m) => {
            addNote(m, 10, 900, 1, 0);
            m.noteOn(20, 1, 3, 64, 100);
            addMarker(m, 960, 1, "loopEnd");
            m.controllerChange(960, 1, 1, mainVolume, 50);
            m.noteOff(960, 1, 3, 64);
            addNote(m, 960, 1100, 1, 2, 67);
        });
        const { seq, sent } = makeExternalSequencer(midi);
        seq.loopCount = 1;
        seq.play();
        sent.length = 0;
        playFor(seq, 2, () => seq.loopCount === 0);
        // The jump stops the held note on channel 3
        expect(sent.slice(0, 3 + STOP_MESSAGES.length)).toEqual([
            "note 60 ch0",
            "note 64 ch3",
            "note off 60 ch0",
            ...STOP_MESSAGES
        ]);
    });

    test("after the last event of the song loops once its time comes", () => {
        const midi = midiFile([0], (m) => addNote(m, 10, 480, 1, 0));
        midi.loop = { start: 10, end: 960, type: "hard" };
        const seq = makeSequencer(midi);
        const counts = loopCountsOf(seq);
        seq.loopCount = 2;
        seq.play();
        playFor(seq, 0.99);
        expect(counts).toEqual([]);
        playFor(seq, 0.02);
        expect(counts).toEqual([1]);
        expect(seq.currentTime).toBeLessThan(0.1);
    });

    test("before the loop start doesn't loop", () => {
        const midi = midiFile([0], (m) => addNote(m, 10, 480, 1, 0));
        midi.loop = { start: 480, end: 100, type: "hard" };
        const seq = makeSequencer(midi);
        const counts = loopCountsOf(seq);
        seq.loopCount = 1;
        seq.play();
        playFor(seq, 1);
        expect(counts).toEqual([]);
        expect(seq.isFinished).toBe(true);
    });

    // The sequencer waits there, because the loop end has no event
    test("keeps the later events on time when looping is turned off while waiting for it", () => {
        const midi = midiFile([0], (m) => {
            addNote(m, 0, 480, 1, 0);
            m.controllerChange(960, 1, 0, mainVolume, 10);
            addNote(m, 1440, 1920, 1, 0);
        });
        midi.loop = { start: 0, end: 500, type: "soft" };
        const seq = makeSequencer(midi);
        seq.loopCount = Infinity;
        seq.play();
        // The last event before it is at 0.5 s, the loop end at 0.52 s
        playFor(seq, 0.505);
        seq.loopCount = 0;
        playFor(seq, 2, () => controllerOf(seq, 0, mainVolume) === 10);
        expect(seq.currentTime).toBeNear(1, 0.01);
    });
});

describe("a pause after the last event, before the loop end", () => {
    const midi = midiFile([0], (m) => addNote(m, 10, 480, 1, 0));
    midi.loop = { start: 10, end: 960, type: "hard" };

    test("goes on from there and loops", () => {
        const seq = makeSequencer(midi);
        const counts = loopCountsOf(seq);
        seq.loopCount = 2;
        seq.play();
        playFor(seq, 0.7);
        seq.pause();
        seq.play();
        expect(seq.currentTime).toBeNear(0.7, 0.01);
        playFor(seq, 0.4);
        expect(counts).toEqual([1]);
    });

    test("can be reached with a seek", () => {
        const seq = makeSequencer(midi);
        seq.loopCount = 2;
        seq.currentTime = 0.75;
        expect(seq.currentTime).toBe(0.75);
    });
});

// Such a jump doesn't reset or seek
describe("a soft loop", () => {
    // CC 111 is the loop start of RPG Maker. It comes after the port event, so the jump doesn't play that again
    test.each([
        ["first port", 0, 1],
        ["port at the loop start", 1, 0]
    ])("puts the tracks back on their %s", (_, atStart, later) => {
        const midi = midiFile([0], (m) => {
            if (atStart) addPort(m, 3, 1, atStart);
            m.controllerChange(5, 1, 0, 111, 0);
            m.programChange(10, 1, 0, 10);
            addNote(m, 20, 500, 1, 0);
            addPort(m, 960, 1, later);
            m.programChange(970, 1, 0, 30);
            addNote(m, 980, 1440, 1, 0, 62);
        });
        expect(midi.loop.type).toBe("soft");
        const seq = makeSequencer(midi);
        const counts = loopCountsOf(seq);
        seq.loopCount = 10;
        seq.play();
        // The song has 1.5 s, so this is before the port event in the second round
        playFor(seq, 2);
        expect(counts).toEqual([9]);
        const programOf = (port: number) =>
            seq.synth.midiChannels[port * 16].patch.program;
        expect(programOf(atStart)).toBe(10);
        expect(programOf(later)).toBe(30);
    });

    test("keeps the times of the events when the loop start has no event", () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(300, 1, 0, mainVolume, 90);
            m.controllerChange(720, 1, 0, mainVolume, 30);
            addNote(m, 0, 1200, 1, 0);
        });
        midi.loop = { start: 240, end: 960, type: "soft" };
        const seq = makeSequencer(midi);
        seq.loopCount = 1;
        seq.play();
        playFor(seq, 2, () => seq.loopCount === 0);
        expect(seq.currentTime).toBeNear(0.25, 0.01);
        playFor(seq, 2, () => controllerOf(seq, 0, mainVolume) === 90);
        // Tick 300
        expect(seq.currentTime).toBeNear(0.3125, 0.01);
    });

    // The note off is on the loop end tick, which doesn't play. The jump has stopped the note already
    test("doesn't start the notes from before the jump again after a pause", () => {
        const midi = midiFile([0], (m) => {
            addMarker(m, 0, 1, "loopStart");
            addNote(m, 10, 960, 1, 0, 64);
            addMarker(m, 960, 1, "loopEnd");
            addNote(m, 1000, 1100, 1, 0, 62);
        });
        midi.loop.type = "soft";
        const seq = makeSequencer(midi);
        seq.synth.soundBankManager.addSoundBank(
            bankOfPatches([[0, 0, 0, false]]),
            "main"
        );
        const notes = new Array<number>();
        seq.synth.onEventCall = (e) => {
            if (e.type === "noteOn") notes.push(e.data.midiNote);
        };
        seq.loopCount = 2;
        seq.play();
        playFor(seq, 2, () => seq.loopCount === 1);
        expect(notes).toEqual([64]);
        seq.pause();
        seq.play();
        expect(notes).toEqual([64]);
    });
});

describe("a seek past the end of a loop", () => {
    // The song fades out after the loop
    const midi = midiFile([0], (m) => {
        m.controllerChange(0, 1, 0, mainVolume, 90);
        addNote(m, 0, 480, 1, 0);
        m.controllerChange(720, 1, 0, mainVolume, 0);
        addNote(m, 960, 1200, 1, 0, 62);
    });
    midi.loop = { start: 0, end: 480, type: "soft" };

    for (const [name, seek] of [
        ["to the end of the song", (seq) => (seq.currentTime = midi.duration)],
        [
            "to a time after the fade-out",
            (seq) => (seq.currentTime = midi.midiTicksToSeconds(800))
        ],
        [
            "to a tick after the fade-out",
            (seq) => {
                seekToTick(seq, 800);
            }
        ]
    ] satisfies [string, (seq: SpessaSynthSequencer) => unknown][])
        test(`${name} stops at the loop end`, () => {
            const seq = makeSequencer(midi);
            const times = new Array<number>();
            seq.onEventCall = (e) => {
                if (e.type === "timeChange") times.push(e.data.newTime);
            };
            seq.loopCount = Infinity;
            seek(seq);
            expect(times).toEqual([0.5]);
            expect(seq.currentTime).toBe(0.5);
            expect(controllerOf(seq, 0, mainVolume)).toBe(90);
        });

    test("doesn't play the events of the loop end tick when the times add up to less", () => {
        const rounding = songWithRounding((m) =>
            m.controllerChange(1333, 1, 1, mainVolume, 7)
        );
        const seq = makeSequencer(rounding);
        seq.loopCount = Infinity;
        seq.play();
        seq.currentTime = rounding.duration;
        expect(controllerOf(seq, 1, mainVolume)).toBe(100);
    });
});

// The events that the sequencer reports after a seek to the end while it plays, and the note offs
function eventsAfterSeek(loopCount: number, external: boolean) {
    const midi = songWithRounding();
    const seq = makeSequencer(midi);
    seq.externalMIDIPlayback = external;
    seq.loopCount = loopCount;
    seq.play();
    seq.currentTime = midi.duration;
    const events = new Array<string>();
    seq.onEventCall = (e) => {
        if (e.type === "midiMessage") {
            if (e.data.message[0] === 0x80)
                events.push(describeMessage(e.data.message));
        } else if (e.type !== "metaEvent") events.push(e.type);
    };
    seq.synth.onEventCall = (e) => {
        if (e.type === "noteOff")
            events.push(`note off ${e.data.midiNote} ch${e.data.channel}`);
    };
    playFor(seq, 0.02);
    return { events, time: seq.currentTime, midi };
}

describe("a seek to the end while the song plays", () => {
    for (const [where, external] of [
        ["with the synthesizer", false],
        ["with an external device", true]
    ] as const) {
        // The loop end is the last tick here, and that one plays
        test(`loops with the next tick, ${where}`, () => {
            const { events, time, midi } = eventsAfterSeek(Infinity, external);
            expect(events).toEqual(["note off 61 ch0", "timeChange"]);
            expect(time).toBeLessThan(midi.duration / 2);
        });

        test(`ends the song once without a loop, ${where}`, () => {
            const { events } = eventsAfterSeek(0, external);
            expect(events).toEqual(["songEnded"]);
        });
    }
});

function loopCountsAfterPlay(midi: BasicMIDI) {
    const seq = makeSequencer(midi);
    const counts = loopCountsOf(seq);
    seq.loopCount = 2;
    seq.currentTime = midi.duration;
    seq.play();
    playFor(seq, 0.03);
    expect(seq.currentTime).toBeLessThan(midi.duration / 2);
    return counts;
}

// The times add up to less than the duration in the first song and to more in the second one
describe("play after a seek to the end while paused", () => {
    const song = (build?: (m: MIDIBuilder) => void) =>
        midiFile(
            [0],
            (m) => {
                for (let i = 0; i < 11; i++)
                    addNote(m, 10 + i * 63, 40 + i * 63, 1, 0);
                build?.(m);
            },
            60
        );

    test("starts over when the song ends there", () => {
        expect(loopCountsAfterPlay(songWithRounding())).toEqual([]);
        expect(loopCountsAfterPlay(song())).toEqual([]);
    });

    test("loops when the loop end is before the end", () => {
        const midi = song((m) => addMarker(m, 514, 1, "loopEnd"));
        expect(loopCountsAfterPlay(midi)).toEqual([1]);
    });
});

test("a finished song starts over from tick 0 when looping is turned on, not from the loop start", () => {
    const midi = midiFile([0], (m) => {
        addNote(m, 10, 480, 1, 0);
        addMarker(m, 480, 1, "loopStart");
        addNote(m, 480, 960, 1, 0, 62);
    });
    const seq = makeSequencer(midi);
    const counts = loopCountsOf(seq);
    seq.play();
    playFor(seq, 2);
    expect(seq.isFinished).toBe(true);
    seq.loopCount = 1;
    seq.play();
    playFor(seq, 0.01);
    expect(counts).toEqual([]);
    expect(seq.currentTime).toBeLessThan(0.1);
});
