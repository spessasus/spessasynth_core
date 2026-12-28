// Assertion tests for changes in the middle of a song with BasicMIDI.modify.
import { gsToneNumber } from "../../../src/midi/midi_tools/midi_utils/encode_sysex";
import { describe, expect, test } from "vitest";
import {
    type AnalyzedMessage,
    BasicMIDI,
    BasicSoundBank,
    type ChannelModification,
    type ClearableParameter,
    IndexedByteArray,
    MIDIBuilder,
    type MIDIController,
    MIDIControllers,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIPatchTools,
    MIDIUtils,
    type ModifyMIDIOptions,
    NonRegisteredParameterTypesMSB,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../../src";
import {
    type EditStep,
    parseModifications
} from "../../../src/midi/midi_tools/midi_editor/edit_steps";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { computingTime } from "../../utils/computing_time";
import { bankOfPatches } from "../../utils/bank_of_patches";
import { warningsOf } from "../../utils/warnings_of";

SpessaLog.setLogLevel(false, false, false);

const at = (ticks: number, change: ModifyMIDIOptions) => ({ ticks, change });
const channel = (
    change: ClearableParameter<ChannelModification>,
    number = 0
): ModifyMIDIOptions => ({ channels: new Map([[number, change]]) });
const volume = (value: ClearableParameter<number>) =>
    channel({ controllers: new Map([[MIDIControllers.mainVolume, value]]) });
const volumeOf = (step: EditStep) =>
    step.options.channelChanges
        .get(0)
        ?.controllers?.get(MIDIControllers.mainVolume);
const unitsOfStep = (step: EditStep) =>
    step.units.map((u) => `${u.part} ${u.unit}`).join(",");

test("entries are sorted, and the later one wins at one tick", () => {
    const steps = parseModifications([
        at(960, volume(3)),
        at(0, volume(1)),
        at(480, volume(9)),
        at(480, volume(2))
    ]);
    expect(steps.map((s) => `${s.ticks}:${volumeOf(s)}`)).toEqual([
        "0:1",
        "480:2",
        "960:3"
    ]);
});

test("an entry without tick 0 starts from empty options", () => {
    const steps = parseModifications([at(480, volume(2))]);
    expect(steps.map((s) => s.ticks)).toEqual([0, 480]);
    expect(steps[0].options.channelChanges.size).toBe(0);
    expect(unitsOfStep(steps[1])).toBe("0 controller7");
});

test("an empty list is one empty step", () => {
    const steps = parseModifications([]);
    expect(steps).toMatchObject([{ ticks: 0, units: [] }]);
    expect(steps[0].options.channelChanges.size).toBe(0);
    expect(steps[0].setup).toBeUndefined();
});

describe("a later entry", () => {
    const steps = parseModifications([
        at(0, { ...volume(1), midiParams: { volume: 0.5 } }),
        at(480, channel({ controllers: new Map([[MIDIControllers.pan, 20]]) })),
        at(960, { midiParams: { pan: 0.25 } })
    ]);

    test("keeps the locks it leaves out, and names only its own unit", () => {
        const { options, setup } = steps[1];
        expect(options.channelChanges.get(0)?.controllers).toEqual(
            new Map([
                [MIDIControllers.mainVolume, 1],
                [MIDIControllers.pan, 20]
            ])
        );
        expect(unitsOfStep(steps[1])).toBe("0 controller10");
        expect(setup).toBeUndefined();
    });

    test("keeps the global options it leaves out", () => {
        const { options, units, setup } = steps[2];
        expect(options.midiParams?.volume).toBe(0.5);
        expect(units).toHaveLength(0);
        expect(setup).toStrictEqual({ midiParams: { pan: 0.25 } });
    });

    test("that changes nothing makes no step", () => {
        expect(
            parseModifications([at(0, volume(5)), at(480, volume(5))])
        ).toHaveLength(1);
    });
});

// Ticks that no event can have
for (const ticks of [-1, 0.5, NaN]) {
    test(`tick ${ticks} throws`, () => {
        expect(() => parseModifications([at(ticks, volume(1))])).toThrow(
            "must be a whole number of 0 or more"
        );
    });
}

describe("the options for the whole song only work at tick 0", () => {
    for (const [name, change] of [
        ["the key shift", channel({ keyShift: 0 })],
        ["the fine tune", channel({ fineTune: 0 })],
        ["the receive channel", channel({ midiParams: { rxChannel: 3 } })],
        ["the system", { midiParams: { system: "gs" } }],
        ["the fallback reset", { fallbackReset: "gs" }]
    ] satisfies [string, ModifyMIDIOptions][]) {
        test(name, () => {
            expect(() => parseModifications([at(480, change)])).toThrow(
                "can only be set at tick 0, got it at tick 480"
            );
            expect(() => parseModifications([at(0, change)])).not.toThrow();
        });
    }
});

// The whole semitones of a fine tune go into the note numbers, so they can't change in the middle of the song
describe("a fine tune after tick 0", () => {
    const changeTune = (start: ChannelModification, fineTune: number) =>
        parseModifications(
            [
                at(0, channel(start)),
                at(480, channel({ midiParams: { fineTune } }))
            ],
            // The song ends before it, the values are checked anyway
            240
        );

    for (const [name, start, fineTune] of [
        ["100 cents", {}, 100],
        ["-100 cents", {}, -100],
        ["50 cents after 150", { midiParams: { fineTune: 150 } }, 50],
        ["150 cents after a clear", { midiParams: { fineTune: "clear" } }, 150],
        [
            "60 cents after 0 with 50 relative ones",
            { fineTune: 50, midiParams: { fineTune: 0 } },
            60
        ],
        // The notes follow the file's own fine tune until then, the whole semitones could be any
        ["0 cents as the first lock with 50 relative ones", { fineTune: 50 }, 0]
    ] satisfies [string, ChannelModification, number][]) {
        test(`${name} throws`, () => {
            expect(() => changeTune(start, fineTune)).toThrow(
                /fine tune of channel 0 .* tick 480/
            );
        });
    }

    for (const [name, start, fineTune] of [
        ["99 cents", {}, 99],
        ["199 cents after 150", { midiParams: { fineTune: 150 } }, 199],
        ["50 cents after a clear", { midiParams: { fineTune: "clear" } }, 50],
        [
            "40 cents after 0 with 50 relative ones",
            { fineTune: 50, midiParams: { fineTune: 0 } },
            40
        ],
        [
            "40 cents after a clear with 50 relative ones",
            { fineTune: 50, midiParams: { fineTune: "clear" } },
            40
        ],
        ["0 cents with 0 relative ones", { fineTune: 0 }, 0]
    ] satisfies [string, ChannelModification, number][]) {
        test(`${name} works`, () => {
            expect(() => changeTune(start, fineTune)).not.toThrow();
        });
    }
});

describe("a value after a clear keeps the rest cleared", () => {
    test("in the drum setup of a channel", () => {
        const [, step] = parseModifications([
            at(0, channel({ drumParams: "clear" }, 9)),
            at(480, channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9))
        ]);
        const map = step.options.channelChanges.get(9)?.drumParams as Map<
            number,
            unknown
        >;
        expect(map.size).toBe(128);
        expect(map.get(37)).toBe("clear");
        expect(map.get(38)).toMatchObject({ level: 20, pan: "clear" });
        expect(unitsOfStep(step)).toBe("9 drumKey38:level");
    });

    test("in a User Drum Set", () => {
        const change = {
            userDrumParams: new Map([[0, new Map([[38, { level: 20 }]])]])
        };
        const [, step] = parseModifications([
            at(0, { userDrumParams: new Map([[0, "clear" as const]]) }),
            at(480, change)
        ]);
        const set = step.options.userDrumParams?.get(0) as Map<number, unknown>;
        expect(set.get(37)).toBe("clear");
        expect(set.get(38)).toMatchObject({
            level: 20,
            sourceNoteNumber: "clear"
        });
        expect(step.setup).toStrictEqual(change);
    });
});

const drumPatch = (program: number) => ({
    bankMSB: 0,
    bankLSB: 0,
    program,
    isGMGSDrum: true
});

// The synth resets the drum parameters on a program change
test("a new patch writes all drum locks again", () => {
    const steps = parseModifications([
        at(
            0,
            channel(
                {
                    patch: drumPatch(0),
                    drumParams: new Map([[38, { level: 20 }]])
                },
                9
            )
        ),
        at(480, channel({ patch: drumPatch(8) }, 9))
    ]);
    expect(unitsOfStep(steps[1])).toBe("9 patch,9 drums");
});

// Only a pan turns random pan off
test("random pan off with a locked pan writes the pan", () => {
    const steps = parseModifications([
        at(
            0,
            channel({
                controllers: new Map([[MIDIControllers.pan, 64]]),
                midiParams: { randomPan: true }
            })
        ),
        at(480, channel({ midiParams: { randomPan: false } }))
    ]);
    expect(unitsOfStep(steps[1])).toBe("0 controller10");
});

test("the caller's list is not changed", () => {
    const list = [
        at(0, channel({ drumParams: "clear" }, 9)),
        at(480, channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9)),
        at(960, channel({ drumParams: new Map([[38, { level: 30 }]]) }, 9)),
        at(240, volume(3))
    ];
    const before = structuredClone(list);
    parseModifications(list);
    expect(list).toStrictEqual(before);
});

const reverb = {
    level: 64,
    preLowpass: 0,
    character: 4,
    time: 64,
    delayFeedback: 0,
    preDelayTime: 0
};

test("what the whole edit decides once is the same in every step", () => {
    const steps = parseModifications([
        at(0, {}),
        at(480, { gsReverbParams: reverb })
    ]);
    expect(steps.map((s) => s.options.hasGSEffects)).toEqual([true, true]);
});

const isCC = (e: MIDIMessage, cc: MIDIController) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
    e.data[0] === cc;
const isNoteOn = (e: MIDIMessage) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn && e.data[1] > 0;
const isProgramChange = (e: MIDIMessage) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.programChange;

/**
 * A file with a reset at tick 0 on its first track and short notes of channel 0 on its second track.
 */
function newFile(noteTicks: number[], system: "gs" | "xg" = "gs") {
    const midi = new MIDIBuilder({ name: "timed", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, system)]);
    for (const ticks of noteTicks) {
        midi.noteOn(ticks, 1, 0, 60, 100);
        midi.noteOff(ticks + 60, 1, 0, 60);
    }
    return midi;
}

/**
 * Removes the reset that newFile puts on the first track.
 */
function deleteReset(midi: BasicMIDI) {
    midi.tracks[0].deleteEvent(
        midi.tracks[0].events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.systemExclusive
        )
    );
}

/**
 * The file's own volume: 64 at tick 0 and 100 at tick 720.
 */
function volumeFile(noteTicks: number[]) {
    const midi = newFile(noteTicks);
    midi.controllerChange(0, 1, 0, MIDIControllers.mainVolume, 64);
    midi.controllerChange(720, 1, 0, MIDIControllers.mainVolume, 100);
    midi.flush();
    return midi;
}

/**
 * The values of a controller in the second track as "tick:value", in file order.
 */
const valuesOf = (
    midi: BasicMIDI,
    cc: MIDIController = MIDIControllers.mainVolume
) =>
    midi.tracks[1].events
        .filter((e) => isCC(e, cc))
        .map((e) => `${e.ticks}:${e.data[1]}`)
        .join(",");

/**
 * The controller value right before the note on at a tick in the second track, undefined for anything else there.
 */
function volumeBeforeNote(midi: BasicMIDI, ticks: number) {
    const events = midi.tracks[1].events;
    const e =
        events[events.findIndex((n) => isNoteOn(n) && n.ticks === ticks) - 1];
    return isCC(e, MIDIControllers.mainVolume) ? e.data[1] : undefined;
}

/**
 * Sets the channel that part 1 receives.
 */
const partOneOn = (value: number, ticks: number, system: "gs" | "xg" = "gs") =>
    MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            part: 1,
            parameter: "rxChannel",
            value,
            relative: system === "gs"
        },
        { ticks, port: 0, preferredSystem: system }
    )[0];
/**
 * A GS Rx CHANNEL message at tick 0 that puts part 1 of port A on channel 0.
 */
const partOneOnChannelZero = () => partOneOn(0, 0);

describe("a clear only works for the whole song", () => {
    for (const [name, change] of [
        ["channels.0", channel("clear")],
        ["channels.0.patch", channel({ patch: "clear" })],
        ["channels.0.controllers.7", volume("clear")],
        [
            "channels.0.midiParams.pitchWheel",
            channel({ midiParams: { pitchWheel: "clear" } })
        ],
        ["channels.0.drumParams", channel({ drumParams: "clear" })],
        [
            "channels.0.drumParams.38",
            channel({ drumParams: new Map([[38, "clear"]]) })
        ],
        [
            "channels.0.drumParams.38.pan",
            channel({ drumParams: new Map([[38, { level: 1, pan: "clear" }]]) })
        ],
        ["midiParams.volume", { midiParams: { volume: "clear" } }],
        ["gsReverbParams", { gsReverbParams: "clear" }],
        ["xgInsertionParams.1", { xgInsertionParams: new Map([[1, "clear"]]) }],
        ["userDrumParams.0", { userDrumParams: new Map([[0, "clear"]]) }],
        [
            "userDrumParams.0.38.level",
            {
                userDrumParams: new Map([
                    [0, new Map([[38, { level: "clear" }]])]
                ])
            }
        ]
    ] satisfies [string, ModifyMIDIOptions][]) {
        test(name, () => {
            const midi = volumeFile([0, 480, 960]);
            const before = midi.writeMIDI();
            expect(() => {
                midi.modify([at(0, volume(1)), at(480, change)]);
            }).toThrow(`tick 480 for ${name}.`);
            expect(midi.writeMIDI()).toEqual(before);
            expect(() => parseModifications([at(0, change)])).not.toThrow();
        });
    }

    // A preset has its whole sound bank with it, which can have any names
    test("the name of a preset is no clear", () => {
        const patch = { ...drumPatch(1), name: "clear" };
        expect(() =>
            parseModifications([at(480, channel({ patch }))])
        ).not.toThrow();
    });

    test("an option that is cleared from the start can get a value later", () => {
        const midi = volumeFile([0, 480, 960]);
        midi.modify([at(0, volume("clear")), at(480, volume(2))]);
        expect(valuesOf(midi)).toBe("480:2");
    });
});

// The first note writes the values of its own tick
test("entries before the first note give one message", () => {
    const midi = volumeFile([960]);
    midi.modify([at(0, volume(1)), at(480, volume(2))]);
    expect(valuesOf(midi)).toBe("960:2");
    expect(volumeBeforeNote(midi, 960)).toBe(2);
});

test("the first note after a reset later in the song gets the new value", () => {
    const midi = volumeFile([0, 480, 960]);
    midi.tracks[0].pushEvents([MIDIUtils.reset(720, "gs")]);
    midi.flush();
    midi.modify([at(0, volume(1)), at(480, volume(2))]);
    expect(volumeBeforeNote(midi, 0)).toBe(1);
    expect(volumeBeforeNote(midi, 960)).toBe(2);
});

// A selection that two data entries read
test("a selection is deleted only with a data entry that is deleted", () => {
    const midi = newFile([0, 480, 960]);
    midi.controllerChange(0, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    midi.controllerChange(0, 1, 0, MIDIControllers.registeredParameterLSB, 0);
    midi.controllerChange(0, 1, 0, MIDIControllers.dataEntryMSB, 12);
    midi.controllerChange(720, 1, 0, MIDIControllers.dataEntryMSB, 24);
    midi.flush();
    midi.modify([at(480, channel({ midiParams: { pitchWheelRange: 5 } }))]);
    const selection =
        valuesOf(midi, MIDIControllers.registeredParameterMSB) +
        " " +
        valuesOf(midi, MIDIControllers.registeredParameterLSB);
    const data = valuesOf(midi, MIDIControllers.dataEntryMSB);
    expect(selection).toBe("0:0,480:0 0:0,480:0");
    expect(data).toBe("0:12,480:5");
});

/**
 * A file like the one from newFile with a single note of channel 0, held from tick 0 to the given one.
 */
function heldFile(until: number) {
    const midi = newFile([]);
    midi.noteOn(0, 1, 0, 60, 100);
    midi.noteOff(until, 1, 0, 60);
    midi.flush();
    return midi;
}

/**
 * Plays a file in the synthesizer up to a tick and returns it, without a sound bank by default.
 */
function playTo(midi: BasicMIDI, ticks: number, bank?: BasicSoundBank) {
    const synth = new SpessaSynthProcessor(44_100);
    if (bank) synth.soundBankManager.addSoundBank(bank, "bank");
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const seconds = midi.midiTicksToSeconds(ticks);
    for (let i = 0; i < Math.ceil((seconds * 44_100) / 128); i++) {
        seq.processTick();
        synth.process(l, r, 0, 128);
    }
    return synth;
}

const fromOneToTwo = [at(0, volume(1)), at(480, volume(2))];

// Nothing else happens in the file at the tick of the change
test("a change during a held note is at its own tick", () => {
    const midi = heldFile(1920);
    midi.modify(fromOneToTwo);
    expect(valuesOf(midi)).toBe("0:1,480:2");
});

test("a note at the tick of the change plays with the new value", () => {
    const midi = newFile([0, 480]);
    midi.flush();
    midi.modify(fromOneToTwo);
    expect(valuesOf(midi)).toBe("0:1,480:2");
    expect(volumeBeforeNote(midi, 480)).toBe(2);
});

test("a reset at the tick of the change, the first note after it writes the new value", () => {
    const midi = newFile([0, 480]);
    midi.tracks[0].pushEvents([MIDIUtils.reset(480, "gs")]);
    midi.flush();
    midi.modify(fromOneToTwo);
    expect(valuesOf(midi)).toBe("0:1,480:2");
    expect(
        midi.tracks[0].events.filter((e) => isCC(e, MIDIControllers.mainVolume))
    ).toHaveLength(0);
    expect(volumeBeforeNote(midi, 480)).toBe(2);
});

test("two entries before the next event keep their ticks", () => {
    const midi = heldFile(1920);
    midi.modify([...fromOneToTwo, at(720, volume(3))]);
    expect(valuesOf(midi)).toBe("0:1,480:2,720:3");
});

test("an entry after the last event writes nothing", () => {
    const changed = heldFile(1920);
    const warnings = warningsOf(() => {
        changed.modify([at(0, volume(1)), at(99_999, volume(2))]);
    });
    expect(valuesOf(changed)).toBe("0:1");
    expect(warnings).toHaveLength(0);
});

describe("the file's own volume at 240 and 600", () => {
    const file = () => {
        const midi = heldFile(1920);
        midi.controllerChange(240, 1, 0, MIDIControllers.mainVolume, 80);
        midi.controllerChange(600, 1, 0, MIDIControllers.mainVolume, 90);
        midi.flush();
        return midi;
    };

    test("is removed with a lock at tick 0", () => {
        const midi = file();
        midi.modify(fromOneToTwo);
        expect(valuesOf(midi)).toBe("0:1,480:2");
    });

    test("stays as written before a change that is the first lock", () => {
        const midi = file();
        midi.modify([at(480, volume(2))]);
        expect(valuesOf(midi)).toBe("240:80,480:2");
    });
});

test("a Reset All Controllers after the change is followed by the new value", () => {
    const modulation = (value: number) =>
        channel({
            controllers: new Map([[MIDIControllers.modulationWheel, value]])
        });
    const midi = heldFile(1920);
    midi.controllerChange(600, 1, 0, MIDIControllers.resetAllControllers, 0);
    midi.flush();
    midi.modify([at(0, modulation(10)), at(480, modulation(20))]);
    const values = valuesOf(midi, MIDIControllers.modulationWheel);
    expect(values).toBe("0:10,480:20,600:20");
});

// The synth resets the drum parameters on the new program change
test("a new patch on a drum part writes its drum locks again, once", () => {
    const midi = newFile([]);
    midi.noteOn(0, 1, 9, 38, 100);
    midi.noteOff(960, 1, 9, 38);
    midi.flush();
    midi.modify([
        at(
            0,
            channel(
                {
                    patch: drumPatch(0),
                    drumParams: new Map([[38, { level: 20 }]])
                },
                9
            )
        ),
        at(480, channel({ patch: drumPatch(8) }, 9))
    ]);
    const after = midi.tracks[1].events.filter((e) => e.ticks === 480);
    const program = after.findIndex((e) => isProgramChange(e));
    const nrpn = after.findIndex(
        (e) =>
            isCC(e, MIDIControllers.nonRegisteredParameterMSB) &&
            e.data[1] === NonRegisteredParameterTypesMSB.drumLevel
    );
    const selections = after.filter((e) =>
        isCC(e, MIDIControllers.nonRegisteredParameterMSB)
    );
    const data = after.find((e) => isCC(e, MIDIControllers.dataEntryMSB));
    expect(after[program]?.data[0]).toBe(8);
    expect(nrpn).toBeGreaterThan(program);
    expect(selections).toHaveLength(1);
    expect(data?.data[1]).toBe(20);
});

test("turning random pan off in the middle of the song writes the locked pan", () => {
    const midi = heldFile(1920);
    midi.modify([
        at(
            0,
            channel({
                controllers: new Map([[MIDIControllers.pan, 64]]),
                midiParams: { randomPan: true }
            })
        ),
        at(480, channel({ midiParams: { randomPan: false } }))
    ]);
    const values = valuesOf(midi, MIDIControllers.pan);
    expect(values.split(",").at(-1)).toBe("480:64");
    expect(playTo(midi, 600).midiChannels[0].midiParameters.randomPan).toBe(
        false
    );
});

test("two parts on one channel each play their own change", () => {
    const midi = heldFile(1920);
    midi.tracks[0].pushEvents([partOneOnChannelZero()]);
    midi.flush();
    const volumes = (first: number, second: number): ModifyMIDIOptions => ({
        channels: new Map([
            ...(volume(first).channels ?? []),
            [
                1,
                {
                    controllers: new Map([[MIDIControllers.mainVolume, second]])
                }
            ]
        ])
    });
    midi.modify([at(0, volumes(10, 20)), at(480, volumes(30, 40))]);
    const played = (ticks: number) =>
        playTo(midi, ticks)
            .midiChannels.slice(0, 2)
            .map((c) => c.midiControllers[MIDIControllers.mainVolume] >> 7)
            .join(",");
    expect(played(400)).toBe("10,20");
    expect(played(600)).toBe("30,40");
});

// The track names pick the ports, so no track can take a MIDI Port event.
// The change is due on the track of port A, where a GS part message reaches port B but not port C
describe("a file that picks its ports by track name", () => {
    /**
     * Changes the volume of a port's first part at tick 480 and plays the file to tick 600.
     */
    const changeVolume = (letter: string, port: number) => {
        const midi = new MIDIBuilder({ name: "names", format: 1 });
        midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
        for (const [i, name] of ["A1 piano", `${letter}1 bass`].entries()) {
            const track = i + 1;
            midi.addTrack(name, i * port);
            midi.tracks[track].deleteEvent(
                midi.tracks[track].events.findIndex(
                    (e) => e.statusByte === MIDIMessageTypes.midiPort
                )
            );
            midi.noteOn(0, track, 0, 60, 100);
            midi.noteOff(960, track, 0, 60);
        }
        midi.controllerChange(500, 1, 0, MIDIControllers.pan, 30);
        midi.flush();
        const part = port * 16;
        midi.modify([
            at(
                480,
                channel(
                    { controllers: new Map([[MIDIControllers.mainVolume, 2]]) },
                    part
                )
            )
        ]);
        const events = midi.tracks.slice(1).flatMap((t) => t.events);
        expect(
            events.filter((e) => e.statusByte === MIDIMessageTypes.midiPort)
        ).toHaveLength(0);
        expect(midi.portChannelOffsetMap).toContain(part);
        const { midiChannels } = playTo(midi, 600);
        return {
            messages: midi.tracks.map((t) =>
                t.events
                    .filter((e) => isCC(e, MIDIControllers.mainVolume))
                    .map((e) => `${e.ticks}:${e.data[1]}`)
                    .join(",")
            ),
            played: [0, part].map(
                (c) =>
                    midiChannels[c].midiControllers[
                        MIDIControllers.mainVolume
                    ] >> 7
            )
        };
    };

    test("gets a change on port B as a part message", () => {
        const { messages, played } = changeVolume("B", 1);
        expect(messages).toEqual(["", "", ""]);
        expect(played).toEqual([100, 2]);
    });

    test("gets a change on port C at the part's next event there", () => {
        const { messages, played } = changeVolume("C", 2);
        expect(messages).toEqual(["", "", "960:2"]);
        expect(played).toEqual([100, 100]);
    });
});

test("a fade of 1,000 entries has every value at its tick, in under 5 seconds", () => {
    const midi = heldFile(10_000);
    const fade = Array.from({ length: 1000 }, (_, i) =>
        at(i * 10, volume(i % 128))
    );
    const time = computingTime(() => {
        midi.modify(fade);
    });
    expect(valuesOf(midi)).toBe(
        fade.map(({ ticks }, i) => `${ticks}:${i % 128}`).join(",")
    );
    expect(time).toBeLessThan(5000);
});

// The tracks of a format 2 file play one after another, their ticks count through the whole song
test("a change in the second track of a format 2 file goes on that track", () => {
    // A held note from tick 0 to 960, then the end of the track
    const body = [
        0x00, 0x90, 0x3c, 0x64, 0x87, 0x40, 0x80, 0x3c, 0x40, 0x00, 0xff, 0x2f,
        0x00
    ];
    const track = [0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, body.length, ...body];
    const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 2, 0, 2, 0x01, 0xe0];
    const midi = BasicMIDI.fromArrayBuffer(
        new Uint8Array([...header, ...track, ...track]).buffer
    );
    midi.modify([at(1200, volume(2))]);
    const volumes = midi.tracks.map((t) =>
        t.events
            .filter((e) => isCC(e, MIDIControllers.mainVolume))
            .map((e) => `${e.ticks}:${e.data[1]}`)
            .join(",")
    );
    expect(volumes.join("/")).toBe("/1200:2");
});

/**
 * The System Exclusive entries of a file in playback order, as "tick:what:value".
 */
function setupOf(midi: BasicMIDI) {
    const entries = new Array<string>();
    midi.iterate((e, track) => {
        if (e.statusByte !== MIDIMessageTypes.systemExclusive) return;
        for (const syx of MIDIUtils.analyzeSysEx(e.data)) {
            const what =
                syx.type === "User Drum Setup"
                    ? `set ${syx.drumSet} key ${syx.midiNote} ${syx.parameter}`
                    : "parameter" in syx
                      ? `${syx.type} ${syx.parameter}`
                      : syx.type;
            const value =
                "value" in syx && typeof syx.value === "number"
                    ? Number(syx.value.toFixed(2))
                    : "value" in syx
                      ? String(syx.value)
                      : "";
            entries.push(`${e.ticks}:${what}:${value}:track ${track}`);
        }
    });
    return entries;
}

/**
 * The entries of {@link setupOf} that name one of the given things, without their track.
 */
const setupWith = (midi: BasicMIDI, ...names: string[]) =>
    setupOf(midi)
        .filter((entry) => names.some((name) => entry.includes(name)))
        .map((entry) => entry.replace(/:track \d+$/, ""))
        .join(",");

const masterVolume = (value: number): ModifyMIDIOptions => ({
    midiParams: { volume: value }
});
const chorus = {
    level: 64,
    preLowpass: 0,
    feedback: 8,
    delay: 80,
    rate: 3,
    depth: 19,
    sendLevelToReverb: 0,
    sendLevelToDelay: 0
};

test("the master volume changes at its tick", () => {
    const midi = heldFile(1920);
    midi.modify([at(0, masterVolume(1)), at(480, masterVolume(0.5))]);
    const volumes = setupWith(midi, "Global MIDI Param volume");
    expect(volumes).toBe(
        "0:Global MIDI Param volume:1,480:Global MIDI Param volume:0.5"
    );
});

test("a new reverb next to a chorus that stays writes only the reverb", () => {
    const midi = heldFile(1920);
    midi.modify([
        at(0, { gsReverbParams: reverb, gsChorusParams: chorus }),
        at(480, { gsReverbParams: { ...reverb, time: 100 } })
    ]);
    const entries = setupOf(midi).filter((entry) => entry.startsWith("480:"));
    expect(entries).toHaveLength(Object.keys(reverb).length);
    expect(
        entries.filter((entry) => !entry.includes("GS Reverb Param"))
    ).toHaveLength(0);
    expect(entries).toContainEqual(expect.stringContaining("time:100"));
});

test("an effect only in a later entry still gets a reset in a file without one", () => {
    const midi = heldFile(1920);
    deleteReset(midi);
    midi.flush();
    midi.modify([
        at(480, {
            gsDelayParams: {
                level: 64,
                preLowpass: 0,
                timeCenter: 97,
                timeRatioLeft: 1,
                timeRatioRight: 1,
                levelCenter: 127,
                levelLeft: 0,
                levelRight: 0,
                feedback: 80,
                sendLevelToReverb: 0
            }
        })
    ]);
    const systems = setupWith(midi, "Global MIDI Param system");
    const delays = setupOf(midi).filter((entry) => entry.includes("GS Delay"));
    expect(systems).toBe("0:Global MIDI Param system:gs");
    expect(delays).toHaveLength(10);
    expect(delays.filter((entry) => !entry.startsWith("480:"))).toHaveLength(0);
});

// A cleared system. The walk reaches the setup's track after the change started
test("a cleared system has the first value in its setup and the change at its tick", () => {
    const midi = newFile([]);
    midi.noteOn(240, 1, 0, 60, 100);
    midi.noteOff(960, 1, 0, 60);
    midi.tracks[0].pushEvents([MIDIUtils.reset(1920, "gs")]);
    midi.flush();
    midi.modify([
        at(0, { midiParams: { system: "clear", volume: 1 } }),
        at(480, masterVolume(0.5))
    ]);
    const entries = setupOf(midi)
        .map((entry) => entry.replace("Global MIDI Param ", ""))
        .join(",");
    expect(entries).toBe("240:volume:1:track 0,480:volume:0.5:track 1");
});

test("a change before the first meaningful reset goes in at its tick, and in the reset's setup", () => {
    const midi = newFile([0, 480, 960]);
    deleteReset(midi);
    midi.tracks[0].pushEvents([MIDIUtils.reset(960, "gs")]);
    midi.flush();
    midi.modify([at(480, masterVolume(0.5))]);
    const entries = setupWith(midi, "Global MIDI Param");
    expect(entries).toBe(
        "480:Global MIDI Param volume:0.5,960:Global MIDI Param system:gs,960:Global MIDI Param volume:0.5"
    );
});

test("a User Drum Set changes at its tick, and the file's own change after it is gone", () => {
    const midi = heldFile(1920);
    midi.tracks[0].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "User Drum Setup",
                drumSet: 0,
                midiNote: 38,
                parameter: "level",
                value: 99
            },
            { ticks: 600, preferredSystem: "gs" }
        )
    );
    midi.flush();
    midi.modify([
        at(480, {
            userDrumParams: new Map([[0, new Map([[38, { level: 20 }]])]])
        })
    ]);
    const entries = setupWith(midi, "key 38");
    expect(entries).toBe("480:set 0 key 38 level:20");
});

const isNoteOff = (e: MIDIMessage) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.noteOff;

/**
 * The note numbers of the second track as "tick:key", the note offs after a slash.
 */
function keysOf(midi: BasicMIDI) {
    const events = midi.tracks[1].events;
    return [isNoteOn, isNoteOff]
        .map((isWanted) =>
            events
                .filter((e) => isWanted(e))
                .map((e) => `${e.ticks}:${e.data[0]}`)
                .join(",")
        )
        .join("/");
}

/**
 * The fine tune in whole cents and the key shift of a part once the song played up to a tick.
 */
function tuningAt(midi: BasicMIDI, ticks: number, part = 0) {
    const { fineTune, keyShift } = playTo(midi, ticks).midiChannels[part]
        .midiParameters;
    return `${Math.round(fineTune)}/${keyShift}`;
}

/**
 * The volume and the key shift of a part.
 */
const lockedOptions = (value: number) =>
    ({
        controllers: new Map([[MIDIControllers.mainVolume, value]]),
        midiParams: { keyShift: value }
    }) satisfies ChannelModification;

test("the whole semitones of a fine tune go into the notes, a later one changes only the cents", () => {
    const fineTunes = [
        at(0, channel({ midiParams: { fineTune: 110 } })),
        at(480, channel({ midiParams: { fineTune: 150 } }))
    ];
    const midi = newFile([0, 960]);
    midi.flush();
    midi.modify(fineTunes);
    expect(keysOf(midi)).toBe("0:61,960:61/60:61,1020:61");
    expect(tuningAt(midi, 400)).toBe("10/0");
    expect(tuningAt(midi, 700)).toBe("50/0");
    // A note held over the change ends on its own key
    const held = heldFile(960);
    held.modify(fineTunes);
    expect(keysOf(held)).toBe("0:61/960:61");
});

test("the notes of a channel play with the shift of its lead part, the other part keeps its own tuning", () => {
    const midi = newFile([0, 960]);
    midi.tracks[0].pushEvents([partOneOnChannelZero()]);
    midi.flush();
    midi.modify([
        at(0, channel({ midiParams: { fineTune: 210 } })),
        at(480, channel({ midiParams: { fineTune: 250 } }))
    ]);
    const tunings = [
        [400, 0],
        [400, 1],
        [1000, 0],
        [1000, 1]
    ].map(([ticks, part]) => tuningAt(midi, ticks, part));
    expect(keysOf(midi)).toBe("0:62,960:62/60:62,1020:62");
    expect(tunings.join(" ")).toBe("10/0 0/-2 50/0 0/-2");
});

test("a channel that the file doesn't have is left out", () => {
    const midi = heldFile(1920);
    const change = (value: number) => ({
        channels: new Map(
            [0, 99].map((c) => [c, lockedOptions(value)] as const)
        )
    });
    expect(() => {
        midi.modify([at(0, change(1)), at(480, change(2)), at(960, change(3))]);
    }).not.toThrow();
    expect(valuesOf(midi)).toBe("0:1,480:2,960:3");
});

describe("a drum patch turns part 10 back into a drum part", () => {
    const file = () => {
        const midi = newFile([]);
        for (const ticks of [0, 960]) {
            midi.noteOn(ticks, 1, 9, 40, 100);
            midi.noteOff(ticks + 60, 1, 9, 40);
        }
        return midi;
    };
    const drumMapsOf = (midi: BasicMIDI) =>
        [240, 1000].map(
            (ticks) =>
                playTo(midi, ticks).midiChannels[9].midiParameters.drumMap
        );
    const drumsAt480 = at(480, channel({ patch: drumPatch(0) }, 9));

    test("after a melodic patch", () => {
        const midi = file();
        midi.flush();
        midi.modify([
            at(
                0,
                channel({ patch: { ...drumPatch(5), isGMGSDrum: false } }, 9)
            ),
            drumsAt480
        ]);
        expect(drumMapsOf(midi)).toEqual([0, 1]);
    });

    test("after the file turned its drums off", () => {
        const midi = file();
        midi.tracks[0].pushEvents(
            MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    part: 9,
                    parameter: "drumMap",
                    value: 0
                },
                { ticks: 0, port: 0, preferredSystem: "gs" }
            )
        );
        midi.flush();
        midi.modify([drumsAt480]);
        expect(drumMapsOf(midi)).toEqual([0, 1]);
    });
});

// A preset is a valid patch, and it points back to its sound bank
describe("a preset works like its bank and program numbers", () => {
    for (const [name, before] of [
        ["as the first change of the channel", []],
        ["after another patch", [at(0, channel({ patch: drumPatch(5) }))]]
    ] as const) {
        test(name, () => {
            const preset = SoundBankLoader.fromArrayBuffer(
                BasicSoundBank.getSampleSoundBankFile()
            ).presets[0];
            const [withPreset, withNumbers] = [
                preset,
                MIDIPatchTools.fromMIDIString(preset.toMIDIString())
            ].map((patch) => {
                const midi = newFile([0, 960]);
                midi.flush();
                midi.modify([...before, at(480, channel({ patch }))]);
                return midi.writeMIDI();
            });
            expect(withPreset).toEqual(withNumbers);
        });
    }
});

// The changes need a reset, but the song never reaches them
describe("a change after the last event doesn't change a file without a reset", () => {
    for (const [name, change] of [
        ["the master volume", { midiParams: { volume: 0.5 } }],
        ["a patch", channel({ patch: drumPatch(5) })],
        ["an effect", { gsReverbParams: reverb }]
    ] satisfies [string, ModifyMIDIOptions][]) {
        test(name, () => {
            const midi = heldFile(960);
            deleteReset(midi);
            midi.flush();
            const before = midi.writeMIDI();
            midi.modify([at(99_999, change)]);
            expect(midi.writeMIDI()).toEqual(before);
        });
    }
});

test("a wrong value after the last event still throws", () => {
    expect(() => {
        heldFile(960).modify([at(99_999, volume(200))]);
    }).toThrow();
});

// Part 1 shares the channel of part 0. A pan of 0 is random on GS, so it has no part message there
test("a later value goes in where the one before it had no place", () => {
    const midi = heldFile(1920);
    midi.tracks[0].pushEvents([partOneOnChannelZero()]);
    midi.flush();
    const pan = (value: number) =>
        channel({ controllers: new Map([[MIDIControllers.pan, value]]) }, 1);
    const warnings = warningsOf(() => {
        midi.modify([at(480, pan(0)), at(720, pan(90))]);
    });
    const played =
        playTo(midi, 1200).midiChannels[1].midiControllers[
            MIDIControllers.pan
        ] >> 7;
    expect(played).toBe(90);
    expect(warnings).toHaveLength(0);
});

// XG has no part message for these, so they have no place on a shared channel after the first note
describe.each([
    ["fine tune", "fineTune", 50, 0],
    // Its part message ends at 200 cents
    ["modulation depth of 600 cents", "modulationDepth", 600, 50]
] as const)("an XG %s on a shared channel", (_, parameter, value, original) => {
    const file = () => {
        const midi = newFile([0, 960], "xg");
        midi.tracks[0].pushEvents([partOneOn(0, 0, "xg")]);
        midi.flush();
        return midi;
    };
    const change = at(480, channel({ midiParams: { [parameter]: value } }));
    const played = (midi: BasicMIDI) =>
        playTo(midi, 1000)
            .midiChannels.slice(0, 2)
            .map((c) => c.midiParameters[parameter]);

    test("warns and changes no part while it has no place", () => {
        const midi = file();
        const warnings = warningsOf(() => {
            midi.modify([change]);
        });
        expect(keysOf(midi)).toBe("0:60,960:60/60:60,1020:60");
        expect(played(midi)).toEqual([original, original]);
        expect(warnings).toHaveLength(1);
    });

    test("goes in once the other part leaves the channel", () => {
        const midi = file();
        midi.tracks[0].pushEvents([partOneOn(1, 720, "xg")]);
        midi.flush();
        midi.modify([change]);
        expect(keysOf(midi)).toBe("0:60,960:60/60:60,1020:60");
        expect(played(midi)).toEqual([value, original]);
    });
});

// The System Exclusive is on a track that plays after the one the change goes on
test("a change at the tick where its part leaves a shared channel reaches only that part", () => {
    const midi = newFile([0, 1200]);
    midi.tracks[0].pushEvents([partOneOnChannelZero()]);
    midi.addTrack("track 3");
    midi.tracks[2].pushEvents([partOneOn(1, 480)]);
    midi.flush();
    midi.modify([
        at(480, {
            channels: new Map([
                [
                    1,
                    { controllers: new Map([[MIDIControllers.mainVolume, 33]]) }
                ]
            ])
        })
    ]);
    const played = [0, 1].map(
        (c) =>
            playTo(midi, 1300).midiChannels[c].midiControllers[
                MIDIControllers.mainVolume
            ] >> 7
    );
    expect(played).toEqual([100, 33]);
});

// CC 126 and 127 end the notes of the channel
for (const system of ["gs", "xg"] as const)
    for (const polyMode of [true, false]) {
        test(`poly mode ${polyMode} in ${system.toUpperCase()} doesn't end a held note`, () => {
            const midi = newFile([], system);
            midi.noteOn(0, 1, 0, 60, 100);
            midi.noteOff(1920, 1, 0, 60);
            midi.flush();
            midi.modify([at(480, channel({ midiParams: { polyMode } }))]);
            const ending = midi.tracks[1].events.filter(
                (e) =>
                    isCC(e, MIDIControllers.monoModeOn) ||
                    isCC(e, MIDIControllers.polyModeOn)
            );
            const { midiParameters } = playTo(midi, 960).midiChannels[0];
            expect(ending).toHaveLength(0);
            expect(midiParameters.polyMode).toBe(polyMode);
        });
    }

describe("a locked pan turns off a random pan", () => {
    const pan = new Map([[MIDIControllers.pan, 20]]);
    const randomPanOff = channel({ midiParams: { randomPan: false } });
    const randomPansOf = (midi: BasicMIDI) =>
        [450, 900].map(
            (ticks) =>
                playTo(midi, ticks).midiChannels[0].midiParameters.randomPan
        );

    test("that was locked before", () => {
        const midi = heldFile(1920);
        midi.modify([
            at(
                0,
                channel({ controllers: pan, midiParams: { randomPan: true } })
            ),
            at(600, randomPanOff)
        ]);
        expect(randomPansOf(midi)).toEqual([true, false]);
    });

    test("that the file turned on", () => {
        const midi = heldFile(1920);
        midi.tracks[0].pushEvents(
            MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    part: 0,
                    parameter: "randomPan",
                    value: true
                },
                { ticks: 300, port: 0, preferredSystem: "gs" }
            )
        );
        midi.flush();
        midi.modify([
            at(0, channel({ controllers: pan })),
            at(480, randomPanOff)
        ]);
        expect(randomPansOf(midi)).toEqual([true, false]);
    });
});

describe("the changes before a part's first note leave it like one change with all of them", () => {
    const melodic = { ...drumPatch(5), isGMGSDrum: false };
    const pan = new Map([[MIDIControllers.pan, 20]]);

    /**
     * Plays a file with its first note at tick 960 and returns what the part has and plays there.
     * The first change is at the given tick, the other ones are at tick 240.
     */
    const playedWith = (changes: ChannelModification[], firstTick: number) => {
        const midi = newFile([960]);
        midi.flush();
        midi.modify(
            changes.map((c, i) => at(i === 0 ? firstTick : 240, channel(c)))
        );
        const { patch, midiParameters, midiControllers } = playTo(midi, 1000)
            .midiChannels[0];
        return {
            program: patch.program,
            drumMap: midiParameters.drumMap,
            randomPan: midiParameters.randomPan,
            pan: midiControllers[MIDIControllers.pan] >> 7,
            tuning: tuningAt(midi, 1000),
            keys: keysOf(midi)
        };
    };

    for (const [name, changes] of [
        [
            "a melodic patch after a drum map",
            [{ midiParams: { drumMap: 2 } }, { patch: melodic }]
        ],
        [
            "a drum patch after a drum map",
            [{ midiParams: { drumMap: 2 } }, { patch: drumPatch(16) }]
        ],
        [
            "a drum map after a melodic patch",
            [{ patch: melodic }, { midiParams: { drumMap: 2 } }]
        ],
        [
            "a pan after a random pan",
            [{ midiParams: { randomPan: true } }, { controllers: pan }]
        ],
        [
            "a random pan after a pan",
            [{ controllers: pan }, { midiParams: { randomPan: true } }]
        ],
        [
            "a fine tune after another one",
            [
                { midiParams: { fineTune: 80, keyShift: 2 } },
                { midiParams: { fineTune: 30 } }
            ]
        ]
    ] satisfies [string, ChannelModification[]][]) {
        test(name, () => {
            expect(playedWith(changes, 0)).toEqual(playedWith(changes, 240));
        });
    }
});

// An XG effect needs an XG reset, which goes at the start of a file without one
describe("a late XG effect", () => {
    const effect = {
        xgReverbParams: new SpessaSynthProcessor(44_100).getSnapshot()
            .xgReverbBlock
    } satisfies ModifyMIDIOptions;
    const warningsWith = (
        change: ModifyMIDIOptions,
        first: ModifyMIDIOptions = {},
        reset?: "gm"
    ) => {
        const midi = heldFile(1920);
        deleteReset(midi);
        if (reset) midi.tracks[0].pushEvents([MIDIUtils.reset(0, reset)]);
        midi.flush();
        return warningsOf(() => {
            midi.modify([at(0, first), at(480, change)]);
        });
    };

    for (const [name, reset] of [
        ["without a reset", undefined],
        ["with a GM reset", "gm"]
    ] as const) {
        test(`warns that the whole song plays in XG in a file ${name}`, () => {
            const warnings = warningsWith(effect, {}, reset);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("480");
            expect(warnings[0]).toContain("XG");
        });
    }

    for (const [name, change, first] of [
        ["the effect starts at tick 0", {}, effect],
        ["XG is the fallback reset", effect, { fallbackReset: "xg" }],
        ["XG is asked for", effect, { midiParams: { system: "xg" } }],
        ["it is a GS effect", { gsReverbParams: reverb }, {}]
    ] satisfies [string, ModifyMIDIOptions, ModifyMIDIOptions][]) {
        test(`there is no warning when ${name}`, () => {
            expect(warningsWith(change, first)).toHaveLength(0);
        });
    }
});

test("the global options of tick 0 still wait for the first meaningful reset", () => {
    const midi = newFile([0, 480, 960]);
    deleteReset(midi);
    midi.tracks[0].pushEvents([MIDIUtils.reset(960, "gs")]);
    midi.flush();
    midi.modify([at(0, masterVolume(0.5))]);
    const entries = setupWith(midi, "Global MIDI Param volume");
    expect(entries).toBe("960:Global MIDI Param volume:0.5");
});

describe("a change at the tick of a System Exclusive that ends the song", () => {
    const volumeAt700 = () =>
        MIDIUtils.fromAnalyzedMessage(
            { type: "Global MIDI Param", parameter: "volume", value: 1 },
            { ticks: 700, preferredSystem: "gs" }
        );

    test("replaces it", () => {
        const midi = newFile([0]);
        midi.tracks[0].pushEvents(volumeAt700());
        midi.flush();
        midi.modify([at(700, masterVolume(0.5))]);
        expect(setupWith(midi, "Global MIDI Param volume")).toBe(
            "700:Global MIDI Param volume:0.5"
        );
    });

    test("goes after the reset of a setup file", () => {
        const midi = new MIDIBuilder({ name: "setup", format: 1 });
        midi.tracks[0].pushEvents([MIDIUtils.reset(480, "gs")]);
        midi.flush();
        midi.modify([at(480, masterVolume(0.5))]);
        expect(setupWith(midi, "Global MIDI Param")).toBe(
            "480:Global MIDI Param system:gs,480:Global MIDI Param volume:0.5"
        );
    });

    // Files from the disk end with one
    test("goes before the End of Track", () => {
        const file = newFile([0]);
        file.tracks[0].pushEvents(volumeAt700());
        file.flush();
        const midi = BasicMIDI.fromArrayBuffer(file.writeMIDI());
        const warnings = warningsOf(() => {
            midi.modify([at(700, masterVolume(0.5))]);
        });
        expect(setupWith(midi, "Global MIDI Param volume")).toBe(
            "700:Global MIDI Param volume:0.5"
        );
        expect(warnings).toHaveLength(0);
    });
});

test("a global change before the first note goes in at its tick, and again after a reset between the notes", () => {
    const midi = newFile([480, 1200]);
    deleteReset(midi);
    midi.tracks[0].pushEvents([MIDIUtils.reset(960, "gs")]);
    midi.flush();
    midi.modify([at(240, masterVolume(0.5))]);
    const entries = setupWith(midi, "Global MIDI Param volume");
    expect(entries).toBe(
        "240:Global MIDI Param volume:0.5,960:Global MIDI Param volume:0.5"
    );
});

test("turning random pan off for a part without it keeps the file's pan", () => {
    const midi = newFile([0, 960]);
    midi.controllerChange(0, 1, 0, MIDIControllers.pan, 30);
    midi.flush();
    midi.modify([at(600, channel({ midiParams: { randomPan: false } }))]);
    const pan =
        playTo(midi, 1000).midiChannels[0].midiControllers[
            MIDIControllers.pan
        ] >> 7;
    expect(pan).toBe(30);
});

// The SC-88Pro puts the part back to the first drum kit at every drum map message, also at one with the same map.
// So none may come after the patch (verified on 88emu)
describe("a locked drum kit stays with its drum map", () => {
    const map = (value: number): ChannelModification => ({
        midiParams: { drumMap: value }
    });

    for (const [name, changes, wanted] of [
        [
            "locked together",
            [{ patch: drumPatch(8), ...map(2) }],
            ["0:map 2", "0:program 8"]
        ],
        [
            "locked together, the first map",
            [{ patch: drumPatch(8), ...map(1) }],
            ["0:map 1", "0:program 8"]
        ],
        [
            "the map later",
            [{ patch: drumPatch(8) }, map(2)],
            ["0:map 1", "0:program 8", "480:map 2", "480:program 8"]
        ],
        [
            "the patch later",
            [map(2), { patch: drumPatch(16) }],
            ["0:map 2", "480:program 16"]
        ]
    ] satisfies [string, ChannelModification[], string[]][]) {
        test(name, () => {
            const midi = newFile([0, 960]);
            midi.flush();
            midi.modify(changes.map((c, i) => at(i * 480, channel(c))));
            const written = new Array<string>();
            midi.iterate((e) => {
                if (isProgramChange(e))
                    written.push(`${e.ticks}:program ${e.data[0]}`);
                if (e.statusByte !== MIDIMessageTypes.systemExclusive) return;
                for (const s of MIDIUtils.analyzeSysEx(e.data))
                    if (
                        s.type === "Channel MIDI Param" &&
                        s.parameter === "drumMap"
                    )
                        written.push(`${e.ticks}:map ${s.value}`);
            });
            expect(written).toEqual(wanted);
        });
    }

    // The patch resets the drum parameters
    test("a new drum map writes the drum locks again after the patch", () => {
        const midi = newFile([0, 960]);
        midi.flush();
        midi.modify([
            at(
                0,
                channel({
                    patch: drumPatch(8),
                    drumParams: new Map([[38, { level: 20 }]])
                })
            ),
            at(480, channel(map(2)))
        ]);
        const order = midi.tracks[1].events
            .filter(
                (e) =>
                    e.ticks > 0 &&
                    (isProgramChange(e) ||
                        isCC(e, MIDIControllers.dataEntryMSB))
            )
            .map((e) => e.data.at(-1));
        expect(order).toEqual([8, 20]);
    });
});

// A part's change after the last voice message is not heard, and it would make the song longer
describe("a change after the last note is not written", () => {
    const lengthOf = (midi: BasicMIDI) => ({
        lastVoiceEventTick: midi.lastVoiceEventTick,
        loopEnd: midi.loop.end,
        duration: midi.duration
    });

    for (const [name, events] of [
        [
            "before an End of Track",
            [
                new MIDIMessage(
                    9600,
                    MIDIMessageTypes.endOfTrack,
                    new IndexedByteArray(0)
                )
            ]
        ],
        [
            "before a System Exclusive",
            MIDIUtils.fromAnalyzedMessage(
                { type: "Global MIDI Param", parameter: "volume", value: 1 },
                { ticks: 9600, preferredSystem: "gs" }
            )
        ]
    ] as const) {
        test(name, () => {
            const midi = newFile([0, 960]);
            midi.tracks[1].pushEvents(events);
            midi.flush();
            const before = lengthOf(midi);
            midi.modify([at(0, volume(50)), at(4800, volume(20))]);
            expect(lengthOf(midi)).toEqual(before);
            expect(valuesOf(midi)).toBe("0:50");
        });
    }
});

// Like a wrong lock of a channel
describe("a wrong value throws before the file is changed", () => {
    for (const [name, error, ticks, change] of [
        [
            "a key shift",
            "Can not encode Global MIDI Param (keyShift)",
            480,
            { midiParams: { keyShift: 100 } }
        ],
        [
            "a fine tune",
            "can't change by whole semitones after tick 0",
            480,
            channel({ midiParams: { fineTune: 200 } })
        ],
        [
            "a User Drum Set level",
            "Can not encode User Drum Setup (level)",
            480,
            {
                userDrumParams: new Map([[0, new Map([[38, { level: 300 }]])]])
            }
        ],
        [
            "an effect value",
            "Can not encode GS Reverb Param (time)",
            480,
            { gsReverbParams: { ...reverb, time: 300 } }
        ],
        [
            "a key shift after the last event",
            "Can not encode Global MIDI Param (keyShift)",
            99_999,
            { midiParams: { keyShift: 100 } }
        ]
    ] satisfies [string, string, number, ModifyMIDIOptions][]) {
        test(name, () => {
            const midi = newFile([0, 960]);
            midi.flush();
            const before = midi.writeMIDI();
            expect(() => {
                midi.modify([
                    at(0, channel({ keyShift: 2 })),
                    at(ticks, change)
                ]);
            }).toThrow(error);
            expect(midi.writeMIDI()).toEqual(before);
        });
    }
});

// The file's fine tune of exactly -100 cents, while a lock waits for a place on a shared channel.
// XG has no part message for a fine tune
test("a fine tune that waits for a place doesn't move the notes", () => {
    const midi = newFile([], "xg");
    midi.tracks[0].pushEvents([partOneOn(0, 0, "xg")]);
    midi.registeredParameter(0, 1, 0, 1, 0);
    for (const ticks of [100, 960]) {
        midi.noteOn(ticks, 1, 0, 60, 100);
        midi.noteOff(ticks + 60, 1, 0, 60);
    }
    midi.flush();
    midi.modify([at(480, channel({ midiParams: { fineTune: 50 } }))]);
    expect(keysOf(midi)).toBe("100:60,960:60/160:60,1020:60");
    expect(tuningAt(midi, 1000)).toBe("-100/0");
});

/**
 * A parameter message of one part.
 */
const partParam = (
    ticks: number,
    part: number,
    parameter: "drumMap" | "fineTune" | "keyShift" | "rxChannel" | "toneMap0",
    value: number,
    system: "gs" | "xg" = "gs"
) =>
    MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            part,
            parameter,
            value,
            ...(parameter === "rxChannel" && { relative: system === "gs" })
        } as AnalyzedMessage.ChannelMIDIParam,
        { ticks, port: 0, preferredSystem: system }
    );
/**
 * Adds short notes to the file.
 */
const addNotes = (midi: MIDIBuilder, midiChannel: number, ticks: number[]) => {
    for (const t of ticks) {
        midi.noteOn(t, 1, midiChannel, 38, 100);
        midi.noteOff(t + 60, 1, midiChannel, 38);
    }
    midi.flush();
};
/**
 * The program changes on the second track.
 */
const programsOf = (midi: BasicMIDI) =>
    midi.tracks[1].events.filter((e) => isProgramChange(e));
/**
 * The bank selects on the second track.
 */
const bankSelectsOf = (midi: BasicMIDI) =>
    midi.tracks[1].events.filter(
        (e) =>
            isCC(e, MIDIControllers.bankSelect) ||
            isCC(e, MIDIControllers.bankSelectLSB)
    );

// A GS drum map puts the part back to the first drum kit, so the kit it plays goes in again after it
describe("a drum map without a locked patch keeps the drum kit", () => {
    const map = (value: number) =>
        channel({ midiParams: { drumMap: value } }, 9);
    for (const [name, modifications, wanted] of [
        ["from the start", [at(0, map(2))], ["0:8", "0:map", "0:8"]],
        ["in the middle", [at(480, map(2))], ["0:8", "480:map", "480:8"]],
        ["the map it has already", [at(480, map(1))], ["0:8"]],
        [
            "with a drum level",
            [
                at(
                    0,
                    channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9)
                ),
                at(480, map(2))
            ],
            ["0:8", "0:level 20", "480:map", "480:8", "480:level 20"]
        ]
    ] satisfies [string, ReturnType<typeof at>[], string[]][]) {
        test(name, () => {
            const midi = newFile([]);
            midi.programChange(0, 1, 9, 8);
            addNotes(midi, 9, [0, 960]);
            midi.modify(modifications);
            const written = midi.tracks[1].events.flatMap((e) => {
                if (isProgramChange(e)) return `${e.ticks}:${e.data[0]}`;
                if (e.statusByte === MIDIMessageTypes.systemExclusive)
                    return `${e.ticks}:map`;
                return isCC(e, MIDIControllers.dataEntryMSB)
                    ? `${e.ticks}:level ${e.data[1]}`
                    : [];
            });
            expect(written).toEqual(wanted);
        });
    }
});

describe("part 1 of a file that turns it into a drum part on map 2 with kit 8", () => {
    const played = (ticks: number, change: ChannelModification) => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(partParam(0, 0, "drumMap", 2));
        midi.programChange(0, 1, 0, 8);
        addNotes(midi, 0, [10, 960]);
        midi.modify([at(ticks, channel(change))]);
        const { midiParameters, patch } = playTo(midi, 1000).midiChannels[0];
        return { drumMap: midiParameters.drumMap, kit: patch.program };
    };

    test("stays on its drum map with a drum patch in the middle of the song", () => {
        expect(played(480, { patch: drumPatch(16) })).toEqual({
            drumMap: 2,
            kit: 16
        });
    });

    for (const ticks of [0, 480]) {
        test(`keeps its kit with a drum map at tick ${ticks}`, () => {
            expect(played(ticks, { midiParams: { drumMap: 1 } })).toEqual({
                drumMap: 1,
                kit: 8
            });
        });
    }
});

// No program change has used the file's bank select at 500 yet when the drum map comes
test("a drum map writes the kit again with the bank it plays, not with a later bank select", () => {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 16);
    midi.controllerChange(500, 1, 9, MIDIControllers.bankSelectLSB, 3);
    midi.programChange(700, 1, 9, 24);
    addNotes(midi, 9, [0, 960]);
    midi.modify([at(600, channel({ midiParams: { drumMap: 2 } }, 9))]);
    let bankLSB = 0;
    const kits = new Array<string>();
    const { events } = midi.tracks[1];
    for (const e of events) {
        // The drum map puts the bank back too
        if (e.statusByte === MIDIMessageTypes.systemExclusive) bankLSB = 0;
        if (isCC(e, MIDIControllers.bankSelectLSB)) bankLSB = e.data[1];
        if (isProgramChange(e)) kits.push(`${e.ticks}:${bankLSB}:${e.data[0]}`);
    }
    expect(kits).toEqual(["0:0:16", "600:0:16", "700:3:24"]);
});

// The synthesizer reads a User Drum Set at a program change, and a locked patch leaves none in the file
describe("a User Drum Set change with a locked patch", () => {
    // The first User Drum Set is program 64. Bank LSB 1 is the SC-55 map, which has none
    for (const [name, program, bankLSB, wanted] of [
        ["to the changed set", 64, 0, ["set", "program 64", "level 30"]],
        ["to the other set", 65, 0, ["set"]],
        ["to the SC-55 map", 64, 1, ["set"]]
    ] as const) {
        test(name, () => {
            const midi = newFile([0, 960]);
            midi.flush();
            midi.modify([
                at(
                    0,
                    channel({
                        patch: { ...drumPatch(program), bankLSB },
                        drumParams: new Map([[40, { level: 30 }]])
                    })
                ),
                at(480, {
                    userDrumParams: new Map([
                        [0, new Map([[38, { level: 20 }]])]
                    ])
                })
            ]);
            const order = new Array<string>();
            midi.iterate((e) => {
                if (e.ticks !== 480) return;
                if (e.statusByte === MIDIMessageTypes.systemExclusive)
                    for (const { type } of MIDIUtils.analyzeSysEx(e.data))
                        order.push(type === "User Drum Setup" ? "set" : "map");
                if (isProgramChange(e)) order.push(`program ${e.data[0]}`);
                if (isCC(e, MIDIControllers.dataEntryMSB))
                    order.push(`level ${e.data[1]}`);
            });
            expect(order).toEqual(wanted);
        });
    }

    // A change that no message carries, and XG, which has no User Drum Sets
    for (const [name, system, value] of [
        ["a fine pitch", "gs", { pitchFine: 4 }],
        ["a level in XG", "xg", { level: 20 }]
    ] as const) {
        test(`${name} isn't heard, so the patch is not written again`, () => {
            const midi = newFile([0, 960], system);
            midi.modify([
                at(0, channel({ patch: drumPatch(64) }, 0)),
                at(480, {
                    userDrumParams: new Map([[0, new Map([[38, value]])]])
                })
            ]);
            expect(programsOf(midi)).toHaveLength(1);
        });
    }
});

describe("a drum pitch of 4 is 4 steps", () => {
    for (const [name, system, bankLSB] of [
        ["on GS", "gs", 0],
        ["on the SC-55 map of the file", "gs", 1],
        ["on XG", "xg", 0]
    ] as const)
        for (const [ticks, written] of [
            [0, "10:68"],
            [480, "480:68"]
        ] as const) {
            test(`${name}, from tick ${ticks}`, () => {
                const midi = newFile([], system);
                midi.controllerChange(
                    0,
                    1,
                    9,
                    MIDIControllers.bankSelectLSB,
                    bankLSB
                );
                midi.programChange(0, 1, 9, 8);
                addNotes(midi, 9, [10, 960]);
                midi.modify([
                    at(
                        ticks,
                        channel(
                            { drumParams: new Map([[38, { pitchCoarse: 4 }]]) },
                            9
                        )
                    )
                ]);
                expect(valuesOf(midi, MIDIControllers.dataEntryMSB)).toBe(
                    written
                );
            });
        }
});

/**
 * A state tracker walked over a file up to a tick.
 */
const trackerAt = (midi: BasicMIDI, ticks = Infinity) => {
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        if (e.ticks <= ticks) tracker.process(e, trackNum);
    });
    return tracker;
};
/**
 * The kit or program of a part at a tick.
 */
const kitAt = (midi: BasicMIDI, part: number, ticks: number) => {
    const { drumMap, patch, programBankLSB } = trackerAt(midi, ticks).parts[
        part
    ];
    return `map ${drumMap}, program ${patch.program}, LSB ${programBankLSB}`;
};

// A locked drum map of a part that shares its channel, with a kit of another bank LSB
for (const ticks of [0, 480]) {
    test(`a drum map at tick ${ticks} keeps the part's kit and leaves the other part alone`, () => {
        const midi = newFile([]);
        midi.programChange(0, 1, 9, 8);
        midi.tracks[1].pushEvents(partParam(0, 10, "drumMap", 2));
        midi.controllerChange(0, 1, 10, MIDIControllers.bankSelectLSB, 3);
        midi.programChange(0, 1, 10, 24);
        midi.tracks[1].pushEvents(partParam(2, 10, "rxChannel", 9));
        addNotes(midi, 9, [10, 960]);
        const warnings = warningsOf(() => {
            midi.modify([
                at(ticks, channel({ midiParams: { drumMap: 1 } }, 10))
            ]);
        });
        const [first, second] = [9, 10].map((part) => kitAt(midi, part, 1000));
        expect(first).toBe("map 1, program 8, LSB 0");
        expect(second).toBe("map 1, program 24, LSB 3");
        expect(warnings).toHaveLength(0);
    });
}

// A cleared patch next to a locked drum map
for (const ticks of [0, 480]) {
    test(`a drum map at tick ${ticks} doesn't bring back a cleared kit`, () => {
        const midi = newFile([]);
        midi.programChange(0, 1, 9, 24);
        addNotes(midi, 9, [10, 960]);
        midi.modify([
            at(0, channel({ patch: "clear" }, 9)),
            at(ticks, channel({ midiParams: { drumMap: 2 } }, 9))
        ]);
        expect(programsOf(midi)).toHaveLength(0);
    });
}

// The file's TONE MAP-0 NUMBER picks the map of bank LSB 0, a locked patch has its own bank
for (const ticks of [0, 480]) {
    test(`a melodic patch at tick ${ticks} plays from its own map`, () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(partParam(0, 0, "toneMap0", 1));
        midi.programChange(0, 1, 0, 5);
        addNotes(midi, 0, [10, 960]);
        midi.modify([
            at(
                ticks,
                channel({ patch: { ...drumPatch(48), isGMGSDrum: false } })
            )
        ]);
        const { patch, activeToneMap } = trackerAt(midi).parts[0];
        expect(patch.program).toBe(48);
        expect(activeToneMap).toBe(0);
    });
}

describe("a locked kit stays on the drum map that the file gives the part, also after a reset", () => {
    for (const system of ["gs", "xg"] as const)
        for (const ticks of [0, 480]) {
            test(`from tick ${ticks} in ${system.toUpperCase()}`, () => {
                const midi = newFile([], system);
                for (const start of [0, 900]) {
                    if (start > 0)
                        midi.tracks[1].pushEvents([
                            MIDIUtils.reset(start, system)
                        ]);
                    midi.tracks[1].pushEvents(
                        partParam(start, 10, "drumMap", 2, system)
                    );
                    midi.programChange(start, 1, 10, 8);
                    addNotes(midi, 10, [start + 10, start + 600]);
                }
                midi.modify([at(ticks, channel({ patch: drumPatch(16) }, 10))]);
                const locked = "map 2, program 16, LSB 0";
                expect([610, 910, 1500].map((t) => kitAt(midi, 10, t))).toEqual(
                    [locked, locked, locked]
                );
            });
        }
});

// A locked patch decides if the part plays drums, a locked drum map only picks which map
for (const system of ["gs", "xg"] as const) {
    test(`strings win over a locked drum map in ${system.toUpperCase()}`, () => {
        const kitPlay =
            system === "gs" ? "map 2, program 8" : "map 4, program 8";
        const drumMap = system === "gs" ? 2 : 4;
        const strings = { ...drumPatch(48), isGMGSDrum: false };
        const later = newFile([], system);
        addNotes(later, 10, [10, 960]);
        later.modify([
            at(
                0,
                channel({ patch: drumPatch(8), midiParams: { drumMap } }, 10)
            ),
            at(480, channel({ patch: strings }, 10))
        ]);
        const atOnce = newFile([], system);
        addNotes(atOnce, 10, [10, 960]);
        atOnce.modify([
            at(0, channel({ patch: strings, midiParams: { drumMap } }, 10))
        ]);
        expect(kitAt(later, 10, 20)).toBe(`${kitPlay}, LSB 0`);
        expect(kitAt(later, 10, 1000)).toBe("map 0, program 48, LSB 0");
        expect(kitAt(atOnce, 10, 1000)).toBe("map 0, program 48, LSB 0");
    });
}

// A patch of the SC-55 map (bank LSB 1) for a part that shares its channel
for (const ticks of [0, 480]) {
    test(`a patch with bank LSB 1 at tick ${ticks} reaches only its part`, () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(partParam(0, 1, "rxChannel", 0));
        midi.programChange(2, 1, 0, 5);
        addNotes(midi, 0, [10, 960]);
        const warnings = warningsOf(() => {
            midi.modify([
                at(
                    ticks,
                    channel(
                        {
                            patch: {
                                ...drumPatch(48),
                                bankLSB: 1,
                                isGMGSDrum: false
                            }
                        },
                        1
                    )
                )
            ]);
        });
        const [first, second] = [0, 1].map((part) => kitAt(midi, part, 1000));
        expect(first).toBe("map 0, program 5, LSB 0");
        expect(second).toBe("map 0, program 48, LSB 1");
        expect(warnings).toHaveLength(0);
    });
}

test("a locked bank select stays when a drum map puts the bank back to 0", () => {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 8);
    midi.programChange(900, 1, 9, 16);
    addNotes(midi, 9, [10, 700, 960]);
    midi.modify([
        at(
            0,
            channel(
                { controllers: new Map([[MIDIControllers.bankSelectLSB, 2]]) },
                9
            )
        ),
        at(480, channel({ midiParams: { drumMap: 2 } }, 9))
    ]);
    expect(kitAt(midi, 9, 710)).toBe("map 2, program 8, LSB 2");
    expect(kitAt(midi, 9, 1000)).toBe("map 2, program 16, LSB 2");
});

test("a drum map message of the file puts the part back to the first kit, also when a locked map removes it", () => {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 8);
    midi.tracks[1].pushEvents(partParam(500, 9, "drumMap", 2));
    addNotes(midi, 9, [10, 960]);
    midi.modify([at(0, channel({ midiParams: { drumMap: 1 } }, 9))]);
    expect(kitAt(midi, 9, 20)).toBe("map 1, program 8, LSB 0");
    expect(kitAt(midi, 9, 1000)).toBe("map 1, program 0, LSB 0");
});

describe("a value above 127 in a damaged file doesn't stop the edit", () => {
    for (const [name, isDamaged] of [
        [
            "every controller",
            (e: MIDIMessage) =>
                (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
        ],
        ["a program change", isProgramChange],
        ["a pan", (e: MIDIMessage) => isCC(e, MIDIControllers.pan)]
    ] as const) {
        test(name, () => {
            const midi = newFile([]);
            midi.controllerChange(0, 1, 9, MIDIControllers.bankSelect, 1);
            midi.controllerChange(0, 1, 9, MIDIControllers.pan, 1);
            midi.programChange(0, 1, 9, 8);
            addNotes(midi, 9, [10, 960]);
            const { events } = midi.tracks[1];
            for (const e of events)
                if (isDamaged(e)) e.data[e.data.length - 1] = 0xff;
            expect(() => {
                midi.modify([
                    at(
                        480,
                        channel(
                            { midiParams: { drumMap: 2, randomPan: false } },
                            9
                        )
                    )
                ]);
            }).not.toThrow();
        });
    }
});

test("a lock that still waits for a place when a reset comes is reported", () => {
    const midi = newFile([]);
    midi.tracks[1].pushEvents(partParam(0, 10, "rxChannel", 9));
    addNotes(midi, 9, [10, 700]);
    midi.tracks[1].pushEvents([MIDIUtils.reset(900, "gs")]);
    midi.flush();
    const warnings = warningsOf(() => {
        midi.modify([
            at(480, channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9))
        ]);
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("reset at tick 900");
});

test("the first kit needs no program change after a drum map", () => {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 0);
    addNotes(midi, 9, [10, 960]);
    midi.modify([at(0, channel({ midiParams: { drumMap: 2 } }, 9))]);
    const written = midi.tracks[1].events.filter(
        (e) =>
            isProgramChange(e) ||
            (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
    );
    // The file's own one
    expect(written).toHaveLength(1);
    expect(kitAt(midi, 9, 1000)).toBe("map 2, program 0, LSB 0");
});

// XG: the file's part mode turned the part into a drum part, the locked map removes that message
for (const ticks of [0, 480]) {
    test(`an XG drum map at tick ${ticks} keeps the kit`, () => {
        const midi = newFile([], "xg");
        midi.tracks[1].pushEvents(partParam(0, 10, "drumMap", 3, "xg"));
        midi.programChange(1, 1, 10, 8);
        addNotes(midi, 10, [10, 960]);
        midi.modify([at(ticks, channel({ midiParams: { drumMap: 2 } }, 10))]);
        expect(kitAt(midi, 10, 1000)).toBe("map 2, program 8, LSB 0");
    });
}

test("a program change before the first note doesn't bring a locked drum map forward, all locks go in at that note", () => {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 8);
    addNotes(midi, 9, [480, 960]);
    midi.modify([at(0, channel({ midiParams: { drumMap: 2 } }, 9))]);
    const maps = new Array<number>();
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        const old = tracker.parts[9].drumMap;
        tracker.process(e, trackNum);
        if (tracker.parts[9].drumMap !== old && e.ticks > 0) maps.push(e.ticks);
    });
    expect(maps).toEqual([480]);
    expect(kitAt(midi, 9, 1000)).toBe("map 2, program 8, LSB 0");
});

// A bank select lock in the middle of the song waits for the part's next program change, also with a locked drum map.
// The program change of another channel doesn't change the kit
test("a later bank select lock doesn't change the kit before the next program change", () => {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 8);
    midi.programChange(600, 1, 3, 20);
    midi.programChange(1200, 1, 9, 16);
    addNotes(midi, 9, [10, 960, 1440]);
    midi.modify([
        at(0, channel({ midiParams: { drumMap: 2 } }, 9)),
        at(
            480,
            channel(
                {
                    controllers: new Map([[MIDIControllers.bankSelectLSB, 3]])
                },
                9
            )
        )
    ]);
    expect(kitAt(midi, 9, 1000)).toBe("map 2, program 8, LSB 0");
    expect(kitAt(midi, 9, 1500)).toBe("map 2, program 16, LSB 3");
});

// A part that receives another part's channel has its own key shift in the file, but nothing plays before the reset.
// The key shift waits for a note, that is nothing to warn about
test("no warning for a part that played nothing before a reset", () => {
    const midi = newFile([]);
    midi.tracks[1].pushEvents(partParam(0, 1, "rxChannel", 0));
    midi.tracks[1].pushEvents(partParam(10, 1, "keyShift", 2));
    midi.tracks[1].pushEvents([MIDIUtils.reset(480, "gs")]);
    addNotes(midi, 0, [960]);
    const warnings = warningsOf(() =>
        midi.modify([at(0, channel({ keyShift: 3 }))])
    );
    expect(warnings).toHaveLength(0);
});

// XG: a locked drum map on a melodic part.
// The file's melodic bank doesn't come back, its next program change would play a melodic voice with it
test("XG: a melodic part with a locked drum map keeps playing drums", () => {
    const midi = newFile([], "xg");
    midi.programChange(0, 1, 3, 5);
    midi.programChange(480, 1, 3, 10);
    addNotes(midi, 3, [10, 960]);
    midi.modify([at(0, channel({ midiParams: { drumMap: 2 } }, 3))]);
    const tracker = new MIDIStateTracker(midi);
    const banks = new Array<number>();
    midi.iterate((e, trackNum) => {
        tracker.process(e, trackNum);
        if ((e.statusByte & 0xf0) === MIDIMessageTypes.noteOn)
            banks.push(tracker.parts[3].programBankMSB);
    });
    expect(banks).toEqual([127, 127]);
});

test("a cleared patch deletes the file's bank selects, a locked drum map doesn't bring them back", () => {
    const midi = newFile([]);
    midi.controllerChange(0, 1, 9, MIDIControllers.bankSelectLSB, 3);
    midi.programChange(0, 1, 9, 8);
    addNotes(midi, 9, [10, 960]);
    midi.modify([
        at(0, channel({ patch: "clear", midiParams: { drumMap: 2 } }, 9))
    ]);
    expect(bankSelectsOf(midi)).toHaveLength(0);
    expect(kitAt(midi, 9, 1000)).toBe("map 2, program 0, LSB 0");
});

// Random pan off after a locked random pan.
// The edit deleted the file's pans in between, so the part gets the one the file has by then.
// With a cleared pan it has none
for (const [name, clear, wanted] of [
    ["", false, 100],
    [" with a cleared pan", true, 64]
] as const) {
    test(`random pan off brings back the file's pan${name}`, () => {
        const midi = newFile([0, 480]);
        midi.controllerChange(0, 1, 0, MIDIControllers.pan, 20);
        midi.controllerChange(300, 1, 0, MIDIControllers.pan, 100);
        midi.flush();
        midi.modify([
            at(
                0,
                channel({
                    midiParams: { randomPan: true },
                    ...(clear && {
                        controllers: new Map([[MIDIControllers.pan, "clear"]])
                    })
                })
            ),
            at(480, channel({ midiParams: { randomPan: false } }))
        ]);
        const { controllers } = trackerAt(midi).parts[0];
        expect(controllers[MIDIControllers.pan] >> 7).toBe(wanted);
        expect(playTo(midi, 600).midiChannels[0].midiParameters.randomPan).toBe(
            false
        );
    });
}

// System Exclusives after the last note, where the last voice message ends the song.
// So no lock goes in again after them, and a changed one doesn't become a channel message
const drumLevel = channel({ drumParams: new Map([[38, { level: 50 }]]) }, 9);
for (const [name, early, late, change] of [
    [
        "tone number",
        [],
        [MIDIMessage.systemExclusive(9600, gsToneNumber(9, 0, 0, 8))],
        drumLevel
    ],
    ["drum map", [], partParam(9600, 9, "drumMap", 2), drumLevel],
    [
        "drum setup for the map of two parts",
        partParam(0, 10, "drumMap", 1),
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: 1,
                key: 38,
                parameter: "level",
                value: 30
            },
            { ticks: 9600 }
        ),
        drumLevel
    ],
    [
        "fine tune",
        [],
        partParam(9600, 0, "fineTune", 20),
        channel({ fineTune: 30 })
    ],
    [
        "receive channel that ends a shared channel",
        [partOneOnChannelZero()],
        [partOneOn(1, 9600)],
        channel({ fineTune: 130, keyShift: 1 })
    ]
] as const) {
    test(`a ${name} after the last note doesn't make the song longer`, () => {
        const midi = newFile([]);
        midi.tracks[0].pushEvents(early);
        for (const part of [0, 9, 10]) addNotes(midi, part, [10, 480]);
        midi.tracks[1].pushEvents(late);
        midi.flush();
        const length = midi.lastVoiceEventTick;
        midi.modify([at(0, change)]);
        expect(midi.lastVoiceEventTick).toBe(length);
    });
}

// A note off or a poly pressure for a key that didn't play yet moves with the notes.
// Otherwise the note off would end another note that moved onto its pitch
test("a note off for a key that never played moves with the notes", () => {
    const midi = newFile([]);
    midi.noteOn(100, 1, 0, 62, 100);
    midi.noteOff(200, 1, 0, 60);
    midi.polyPressure(250, 1, 0, 64, 90);
    midi.noteOff(300, 1, 0, 62);
    midi.flush();
    midi.modify([at(0, channel({ keyShift: -2 }))]);
    const pressure = midi.tracks[1].events.find(
        (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.polyPressure
    );
    expect(keysOf(midi)).toBe("100:60/200:58,300:60");
    expect(pressure?.data[0]).toBe(62);
});

// A drum part ignores its fine tune, so the whole semitones don't move its notes to other drums
describe("a fine tune doesn't move the notes of a drum part", () => {
    for (const [name, change, wanted] of [
        ["locked", { midiParams: { fineTune: 250 } }, "0:38,960:38"],
        ["relative", { fineTune: 250 }, "0:38,960:38"],
        [
            "relative, with a relative key shift",
            { fineTune: 250, keyShift: 1 },
            "0:39,960:39"
        ]
    ] satisfies [string, ChannelModification, string][]) {
        test(name, () => {
            const midi = newFile([]);
            addNotes(midi, 9, [0, 960]);
            midi.modify([at(0, channel(change, 9))]);
            expect(keysOf(midi).split("/", 1)).toEqual([wanted]);
        });
    }

    test("until the file turns it into a melodic part", () => {
        const midi = newFile([]);
        addNotes(midi, 9, [0, 960]);
        midi.tracks[1].pushEvents(partParam(480, 9, "drumMap", 0));
        midi.flush();
        midi.modify([at(0, channel({ midiParams: { fineTune: 250 } }, 9))]);
        expect(keysOf(midi).split("/", 1)).toEqual(["0:38,960:40"]);
        expect(tuningAt(midi, 1000, 9)).toBe("50/0");
    });
});

// A melodic part and a drum part on one channel, the drum part leads.
// The notes stay and the melodic part gets its semitones as a key shift
test("a melodic part on a drum part's channel gets the semitones as its key shift", () => {
    const midi = newFile([]);
    midi.tracks[0].pushEvents([partOneOn(9, 0, "gs")]);
    addNotes(midi, 9, [10, 960]);
    midi.flush();
    midi.modify([
        at(0, {
            channels: new Map([
                [1, { midiParams: { fineTune: 200 } }],
                [9, { midiParams: { fineTune: 200 } }]
            ])
        })
    ]);
    expect(keysOf(midi).split("/", 1)).toEqual(["10:38,960:38"]);
    expect(tuningAt(midi, 1000, 1)).toBe("0/2");
});

// XG selects a drum kit with the bank, so a drum patch works the same with bank 127 as with the GS drum flag
for (const part of [3, 9]) {
    test(`XG part ${part}: a drum patch with bank 127 keeps the locked drum map and the drum locks`, () => {
        const [flag, bank] = [true, false].map((isGMGSDrum) => {
            const midi = newFile([], "xg");
            addNotes(midi, part, [10, 960]);
            // A drum level and a program change of the file, which the lock removes
            midi.nonRegisteredParameter(100, 1, part, (26 << 7) | 38, 50 << 7);
            midi.programChange(300, 1, part, 8);
            midi.flush();
            const patch = {
                bankMSB: isGMGSDrum ? 0 : 127,
                bankLSB: 0,
                program: 0,
                isGMGSDrum
            };
            midi.modify([
                at(
                    0,
                    channel(
                        {
                            patch,
                            midiParams: { drumMap: 3 },
                            drumParams: new Map([[40, { level: 20 }]])
                        },
                        part
                    )
                ),
                at(600, channel({ midiParams: { drumMap: 2 } }, part))
            ]);
            const played = [400, 1000].map(
                (ticks) => playTo(midi, ticks).midiChannels[part]
            );
            return {
                bytes: midi.writeMIDI(),
                maps: played.map((p) => p.midiParameters.drumMap),
                levels: played.map((p) => p.drumParams[40].level)
            };
        });
        expect(bank).toEqual(flag);
        expect(bank.maps).toEqual([3, 2]);
    });
}

// XG: a part with a drum map that plays a melodic bank is a melodic part, its fine tune moves the notes
for (const [bank, fineTune, wanted] of [
    [0, 100, 39],
    [0, -250, 36],
    [126, 100, 38],
    [127, 100, 38]
]) {
    test(`XG part on drum map 2 with bank ${bank} and a fine tune of ${fineTune} plays key ${wanted}`, () => {
        const midi = newFile([], "xg");
        midi.tracks[1].pushEvents(partParam(1, 1, "drumMap", 2, "xg"));
        midi.controllerChange(5, 1, 1, MIDIControllers.bankSelect, bank);
        midi.programChange(5, 1, 1, 0);
        addNotes(midi, 1, [10, 960]);
        midi.modify([at(0, channel({ fineTune }, 1))]);
        expect(keysOf(midi).split("/", 1)).toEqual([
            `10:${wanted},960:${wanted}`
        ]);
    });
}

/**
 * The bank LSB and the tone map part 0 looks its preset up with at a tick.
 */
const toneMapAt = (midi: BasicMIDI, ticks: number) => {
    const { programBankLSB, activeToneMap, toneMap0 } = trackerAt(midi, ticks)
        .parts[0];
    return `LSB ${programBankLSB}, map ${activeToneMap}, next ${toneMap0}`;
};

// A locked bank LSB of 0 plays bank LSB 0 and not the file's TONE MAP-0 NUMBER, like in the synthesizer
for (const ticks of [0, 480]) {
    test(`bank LSB 0 locked from tick ${ticks} wins over the file's tone map`, () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(partParam(1, 0, "toneMap0", 1));
        midi.programChange(5, 1, 0, 16);
        midi.programChange(600, 1, 0, 17);
        midi.tracks[1].pushEvents(partParam(700, 0, "toneMap0", 2));
        midi.programChange(800, 1, 0, 18);
        addNotes(midi, 0, [10, 650, 960]);
        midi.modify([
            at(
                ticks,
                channel({
                    controllers: new Map([[MIDIControllers.bankSelectLSB, 0]])
                })
            )
        ]);
        const locked = "LSB 0, map 0, next 0";
        expect(toneMapAt(midi, 10)).toBe(
            ticks === 0 ? locked : "LSB 0, map 1, next 1"
        );
        expect(toneMapAt(midi, 650)).toBe(locked);
        expect(toneMapAt(midi, 960)).toBe(locked);
    });
}

// A locked drum map alone: the part gets the tone map that the file has in effect.
// The received one that waits for the next program change stays
test("a part that is melodic again plays the tone map its program change had", () => {
    const midi = newFile([]);
    midi.programChange(5, 1, 0, 5);
    midi.tracks[1].pushEvents(partParam(300, 0, "toneMap0", 3));
    addNotes(midi, 0, [10, 960]);
    midi.modify([
        at(0, channel({ midiParams: { drumMap: 1 } })),
        at(450, channel({ midiParams: { drumMap: 0 } }))
    ]);
    expect(toneMapAt(midi, 960)).toBe("LSB 0, map 0, next 3");
    expect(kitAt(midi, 0, 960)).toBe("map 0, program 5, LSB 0");
});

// The same when the tone map was in effect already, and when the options delete it
for (const isCleared of [false, true]) {
    test(`the part gets the file's tone map${isCleared ? " only when it isn't cleared" : ""}`, () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(partParam(1, 0, "toneMap0", 3));
        midi.programChange(5, 1, 0, 5);
        midi.tracks[1].pushEvents(partParam(300, 0, "toneMap0", 0));
        addNotes(midi, 0, [10, 960]);
        midi.modify([
            at(
                0,
                channel({
                    midiParams: {
                        drumMap: 1,
                        ...(isCleared && { toneMap0: "clear" })
                    }
                })
            ),
            at(450, channel({ midiParams: { drumMap: 0 } }))
        ]);
        const wanted = `LSB 0, map ${isCleared ? 0 : 3}, next 0`;
        expect(toneMapAt(midi, 960)).toBe(wanted);
        expect(kitAt(midi, 0, 960)).toBe("map 0, program 5, LSB 0");
    });
}

// A cleared bank select with a locked drum map: the part keeps the bank it has without any bank select
for (const [system, part, drumMap, wanted] of [
    ["gm2", 9, 1, 120],
    ["gm2", 0, 0, 121],
    ["xg", 1, 2, 127],
    ["xg", 0, 0, 0],
    ["gs", 9, 1, 0]
] as const) {
    test(`${system} part ${part} plays bank ${wanted} with a cleared bank select`, () => {
        const midi = new MIDIBuilder({ name: "timed", format: 1 });
        midi.addTrack("track 1");
        midi.tracks[0].pushEvents([MIDIUtils.reset(0, system)]);
        if (part === 1)
            midi.tracks[1].pushEvents(
                partParam(1, part, "drumMap", drumMap, "xg")
            );
        midi.programChange(5, 1, part, 8);
        addNotes(midi, part, [10, 960]);
        midi.modify([
            at(
                0,
                channel(
                    {
                        controllers: new Map([
                            [MIDIControllers.bankSelect, "clear"]
                        ]),
                        midiParams: { drumMap }
                    },
                    part
                )
            )
        ]);
        expect(trackerAt(midi).parts[part].programBankMSB).toBe(wanted);
    });
}

// A value of 0 for CC 2 or CC 4 that the edit writes is not a Touhou loop point when the channel has other values too
for (const cc of [
    MIDIControllers.breathController,
    MIDIControllers.footController
]) {
    test(`CC ${cc} = 0 in the middle of the song keeps the loop`, () => {
        const midi = newFile([0, 480, 1440, 3840]);
        midi.flush();
        const before = { ...midi.loop };
        midi.modify([
            at(0, channel({ controllers: new Map([[cc, 100]]) })),
            at(960, channel({ controllers: new Map([[cc, 0]]) }))
        ]);
        expect(midi.loop).toEqual(before);
    });
}

test("the Touhou loop points of a channel that has no other values are still found", () => {
    const midi = newFile([0, 480, 1440, 3840]);
    // Channel 0 marks the loop, channel 1 uses CC 4 as a controller
    midi.controllerChange(480, 1, 0, MIDIControllers.breathController, 0);
    midi.controllerChange(1000, 1, 1, MIDIControllers.footController, 90);
    midi.controllerChange(1200, 1, 1, MIDIControllers.footController, 0);
    midi.controllerChange(1440, 1, 0, MIDIControllers.footController, 0);
    midi.flush();
    expect(midi.loop).toMatchObject({ start: 480, end: 1440, type: "soft" });
});

// One drum kit. The synthesizer resets the drum values and reads the User Drum Sets only when a program change finds
// A preset
const drumBank = bankOfPatches([[0, 0, 0, true]]);

// A User Drum Set change waits for the part's next program change.
// When the patch gets locked before that one, the locked patch goes in for it.
// It does so although the part has the same kit already
for (const isPlayedBefore of [true, false]) {
    test(`a later patch lock brings the User Drum Set change${isPlayedBefore ? ", which was read already" : ""}`, () => {
        const midi = newFile([]);
        midi.programChange(10, 1, 9, 64);
        // The file's own program change reads the set, then nothing waits
        if (isPlayedBefore) midi.programChange(150, 1, 9, 64);
        midi.programChange(250, 1, 9, 64);
        addNotes(midi, 9, [20, 300]);
        midi.modify([
            at(100, {
                userDrumParams: new Map([[0, new Map([[38, { level: 20 }]])]])
            }),
            at(200, channel({ patch: drumPatch(64) }, 9))
        ]);
        const { level } = playTo(midi, 300, drumBank).midiChannels[9]
            .drumParams[38];
        expect(level).toBe(20);
        expect(programsOf(midi).map((e) => e.ticks)).toEqual([
            10,
            isPlayedBefore ? 150 : 200
        ]);
    });
}

// The kit's program change resets the drum values, so it goes in before the file's own drum edits.
// The synthesizer plays a locked kit like that too, its drum edits come after the kit
describe("a locked drum kit keeps the file's own drum edits before the first note", () => {
    const drumEdit = (
        ticks: number,
        system: "gs" | "xg",
        address: { channel: number } | { drumMap: number },
        value = 40
    ) =>
        MIDIUtils.fromAnalyzedMessage(
            {
                ...("channel" in address
                    ? { type: "Channel Drum Setup" }
                    : { type: "Map Drum Setup" }),
                ...address,
                key: 38,
                parameter: "level",
                value
            } as AnalyzedMessage.ChannelDrumSetup,
            { ticks, port: 0, preferredSystem: system }
        );
    const levelAt = (midi: BasicMIDI, part = 9, ticks = 300) =>
        playTo(midi, ticks, drumBank).midiChannels[part].drumParams[38].level;

    for (const system of ["gs", "xg"] as const)
        for (const [name, address] of [
            ["an NRPN", { channel: 9 }],
            ["a System Exclusive", { drumMap: system === "gs" ? 1 : 2 }]
        ] as const) {
            test(`${system}, ${name}`, () => {
                const midi = newFile([], system);
                midi.programChange(10, 1, 9, 0);
                midi.tracks[1].pushEvents(drumEdit(20, system, address));
                addNotes(midi, 9, [200, 400]);
                midi.modify([at(0, channel({ patch: drumPatch(24) }, 9))]);
                expect(levelAt(midi)).toBe(40);
                expect(levelAt(midi, 9, 440)).toBe(40);
                expect(
                    programsOf(midi).map((e) => [e.ticks, e.data[0]])
                ).toEqual([[20, 24]]);
            });
        }

    test("also after a second reset", () => {
        const midi = newFile([]);
        addNotes(midi, 9, [10]);
        midi.tracks[1].pushEvents([MIDIUtils.reset(100, "gs")]);
        midi.tracks[1].pushEvents(drumEdit(120, "gs", { channel: 9 }));
        addNotes(midi, 9, [200]);
        midi.modify([at(0, channel({ patch: drumPatch(24) }, 9))]);
        expect(levelAt(midi)).toBe(40);
        expect(programsOf(midi).map((e) => e.ticks)).toEqual([10, 120]);
    });

    test("a melodic channel that gets a drum kit hears the edits of its drum map", () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(drumEdit(20, "gs", { drumMap: 1 }));
        addNotes(midi, 3, [200]);
        midi.modify([at(0, channel({ patch: drumPatch(24) }, 3))]);
        expect(levelAt(midi, 3)).toBe(40);
    });

    test("the file changes the drum map between two edits", () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(drumEdit(20, "gs", { drumMap: 1 }, 30));
        midi.tracks[1].pushEvents(partParam(40, 9, "drumMap", 2));
        midi.tracks[1].pushEvents(drumEdit(60, "gs", { drumMap: 2 }));
        addNotes(midi, 9, [200]);
        midi.modify([at(0, channel({ patch: drumPatch(24) }, 9))]);
        expect(levelAt(midi)).toBe(40);
        expect(kitAt(midi, 9, 300)).toBe("map 2, program 24, LSB 0");
    });

    test("a locked drum map without a patch", () => {
        const midi = newFile([]);
        midi.programChange(10, 1, 9, 24);
        midi.tracks[1].pushEvents(drumEdit(20, "gs", { channel: 9 }));
        addNotes(midi, 9, [200]);
        midi.modify([at(0, channel({ midiParams: { drumMap: 2 } }, 9))]);
        expect(levelAt(midi)).toBe(40);
        expect(kitAt(midi, 9, 300)).toBe("map 2, program 24, LSB 0");
    });

    test("a kit that gets locked later doesn't bring them back", () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(drumEdit(20, "gs", { channel: 9 }, 30));
        midi.tracks[1].pushEvents(drumEdit(120, "gs", { channel: 9 }));
        addNotes(midi, 9, [200]);
        midi.modify([at(100, channel({ patch: drumPatch(24) }, 9))]);
        expect(levelAt(midi)).toBe(40);
        expect(programsOf(midi).map((e) => e.ticks)).toEqual([120]);
    });

    // Only a program change reads a User Drum Set
    for (const system of ["the file's", "the options'"])
        test(`${system} User Drum Set edits after a drum edit are heard`, () => {
            const isFile = system === "the file's";
            const midi = newFile([]);
            midi.tracks[1].pushEvents(drumEdit(20, "gs", { channel: 9 }));
            if (isFile)
                midi.tracks[1].pushEvents(
                    MIDIUtils.fromAnalyzedMessage(
                        {
                            type: "User Drum Setup",
                            drumSet: 0,
                            midiNote: 40,
                            parameter: "level",
                            value: 20
                        },
                        { ticks: 30, port: 0, preferredSystem: "gs" }
                    )
                );
            addNotes(midi, 9, [200]);
            midi.modify([
                at(0, {
                    ...channel({ patch: drumPatch(64) }, 9),
                    ...(!isFile && {
                        midiParams: { system: "clear" },
                        userDrumParams: new Map([
                            [0, new Map([[40, { level: 20 }]])]
                        ])
                    })
                })
            ]);
            expect(
                playTo(midi, 300, drumBank).midiChannels[9].drumParams[40].level
            ).toBe(20);
        });

    test("a locked melodic patch still waits for the first note", () => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(drumEdit(20, "gs", { drumMap: 1 }));
        addNotes(midi, 3, [200]);
        midi.modify([
            at(
                0,
                channel({ patch: { ...drumPatch(24), isGMGSDrum: false } }, 3)
            )
        ]);
        expect(programsOf(midi).map((e) => e.ticks)).toEqual([200]);
    });
});

// A locked random pan waits for a place while a later change turns it off again: the part keeps its locked pan.
// Part 32 is on port C by the track's name, so nothing on the first track can reach it.
// Part 33 receives its channel too, so the pan has no channel message for it
test("a random pan that never went in doesn't take the locked pan away", () => {
    const midi = new MIDIBuilder({ name: "names", format: 1 });
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "gs")]);
    for (const [i, name] of ["A1 piano", "C1 bass"].entries()) {
        midi.addTrack(name, i * 2);
        const { events } = midi.tracks[i + 1];
        midi.tracks[i + 1].deleteEvent(
            events.findIndex((e) => e.statusByte === MIDIMessageTypes.midiPort)
        );
    }
    midi.tracks[2].pushEvents(
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 33,
                parameter: "rxChannel",
                value: 0,
                relative: true
            },
            { ticks: 0, preferredSystem: "gs", port: 2 }
        )
    );
    midi.noteOn(0, 1, 0, 60, 100);
    for (let t = 500; t <= 700; t += 20)
        midi.controllerChange(t, 1, 0, MIDIControllers.expression, 1);
    midi.noteOff(1920, 1, 0, 60);
    for (const [ticks, key] of [
        [0, 60],
        [960, 62]
    ]) {
        midi.noteOn(ticks, 2, 0, key, 100);
        midi.noteOff(ticks + 960, 2, 0, key);
    }
    midi.flush();
    const warnings = warningsOf(() => {
        midi.modify([
            at(
                0,
                channel(
                    { controllers: new Map([[MIDIControllers.pan, 0]]) },
                    32
                )
            ),
            at(480, channel({ midiParams: { randomPan: true } }, 32)),
            at(600, channel({ midiParams: { randomPan: false } }, 32))
        ]);
    });
    const part = playTo(midi, 1100).midiChannels[32];
    const pan = part.midiControllers[MIDIControllers.pan] >> 7;
    expect(pan).toBe(0);
    expect(part.midiParameters.randomPan).toBe(false);
    expect(warnings).not.toContainEqual(expect.stringContaining("randomPan"));
});

// The file changes the drum map of a part with locked drum values on a shared channel.
// The map message resets the values and nothing can write them again for that part alone, so the part stays on its map
test("locked drum values on a shared channel stay when the file changes the drum map", () => {
    const midi = newFile([]);
    midi.tracks[0].pushEvents([partOneOn(9, 0)]);
    addNotes(midi, 9, [10, 600]);
    midi.tracks[1].pushEvents(partParam(1200, 9, "drumMap", 2));
    addNotes(midi, 9, [1300, 1800]);
    const warnings = warningsOf(() => {
        midi.modify([
            at(
                0,
                channel(
                    {
                        patch: drumPatch(0),
                        drumParams: new Map([[38, { level: 30 }]])
                    },
                    9
                )
            )
        ]);
    });
    const levels = [610, 1310, 1810].map(
        (ticks) =>
            playTo(midi, ticks, drumBank).midiChannels[9].drumParams[38].level
    );
    expect(levels).toEqual([30, 30, 30]);
    expect(warnings).toContainEqual(
        expect.stringContaining("stays on its drum map")
    );
    expect(warnings).not.toContainEqual(
        expect.stringContaining("ends without")
    );
});

// CC 38 does nothing for the cutoff NRPN. The fine tune before the note is an RPN, so the selection is written again.
// The value isn't, it would replace the one of CC 74
test("a data entry LSB after a lock doesn't apply its NRPN again", () => {
    const midi = newFile([]);
    midi.nonRegisteredParameter(10, 1, 0, (0x01 << 7) | 0x20, 80 << 7);
    midi.controllerChange(20, 1, 0, MIDIControllers.brightness, 30);
    addNotes(midi, 0, [100]);
    midi.controllerChange(150, 1, 0, MIDIControllers.dataEntryLSB, 5);
    midi.modify([at(0, channel({ midiParams: { fineTune: 25 } }))]);
    const [part] = playTo(midi, 300).midiChannels;
    expect(part.midiParameters.fineTune).toBeCloseTo(25, 1);
    expect(part.midiControllers[MIDIControllers.brightness] >> 7).toBe(30);
});

// A dump that the edit writes in single messages, then one half of a data entry of the file.
// The part joins it with the other half it had in the file, not with the one of the dump's bend range
for (const [name, system, before, lone, wanted] of [
    ["CC 38 alone", "gs", [], [38, 68], 0.68],
    ["CC 38 after CC 6 = 2", "gs", [[6, 2]], [38, 50], 2.5],
    [
        "CC 6 after CC 6 = 2 and CC 38 = 50",
        "gs",
        [
            [6, 2],
            [38, 50]
        ],
        [6, 3],
        3.5
    ],
    ["XG, CC 38 after CC 6 = 2", "xg", [[6, 2]], [38, 50], 2.5]
] as [string, "gs" | "xg", [number, number][], [number, number], number][]) {
    test(`the bend range after a dump: ${name}`, () => {
        const make = () => {
            const midi = newFile([], system);
            // The vibrato rate NRPN, which ignores CC 38, then the bend range
            for (const [cc, value] of [
                [99, 1],
                [98, 8],
                [101, 0],
                [100, 0],
                ...before
            ])
                midi.controllerChange(60, 1, 0, cc as MIDIController, value);
            // A bend range of 15 semitones.
            // GS: the bytes from the modulation depth to the bend range of part 1 in the patch dump, as nibbles.
            // XG: the parameters from the cutoff to the bend range
            const body =
                system === "gs"
                    ? [
                          0x48,
                          0x03,
                          0x4a,
                          ...[
                              0x0a, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x4f
                          ].flatMap((b) => [b >> 4, b & 0xf])
                      ]
                    : [
                          0,
                          12,
                          0x08,
                          0,
                          0x18,
                          ...new Array<number>(11).fill(0x40),
                          0x4f
                      ];
            const sum = body.reduce((a, b) => a + b, 0);
            midi.tracks[1].pushEvents([
                MIDIMessage.systemExclusive(160, [
                    ...(system === "gs"
                        ? [0x41, 0x10, 0x42, 0x12]
                        : [0x43, 0x00, 0x4c]),
                    ...body,
                    (128 - (sum % 128)) % 128,
                    0xf7
                ])
            ]);
            midi.controllerChange(
                170,
                1,
                0,
                lone[0] as MIDIController,
                lone[1]
            );
            addNotes(midi, 0, [200]);
            return midi;
        };
        const edited = make();
        edited.modify([
            at(
                0,
                channel(
                    system === "gs"
                        ? { midiParams: { modulationDepth: "clear" } }
                        : { controllers: new Map([[74, 100]]) }
                )
            )
        ]);
        const [inFile, inEdit] = [make(), edited].map(
            (midi) =>
                Math.round(
                    playTo(midi, 200).midiChannels[0].midiParameters
                        .pitchWheelRange * 100
                ) / 100
        );
        expect(inFile).toBe(wanted);
        expect(inEdit).toBe(wanted);
    });
}

/**
 * The bank and program a part plays at a tick.
 */
const patchAt = (midi: BasicMIDI, part: number, ticks: number) => {
    const { programBankMSB, programBankLSB, patch } = trackerAt(midi, ticks)
        .parts[part];
    return `${programBankMSB}:${programBankLSB}:${patch.program}`;
};
const bankLock = (
    bankMSB: number | undefined,
    bankLSB: number | undefined,
    part = 0
) =>
    channel(
        {
            controllers: new Map([
                ...(bankMSB === undefined
                    ? []
                    : ([[MIDIControllers.bankSelect, bankMSB]] as const)),
                ...(bankLSB === undefined
                    ? []
                    : ([[MIDIControllers.bankSelectLSB, bankLSB]] as const))
            ])
        },
        part
    );

// A locked bank select is there for every program change of the file, also the one before the first note
for (const system of ["gs", "xg"] as const) {
    test(`${system}: a bank locked from tick 0 is heard with every program of the file`, () => {
        const midi = newFile([], system);
        midi.controllerChange(5, 1, 0, MIDIControllers.bankSelect, 3);
        midi.programChange(5, 1, 0, 5);
        midi.programChange(600, 1, 0, 6);
        midi.tracks[1].pushEvents([MIDIUtils.reset(1000, system)]);
        midi.programChange(1010, 1, 0, 7);
        addNotes(midi, 0, [480, 700, 1100]);
        midi.modify([at(0, bankLock(8, 2))]);
        expect([480, 700, 1100].map((t) => patchAt(midi, 0, t))).toEqual([
            "8:2:5",
            "8:2:6",
            "8:2:7"
        ]);
    });
}

test("a locked bank wins over the bank of a GS tone number", () => {
    const midi = newFile([]);
    midi.tracks[1].pushEvents([
        MIDIMessage.systemExclusive(5, gsToneNumber(0, 0, 3, 5))
    ]);
    addNotes(midi, 0, [480]);
    midi.modify([at(0, bankLock(8, undefined))]);
    expect(patchAt(midi, 0, 480)).toBe("8:0:5");
});

test("a locked bank only reaches its own part on a shared channel", () => {
    const midi = newFile([]);
    midi.tracks[1].pushEvents([partOneOnChannelZero()]);
    midi.programChange(5, 1, 0, 5);
    addNotes(midi, 0, [480]);
    midi.modify([at(0, bankLock(8, undefined, 1))]);
    expect(patchAt(midi, 0, 480)).toBe("0:0:5");
    expect(patchAt(midi, 1, 480)).toBe("8:0:5");
});

// A reset selects program 0.
// The synthesizer does that with the locked bank, so a part without a program change gets one at its first note
for (const [system, part, programs, wanted] of [
    ["gs", 0, 1, "8:0:0"],
    ["xg", 0, 1, "8:0:0"],
    // Channel 10 of XG takes only drum banks, a GS drum part ignores the bank MSB
    ["xg", 9, 0, "127:0:0"],
    ["gs", 9, 0, "0:0:0"]
] as const) {
    test(`${system} part ${part} plays ${wanted} with a locked bank MSB of 8 and no program change in the file`, () => {
        const midi = newFile([], system);
        addNotes(midi, part, [480]);
        midi.modify([at(0, bankLock(8, undefined, part))]);
        expect(programsOf(midi)).toHaveLength(programs);
        expect(patchAt(midi, part, 480)).toBe(wanted);
    });
}

// A lock that starts after the reset waits for the next program change, also before the part's first note.
// The same for a bank that the part has already
for (const [name, ticks, bank] of [
    ["a later lock", 240, 8],
    ["a lock to the part's own bank", 0, 0]
] as const) {
    test(`${name} adds no program change`, () => {
        const midi = newFile([]);
        addNotes(midi, 3, [10]);
        addNotes(midi, 0, [480]);
        midi.programChange(600, 1, 0, 5);
        addNotes(midi, 0, [700]);
        midi.modify([at(ticks, bankLock(bank, undefined))]);
        expect(patchAt(midi, 0, 480)).toBe("0:0:0");
        expect(patchAt(midi, 0, 700)).toBe(`${bank}:0:5`);
        expect(programsOf(midi)).toHaveLength(1);
    });
}

// The reset after the last note stays as it is, also a GM one. GM ignores bank selects
for (const [system, wanted] of [
    ["gs", [5, 5, 10, 10, 400, 400]],
    ["gm", [5, 5, 10, 10]]
] as const) {
    test(`a locked bank is written ${system === "gm" ? "no more" : "again"} after a ${system.toUpperCase()} reset`, () => {
        const midi = newFile([]);
        deleteReset(midi);
        midi.tracks[0].pushEvents([MIDIUtils.reset(300, system)]);
        for (const t of [5, 200, 400]) midi.programChange(t, 1, 0, 5);
        addNotes(midi, 0, [10]);
        midi.modify([at(0, bankLock(8, 3))]);
        expect(trackerAt(midi).system).toBe(system);
        expect(bankSelectsOf(midi).map((e) => e.ticks)).toEqual(wanted);
    });
}

// The message for a locked drum map selects kit 0. The file's program and the locked bank go in before the note, like
// In the synthesizer with these locks
for (const ticks of [0, 20]) {
    test(`a drum map and a bank locked from ${ticks}: every note after it plays the file's program on the locked bank`, () => {
        const midi = newFile([]);
        midi.programChange(5, 1, 0, 5);
        addNotes(midi, 0, [10, 30, 480]);
        midi.modify([
            at(
                ticks,
                channel({
                    controllers: new Map([[MIDIControllers.bankSelectLSB, 3]]),
                    midiParams: { drumMap: 1 },
                    drumParams: new Map([[60, { level: 20 }]])
                })
            )
        ]);
        const tracker = new MIDIStateTracker(midi);
        const kits = new Array<string>();
        midi.iterate((e, trackNum) => {
            tracker.process(e, trackNum);
            if (!isNoteOn(e)) return;
            const { programBankLSB, patch } = tracker.parts[0];
            kits.push(
                `${programBankLSB}:${patch.program}${patch.isGMGSDrum ? " drums" : ""}`
            );
        });
        expect(kits).toEqual([
            ticks === 0 ? "3:5 drums" : "0:5",
            "3:5 drums",
            "3:5 drums"
        ]);
    });
}
