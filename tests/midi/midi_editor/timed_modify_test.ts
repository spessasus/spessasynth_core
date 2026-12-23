// Assertion tests for changes in the middle of a song with BasicMIDI.modify.
// Usage: npx tsx tests/midi/midi_editor/timed_modify_test.ts
import { isDeepStrictEqual } from "node:util";
import {
    type AnalyzedMessage,
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    type ChannelModification,
    type ClearableParameter,
    EmptySample,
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
 * The error a function throws, an empty string if it doesn't.
 */
function errorOf(run: () => unknown) {
    try {
        run();
    } catch (error) {
        return String(error);
    }
    return "";
}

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

// 1. Entries in any order
{
    const steps = parseModifications([
        at(960, volume(3)),
        at(0, volume(1)),
        at(480, volume(9)),
        at(480, volume(2))
    ]);
    check(
        "1. entries are sorted, and the later one wins at one tick",
        steps.map((s) => `${s.ticks}:${volumeOf(s)}`).join(",") ===
            "0:1,480:2,960:3",
        steps.map((s) => `${s.ticks}:${volumeOf(s)}`).join(",")
    );
}

// 2. No entry at tick 0
{
    const steps = parseModifications([at(480, volume(2))]);
    check(
        "2. an entry without tick 0 starts from empty options",
        steps.map((s) => s.ticks).join(",") === "0,480" &&
            steps[0].options.channelChanges.size === 0 &&
            unitsOfStep(steps[1]) === "0 controller7",
        steps.map((s) => s.ticks).join(",")
    );
}

// 3. No entries at all
{
    const steps = parseModifications([]);
    check(
        "3. an empty list is one empty step",
        steps.length === 1 &&
            steps[0].ticks === 0 &&
            steps[0].options.channelChanges.size === 0 &&
            steps[0].units.length === 0 &&
            steps[0].setup === undefined
    );
}

// 4. What an entry leaves out stays
{
    const steps = parseModifications([
        at(0, { ...volume(1), midiParams: { volume: 0.5 } }),
        at(480, channel({ controllers: new Map([[MIDIControllers.pan, 20]]) })),
        at(960, { midiParams: { pan: 0.25 } })
    ]);
    const controllers =
        steps[1].options.channelChanges.get(0)?.controllers ?? new Map();
    check(
        "4. a later entry keeps what it leaves out, and names only its own unit",
        controllers.get(MIDIControllers.mainVolume) === 1 &&
            controllers.get(MIDIControllers.pan) === 20 &&
            unitsOfStep(steps[1]) === "0 controller10" &&
            steps[1].setup === undefined,
        `units ${unitsOfStep(steps[1])}`
    );
    check(
        "4. the same for the global options",
        steps[2].options.midiParams?.volume === 0.5 &&
            steps[2].units.length === 0 &&
            isDeepStrictEqual(steps[2].setup, { midiParams: { pan: 0.25 } }),
        JSON.stringify(steps[2].setup)
    );
}

// 5. The same value again
check(
    "5. an entry that changes nothing makes no step",
    parseModifications([at(0, volume(5)), at(480, volume(5))]).length === 1
);

// 6. Ticks that no event can have
for (const ticks of [-1, 0.5, NaN]) {
    const error = errorOf(() => parseModifications([at(ticks, volume(1))]));
    check(
        `6. tick ${ticks} throws`,
        error.includes("must be a whole number of 0 or more"),
        error
    );
}

// 7. The options for the whole song
{
    const wholeSong: [string, ModifyMIDIOptions][] = [
        ["the key shift", channel({ keyShift: 0 })],
        ["the fine tune", channel({ fineTune: 0 })],
        ["the receive channel", channel({ midiParams: { rxChannel: 3 } })],
        ["the system", { midiParams: { system: "gs" } }],
        ["the fallback reset", { fallbackReset: "gs" }]
    ];
    for (const [name, change] of wholeSong) {
        const later = errorOf(() => parseModifications([at(480, change)]));
        const start = errorOf(() => parseModifications([at(0, change)]));
        check(
            `7. ${name} throws after tick 0 only`,
            later.includes("can only be set at tick 0") &&
                later.includes("480") &&
                start === "",
            `later: ${later}, at tick 0: ${start}`
        );
    }
}

// 95. The whole semitones of a fine tune go into the note numbers, so they can't change in the middle of the song
{
    const tunes: [string, ChannelModification, number, boolean][] = [
        ["100 cents", {}, 100, true],
        ["-100 cents", {}, -100, true],
        ["99 cents", {}, 99, false],
        ["199 cents after 150", { midiParams: { fineTune: 150 } }, 199, false],
        ["50 cents after 150", { midiParams: { fineTune: 150 } }, 50, true],
        [
            "50 cents after a clear",
            { midiParams: { fineTune: "clear" } },
            50,
            false
        ],
        [
            "150 cents after a clear",
            { midiParams: { fineTune: "clear" } },
            150,
            true
        ],
        [
            "40 cents after 0 with 50 relative ones",
            { fineTune: 50, midiParams: { fineTune: 0 } },
            40,
            false
        ],
        [
            "60 cents after 0 with 50 relative ones",
            { fineTune: 50, midiParams: { fineTune: 0 } },
            60,
            true
        ],
        [
            "40 cents after a clear with 50 relative ones",
            { fineTune: 50, midiParams: { fineTune: "clear" } },
            40,
            false
        ],
        // The notes follow the file's own fine tune until then, the whole semitones could be any
        [
            "0 cents as the first lock with 50 relative ones",
            { fineTune: 50 },
            0,
            true
        ],
        ["0 cents with 0 relative ones", { fineTune: 0 }, 0, false]
    ];
    for (const [name, start, fineTune, isRefused] of tunes) {
        const error = errorOf(() =>
            parseModifications(
                [
                    at(0, channel(start)),
                    at(480, channel({ midiParams: { fineTune } }))
                ],
                // The song ends before it, the values are checked anyway
                240
            )
        );
        check(
            `95. a fine tune of ${name} ${isRefused ? "throws" : "works"} after tick 0`,
            isRefused
                ? error.includes("fine tune of channel 0") &&
                      error.includes("480")
                : error === "",
            error
        );
    }
}

// 8. A drum value after a clear of the whole drum setup
{
    const drums = parseModifications([
        at(0, channel({ drumParams: "clear" }, 9)),
        at(480, channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9))
    ]);
    const map = drums[1].options.channelChanges.get(9)?.drumParams;
    const key38 = map instanceof Map ? map.get(38) : undefined;
    check(
        "8. drum values on top of a clear keep the rest cleared",
        map instanceof Map &&
            map.size === 128 &&
            map.get(37) === "clear" &&
            typeof key38 === "object" &&
            key38.level === 20 &&
            key38.pan === "clear" &&
            unitsOfStep(drums[1]) === "9 drumKey38:level",
        `units ${unitsOfStep(drums[1])}`
    );
    const userDrums = parseModifications([
        at(0, { userDrumParams: new Map([[0, "clear" as const]]) }),
        at(480, {
            userDrumParams: new Map([[0, new Map([[38, { level: 20 }]])]])
        })
    ]);
    const set = userDrums[1].options.userDrumParams?.get(0);
    const userKey = set instanceof Map ? set.get(38) : undefined;
    check(
        "8. the same for a User Drum Set",
        set instanceof Map &&
            set.get(37) === "clear" &&
            typeof userKey === "object" &&
            userKey.level === 20 &&
            userKey.sourceNoteNumber === "clear" &&
            isDeepStrictEqual(userDrums[1].setup, {
                userDrumParams: new Map([[0, new Map([[38, { level: 20 }]])]])
            })
    );
}

const drumPatch = (program: number) => ({
    bankMSB: 0,
    bankLSB: 0,
    program,
    isGMGSDrum: true
});

// 9. The synth resets the drum parameters on a program change
{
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
    check(
        "9. a new patch writes all drum locks again",
        unitsOfStep(steps[1]) === "9 patch,9 drums",
        `units ${unitsOfStep(steps[1])}`
    );
}

// 10. Only a pan turns random pan off
{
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
    check(
        "10. random pan off with a locked pan writes the pan",
        unitsOfStep(steps[1]) === "0 controller10",
        `units ${unitsOfStep(steps[1])}`
    );
}

// 11. The caller's list
{
    const list = [
        at(0, channel({ drumParams: "clear" }, 9)),
        at(480, channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9)),
        at(960, channel({ drumParams: new Map([[38, { level: 30 }]]) }, 9)),
        at(240, volume(3))
    ];
    const before = structuredClone(list);
    parseModifications(list);
    check("11. the inputs are not changed", isDeepStrictEqual(list, before));
}

const reverb = {
    level: 64,
    preLowpass: 0,
    character: 4,
    time: 64,
    delayFeedback: 0,
    preDelayTime: 0
};

// What the whole edit decides once
{
    const steps = parseModifications([
        at(0, {}),
        at(480, { gsReverbParams: reverb })
    ]);
    check(
        "11c. the facts about the whole edit are the same in every step",
        steps[0].options.hasGSEffects && steps[1].options.hasGSEffects
    );
}

const isCC = (e: MIDIMessage, cc: MIDIController) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
    e.data[0] === cc;
const isNoteOn = (e: MIDIMessage) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn && e.data[1] > 0;

/**
 * A file with a reset at tick 0 on its first track and short notes of channel 0 on its second track.
 */
function newFile(noteTicks: number[], system: "gs" | "xg" = "gs") {
    const midi = new MIDIBuilder({ name: "timed", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, system));
    for (const ticks of noteTicks) {
        midi.noteOn(ticks, 1, 0, 60, 100);
        midi.noteOff(ticks + 60, 1, 0, 60);
    }
    return midi;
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
 * The warnings that a function logs.
 */
function warningsOf(run: () => void) {
    const warnings = new Array<string>();
    const warn = SpessaLog.logFunctions.warn;
    SpessaLog.logFunctions.warn = (...message: unknown[]) => {
        warnings.push(message.join(" "));
    };
    SpessaLog.setLogLevel(false, true, false);
    try {
        run();
    } finally {
        SpessaLog.logFunctions.warn = warn;
        SpessaLog.setLogLevel(false, false, false);
    }
    return warnings;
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

// 12. A clear only works for the whole song
{
    const clears: [string, ModifyMIDIOptions][] = [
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
    ];
    for (const [name, change] of clears) {
        const midi = volumeFile([0, 480, 960]);
        const before = Buffer.from(midi.writeMIDI()).toString("hex");
        const later = errorOf(() => {
            midi.modify([at(0, volume(1)), at(480, change)]);
        });
        const start = errorOf(() => parseModifications([at(0, change)]));
        check(
            `12. a clear of ${name} throws after tick 0 only`,
            later.includes(`tick 480 for ${name}.`) &&
                start === "" &&
                Buffer.from(midi.writeMIDI()).toString("hex") === before,
            `later: ${later}, at tick 0: ${start}`
        );
    }
    // A preset has its whole sound bank with it, which can have any names
    const presets = errorOf(() =>
        parseModifications([
            at(
                480,
                channel({ patch: { ...drumPatch(1), name: "clear" } as never })
            )
        ])
    );
    check("12. the name of a preset is no clear", presets === "", presets);
    const midi = volumeFile([0, 480, 960]);
    midi.modify([at(0, volume("clear")), at(480, volume(2))]);
    check(
        "12. an option that is cleared from the start can get a value later",
        valuesOf(midi) === "480:2",
        valuesOf(midi)
    );
}

// 13. The first note writes the values of its own tick
{
    const midi = volumeFile([960]);
    midi.modify([at(0, volume(1)), at(480, volume(2))]);
    check(
        "13. entries before the first note give one message",
        valuesOf(midi) === "960:2" && volumeBeforeNote(midi, 960) === 2,
        valuesOf(midi)
    );
}

// 14. A reset later in the song
{
    const midi = volumeFile([0, 480, 960]);
    midi.tracks[0].pushEvents(MIDIUtils.reset(720, "gs"));
    midi.flush();
    midi.modify([at(0, volume(1)), at(480, volume(2))]);
    check(
        "14. a reset after an entry gets the new value",
        volumeBeforeNote(midi, 0) === 1 && volumeBeforeNote(midi, 960) === 2,
        valuesOf(midi)
    );
}

// 15. A selection that two data entries read
{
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
    check(
        "15. a selection is deleted only with a data entry that is deleted",
        selection === "0:0,480:0 0:0,480:0" && data === "0:12,480:5",
        `selection ${selection}, data entries ${data}`
    );
}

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

// 16. Nothing else happens in the file at the tick of the change
{
    const midi = heldFile(1920);
    midi.modify(fromOneToTwo);
    check(
        "16. a change during a held note is at its own tick",
        valuesOf(midi) === "0:1,480:2",
        valuesOf(midi)
    );
}

// 17. A note at the tick of the change
{
    const midi = newFile([0, 480]);
    midi.flush();
    midi.modify(fromOneToTwo);
    check(
        "17. a change goes in before a note at the same tick",
        valuesOf(midi) === "0:1,480:2" && volumeBeforeNote(midi, 480) === 2,
        valuesOf(midi)
    );
}

// 18. A reset at the tick of the change, the first note after it writes the new value
{
    const midi = newFile([0, 480]);
    midi.tracks[0].pushEvents(MIDIUtils.reset(480, "gs"));
    midi.flush();
    midi.modify(fromOneToTwo);
    check(
        "18. a change at the tick of a reset is written once, after it",
        valuesOf(midi) === "0:1,480:2" &&
            midi.tracks[0].events.every(
                (e) => !isCC(e, MIDIControllers.mainVolume)
            ) &&
            volumeBeforeNote(midi, 480) === 2,
        valuesOf(midi)
    );
}

// 19. Two changes with no event between them
{
    const midi = heldFile(1920);
    midi.modify([...fromOneToTwo, at(720, volume(3))]);
    check(
        "19. two entries before the next event keep their ticks",
        valuesOf(midi) === "0:1,480:2,720:3",
        valuesOf(midi)
    );
}

// 20. After the end of the song
{
    const changed = heldFile(1920);
    const warnings = warningsOf(() => {
        changed.modify([at(0, volume(1)), at(99_999, volume(2))]);
    });
    check(
        "20. an entry after the last event writes nothing",
        valuesOf(changed) === "0:1" && warnings.length === 0,
        `${valuesOf(changed)}, warnings: ${warnings.join(" | ")}`
    );
}

// 21, 22. The file's own volume at 240 and 600
{
    const file = () => {
        const midi = heldFile(1920);
        midi.controllerChange(240, 1, 0, MIDIControllers.mainVolume, 80);
        midi.controllerChange(600, 1, 0, MIDIControllers.mainVolume, 90);
        midi.flush();
        return midi;
    };
    const locked = file();
    locked.modify(fromOneToTwo);
    check(
        "21. the file's volume after a change is removed",
        valuesOf(locked) === "0:1,480:2",
        valuesOf(locked)
    );
    const later = file();
    later.modify([at(480, volume(2))]);
    check(
        "22. without a lock at tick 0 the file plays as written before the change",
        valuesOf(later) === "240:80,480:2",
        valuesOf(later)
    );
}

// 23. The write back after a Reset All Controllers
{
    const modulation = (value: number) =>
        channel({
            controllers: new Map([[MIDIControllers.modulationWheel, value]])
        });
    const midi = heldFile(1920);
    midi.controllerChange(600, 1, 0, MIDIControllers.resetAllControllers, 0);
    midi.flush();
    midi.modify([at(0, modulation(10)), at(480, modulation(20))]);
    const values = valuesOf(midi, MIDIControllers.modulationWheel);
    check(
        "23. Reset All Controllers after a change brings back the new value",
        values === "0:10,480:20,600:20",
        values
    );
}

// 24. The synth resets the drum parameters on the new program change
{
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
    const program = after.findIndex(
        (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.programChange
    );
    const nrpn = after.findIndex(
        (e) =>
            isCC(e, MIDIControllers.nonRegisteredParameterMSB) &&
            e.data[1] === NonRegisteredParameterTypesMSB.drumLevel
    );
    const selections = after.filter((e) =>
        isCC(e, MIDIControllers.nonRegisteredParameterMSB)
    );
    const data = after.find((e) => isCC(e, MIDIControllers.dataEntryMSB));
    check(
        "24. a new patch on a drum part writes its drum locks again, once",
        after[program]?.data[0] === 8 &&
            nrpn > program &&
            selections.length === 1 &&
            data?.data[1] === 20,
        `program at ${program}, NRPN at ${nrpn}, ${selections.length} selections, value ${data?.data[1]}`
    );
}

// 25. The options of test 10
{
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
    check(
        "25. random pan off with a locked pan writes the pan at the change",
        values.split(",").at(-1) === "480:64" &&
            !playTo(midi, 600).midiChannels[0].midiParameters.randomPan,
        values
    );
}

// 26. Two parts on one channel
{
    const midi = heldFile(1920);
    midi.tracks[0].pushEvents(partOneOnChannelZero());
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
    check(
        "26. two parts on one channel each get their own change",
        played(400) === "10,20" && played(600) === "30,40",
        `at 400: ${played(400)}, at 600: ${played(600)}`
    );
}

// 27. The track names pick the ports, so no track can take a MIDI Port event.
// The change is due on the track of port A, where a GS part message reaches port B but not port C
for (const [letter, port] of [
    ["B", 1],
    ["C", 2]
] as const) {
    const midi = new MIDIBuilder({ name: "names", format: 1 });
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
    const portEvents = midi.tracks
        .slice(1)
        .flatMap((t) =>
            t.events.filter((e) => e.statusByte === MIDIMessageTypes.midiPort)
        );
    const volumes = midi.tracks.map((t) =>
        t.events
            .filter((e) => isCC(e, MIDIControllers.mainVolume))
            .map((e) => `${e.ticks}:${e.data[1]}`)
            .join(",")
    );
    const { midiChannels } = playTo(midi, 600);
    const played = [0, part]
        .map(
            (c) =>
                midiChannels[c].midiControllers[MIDIControllers.mainVolume] >> 7
        )
        .join(",");
    check(
        port === 1
            ? "27. a file that picks its ports by track name gets a change on port B as a part message"
            : "27. a change on port C waits for the part's next event there",
        portEvents.length === 0 &&
            midi.portChannelOffsetMap.includes(part) &&
            (port === 1
                ? volumes.join("/") === "//" && played === "100,2"
                : volumes.join("/") === "//960:2" && played === "100,100"),
        `CC 7 by track: ${volumes.join("/")}, played at 600: ${played}, ${portEvents.length} port events`
    );
}

// 28. A fade
{
    const midi = heldFile(10_000);
    const fade = Array.from({ length: 1000 }, (_, i) =>
        at(i * 10, volume(i % 128))
    );
    const start = performance.now();
    midi.modify(fade);
    const time = performance.now() - start;
    check(
        "28. a fade of 1,000 entries has every value at its tick, in under 2 seconds",
        valuesOf(midi) ===
            fade.map(({ ticks }, i) => `${ticks}:${i % 128}`).join(",") &&
            time < 2000,
        `${valuesOf(midi).split(",").length} messages, ${time.toFixed(0)} ms`
    );
}

// 29. The tracks of a format 2 file play one after another, their ticks count through the whole song
{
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
    check(
        "29. a change in the second track of a format 2 file goes on that track",
        volumes.join("/") === "/1200:2",
        volumes.join("/")
    );
}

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

// 30. A global parameter
{
    const midi = heldFile(1920);
    midi.modify([at(0, masterVolume(1)), at(480, masterVolume(0.5))]);
    const volumes = setupWith(midi, "Global MIDI Param volume");
    check(
        "30. the master volume changes at its tick",
        volumes ===
            "0:Global MIDI Param volume:1,480:Global MIDI Param volume:0.5",
        volumes
    );
}

// 31. An effect next to one that stays
{
    const midi = heldFile(1920);
    midi.modify([
        at(0, { gsReverbParams: reverb, gsChorusParams: chorus }),
        at(480, { gsReverbParams: { ...reverb, time: 100 } })
    ]);
    const entries = setupOf(midi).filter((entry) => entry.startsWith("480:"));
    check(
        "31. a new reverb writes only the reverb",
        entries.length === Object.keys(reverb).length &&
            entries.every((entry) => entry.includes("GS Reverb Param")) &&
            entries.some((entry) => entry.includes("time:100")),
        entries.join(",")
    );
}

// 32. A file without a reset
{
    const midi = heldFile(1920);
    midi.tracks[0].deleteEvent(
        midi.tracks[0].events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.systemExclusive
        )
    );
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
    check(
        "32. an effect only in a later entry still gets a reset",
        systems === "0:Global MIDI Param system:gs" &&
            delays.length === 10 &&
            delays.every((entry) => entry.startsWith("480:")),
        `${systems}, ${delays.join(",")}`
    );
}

// 33. A cleared system. The walk reaches the setup's track after the change started
{
    const midi = newFile([]);
    midi.noteOn(240, 1, 0, 60, 100);
    midi.noteOff(960, 1, 0, 60);
    midi.tracks[0].pushEvents(MIDIUtils.reset(1920, "gs"));
    midi.flush();
    midi.modify([
        at(0, { midiParams: { system: "clear", volume: 1 } }),
        at(480, masterVolume(0.5))
    ]);
    const entries = setupOf(midi)
        .map((entry) => entry.replace("Global MIDI Param ", ""))
        .join(",");
    check(
        "33. a cleared system has the first value in its setup and the change at its tick",
        entries === "240:volume:1:track 0,480:volume:0.5:track 1",
        entries
    );
}

// 34. A reset that nothing before it can count on
{
    const midi = newFile([0, 480, 960]);
    midi.tracks[0].deleteEvent(
        midi.tracks[0].events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.systemExclusive
        )
    );
    midi.tracks[0].pushEvents(MIDIUtils.reset(960, "gs"));
    midi.flush();
    midi.modify([at(480, masterVolume(0.5))]);
    const entries = setupWith(midi, "Global MIDI Param");
    check(
        "34. a change before the first meaningful reset goes in at its tick, and in the reset's setup",
        entries ===
            "480:Global MIDI Param volume:0.5,960:Global MIDI Param system:gs,960:Global MIDI Param volume:0.5",
        entries
    );
}

// 35. A User Drum Set
{
    const midi = heldFile(1920);
    midi.tracks[0].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "35. a User Drum Set changes at its tick, and the file's own change after it is gone",
        entries === "480:set 0 key 38 level:20",
        entries
    );
}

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

// 36, 37. The whole semitones of a fine tune go into the notes, a later one changes only the cents
{
    const fineTunes = [
        at(0, channel({ midiParams: { fineTune: 110 } })),
        at(480, channel({ midiParams: { fineTune: 150 } }))
    ];
    const midi = newFile([0, 960]);
    midi.flush();
    midi.modify(fineTunes);
    check(
        "36. a fine tune lock over time keeps the notes and moves the cents",
        keysOf(midi) === "0:61,960:61/60:61,1020:61" &&
            tuningAt(midi, 400) === "10/0" &&
            tuningAt(midi, 700) === "50/0",
        `${keysOf(midi)}, at 400: ${tuningAt(midi, 400)}, at 700: ${tuningAt(midi, 700)}`
    );
    const held = heldFile(960);
    held.modify(fineTunes);
    check(
        "37. a note held over the change ends on its own key",
        keysOf(held) === "0:61/960:61",
        keysOf(held)
    );
}

// 41. The notes of a channel play with the shift of its lead part, the other part keeps its own tuning
{
    const midi = newFile([0, 960]);
    midi.tracks[0].pushEvents(partOneOnChannelZero());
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
    check(
        "41. a part on the lead's channel keeps its tuning through the lead's change",
        keysOf(midi) === "0:62,960:62/60:62,1020:62" &&
            tunings.join(" ") === "10/0 0/-2 50/0 0/-2",
        `${keysOf(midi)}, ${tunings.join(" ")}`
    );
}

// 44. A channel that the file doesn't have
{
    const midi = heldFile(1920);
    const change = (value: number) => ({
        channels: new Map(
            [0, 99].map((c) => [c, lockedOptions(value)] as const)
        )
    });
    const error = errorOf(() => {
        midi.modify([at(0, change(1)), at(480, change(2)), at(960, change(3))]);
    });
    check(
        "44. changes to a channel that the file doesn't have write nothing",
        error === "" && valuesOf(midi) === "0:1,480:2,960:3",
        `${error} ${valuesOf(midi)}`
    );
}

// 45. Part 10 starts as a drum part, but a melodic patch or the file can turn its drums off
{
    const file = () => {
        const midi = newFile([]);
        for (const ticks of [0, 960]) {
            midi.noteOn(ticks, 1, 9, 40, 100);
            midi.noteOff(ticks + 60, 1, 9, 40);
        }
        return midi;
    };
    const drumMapAt = (midi: BasicMIDI, ticks: number) =>
        playTo(midi, ticks).midiChannels[9].midiParameters.drumMap;
    const drumsAt480 = at(480, channel({ patch: drumPatch(0) }, 9));
    const patches = file();
    patches.flush();
    patches.modify([
        at(0, channel({ patch: { ...drumPatch(5), isGMGSDrum: false } }, 9)),
        drumsAt480
    ]);
    check(
        "45. channel 10 goes back to drums after a melodic patch",
        drumMapAt(patches, 240) === 0 && drumMapAt(patches, 1000) === 1,
        `at 240: ${drumMapAt(patches, 240)}, at 1000: ${drumMapAt(patches, 1000)}`
    );
    const off = file();
    off.tracks[0].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 9,
                parameter: "drumMap",
                value: 0
            },
            { ticks: 0, port: 0, preferredSystem: "gs" }
        )
    );
    off.flush();
    off.modify([drumsAt480]);
    check(
        "45. channel 10 goes back to drums after the file turned them off",
        drumMapAt(off, 240) === 0 && drumMapAt(off, 1000) === 1,
        `at 240: ${drumMapAt(off, 240)}, at 1000: ${drumMapAt(off, 1000)}`
    );
}

// 46. A preset is a valid patch, and it points back to its sound bank.
// The first change of the channel, and a change after another patch
for (const before of [[], [at(0, channel({ patch: drumPatch(5) }))]]) {
    const preset = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    ).presets[0];
    const written = [
        preset,
        MIDIPatchTools.fromMIDIString(preset.toMIDIString())
    ].map((patch) => {
        const midi = newFile([0, 960]);
        midi.flush();
        const error = errorOf(() => {
            midi.modify([...before, at(480, channel({ patch }))]);
        });
        return error || [...new Uint8Array(midi.writeMIDI())].join(",");
    });
    check(
        `46. a preset works like its bank and program numbers, changes before it: ${before.length}`,
        written[0] === written[1],
        written[0].slice(0, 100)
    );
}

// 47. A file without a reset. The changes need one, but the song never reaches them
for (const [name, change] of [
    ["the master volume", { midiParams: { volume: 0.5 } }],
    ["a patch", channel({ patch: drumPatch(5) })],
    ["an effect", { gsReverbParams: reverb }]
] satisfies [string, ModifyMIDIOptions][]) {
    const midi = heldFile(960);
    midi.tracks[0].deleteEvent(
        midi.tracks[0].events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.systemExclusive
        )
    );
    midi.flush();
    const before = [...new Uint8Array(midi.writeMIDI())].join(",");
    midi.modify([at(99_999, change)]);
    check(
        `47. ${name} after the last event doesn't change the file`,
        [...new Uint8Array(midi.writeMIDI())].join(",") === before
    );
}
check(
    "47. a wrong value after the last event still throws",
    errorOf(() => {
        heldFile(960).modify([at(99_999, volume(200))]);
    }) !== ""
);

// 48. Part 1 shares the channel of part 0. A pan of 0 is random on GS, so it has no part message there
{
    const midi = heldFile(1920);
    midi.tracks[0].pushEvents(partOneOnChannelZero());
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
    check(
        "48. a later value goes in where the one before it had no place",
        played === 90 && warnings.length === 0,
        `${played}, warnings: ${warnings.join(" | ")}`
    );
}

// 49. XG has no part message for the fine tune, so it has no place on a shared channel after the first note
{
    const file = () => {
        const midi = newFile([0, 960], "xg");
        midi.tracks[0].pushEvents(partOneOn(0, 0, "xg"));
        midi.flush();
        return midi;
    };
    const fineTune = at(480, channel({ midiParams: { fineTune: 50 } }));
    const waiting = file();
    const warnings = warningsOf(() => {
        waiting.modify([fineTune]);
    });
    check(
        "49. a fine tune without a place warns and changes no part",
        keysOf(waiting) === "0:60,960:60/60:60,1020:60" &&
            tuningAt(waiting, 1000) === "0/0" &&
            tuningAt(waiting, 1000, 1) === "0/0" &&
            warnings.length === 1,
        `${keysOf(waiting)}, part 1: ${tuningAt(waiting, 1000, 1)}, warnings: ${warnings.join(" | ")}`
    );
    // Part 1 leaves the channel at 720, so the lock has a place from there on
    const placed = file();
    placed.tracks[0].pushEvents(partOneOn(1, 720, "xg"));
    placed.flush();
    placed.modify([fineTune]);
    check(
        "49. the fine tune goes in once it finds a place",
        keysOf(placed) === "0:60,960:60/60:60,1020:60" &&
            tuningAt(placed, 1000) === "50/0",
        `${keysOf(placed)}, part 0: ${tuningAt(placed, 1000)}`
    );
}

// 50. A System Exclusive at the step's tick, on a track that plays after the one the change goes on
{
    const midi = newFile([0, 1200]);
    midi.tracks[0].pushEvents(partOneOnChannelZero());
    midi.addTrack("track 3");
    midi.tracks[2].pushEvents(partOneOn(1, 480));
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
    check(
        "50. a change plays after the file's System Exclusives at its tick",
        played.join(",") === "100,33",
        `volumes ${played.join(",")}, CC 7: ${valuesOf(midi)}`
    );
}

// 51. CC 126 and 127 end the notes of the channel
for (const system of ["gs", "xg"] as const)
    for (const polyMode of [true, false]) {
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
        const played = playTo(midi, 960).midiChannels[0].midiParameters
            .polyMode;
        check(
            `51. poly mode ${polyMode} in ${system} doesn't end a held note`,
            ending.length === 0 && played === polyMode,
            `${ending.length} mode messages, plays ${played}`
        );
    }

// 54. Random pan off next to a locked pan
{
    const pan = new Map([[MIDIControllers.pan, 20]]);
    const randomPanOff = channel({ midiParams: { randomPan: false } });
    const locked = heldFile(1920);
    locked.modify([
        at(0, channel({ controllers: pan, midiParams: { randomPan: true } })),
        at(600, randomPanOff)
    ]);
    const ofFile = newFile([]);
    ofFile.noteOn(0, 1, 0, 60, 100);
    ofFile.noteOff(1920, 1, 0, 60);
    ofFile.tracks[0].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 0,
                parameter: "randomPan",
                value: true
            },
            { ticks: 300, port: 0, preferredSystem: "gs" }
        )
    );
    ofFile.flush();
    ofFile.modify([
        at(0, channel({ controllers: pan })),
        at(480, randomPanOff)
    ]);
    for (const [name, midi] of [
        ["that was locked before", locked],
        ["that the file turned on", ofFile]
    ] as const) {
        const [before, after] = [450, 900].map(
            (ticks) =>
                playTo(midi, ticks).midiChannels[0].midiParameters.randomPan
        );
        check(
            `54. a locked pan turns off a random pan ${name}`,
            before && !after,
            `at 450: ${before}, at 900: ${after}`
        );
    }
}

// 56. The changes before a part's first note leave it like one change with all of them
{
    const melodic = { ...drumPatch(5), isGMGSDrum: false };
    const pan = new Map([[MIDIControllers.pan, 20]]);
    const cases: [string, ChannelModification[]][] = [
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
    ];
    for (const [name, changes] of cases) {
        const [apart, together] = [0, 240].map((firstTick) => {
            const midi = newFile([960]);
            midi.flush();
            midi.modify(
                changes.map((c, i) => at(i === 0 ? firstTick : 240, channel(c)))
            );
            const part = playTo(midi, 1000).midiChannels[0];
            const params = part.midiParameters;
            const key = midi.tracks[1].events.find(
                (e) => isNoteOn(e) && e.ticks === 960
            );
            return [
                `program ${part.patch.program}`,
                `map ${params.drumMap}`,
                `random pan ${params.randomPan}`,
                `pan ${part.midiControllers[MIDIControllers.pan] >> 7}`,
                `tune ${tuningAt(midi, 1000)}`,
                `key ${key?.data[0]}`
            ].join(", ");
        });
        check(
            `56. ${name}, before the first note`,
            apart === together,
            `${apart} instead of ${together}`
        );
    }
}

// 57. An XG effect needs an XG reset, which goes at the start of a file without one
{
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
        midi.tracks[0].deleteEvent(
            midi.tracks[0].events.findIndex(
                (e) => e.statusByte === MIDIMessageTypes.systemExclusive
            )
        );
        if (reset) midi.tracks[0].pushEvents(MIDIUtils.reset(0, reset));
        midi.flush();
        return warningsOf(() => {
            midi.modify([at(0, first), at(480, change)]);
        });
    };
    const late = warningsWith(effect);
    const gm = warningsWith(effect, {}, "gm");
    check(
        "57. a late XG effect warns that the whole song plays in XG",
        [late, gm].every(
            (w) => w.length === 1 && w[0].includes("480") && w[0].includes("XG")
        ),
        `${late.join(" | ")}, with a GM reset: ${gm.join(" | ")}`
    );
    const quiet = [
        warningsWith({}, effect),
        warningsWith(effect, { fallbackReset: "xg" }),
        warningsWith(effect, { midiParams: { system: "xg" } }),
        warningsWith({ gsReverbParams: reverb })
    ].flat();
    check(
        "57. it doesn't when the system is asked for or in effect from tick 0",
        quiet.length === 0,
        quiet.join(" | ")
    );
}

// 58. The global options of tick 0 still wait for the first meaningful reset
{
    const midi = newFile([0, 480, 960]);
    midi.tracks[0].deleteEvent(
        midi.tracks[0].events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.systemExclusive
        )
    );
    midi.tracks[0].pushEvents(MIDIUtils.reset(960, "gs"));
    midi.flush();
    midi.modify([at(0, masterVolume(0.5))]);
    const entries = setupWith(midi, "Global MIDI Param volume");
    check(
        "58. a global option of tick 0 only goes after the first meaningful reset",
        entries === "960:Global MIDI Param volume:0.5",
        entries
    );
}

// 59. A change at the tick of a System Exclusive that ends the song
{
    const lastEvents = () =>
        MIDIUtils.fromAnalyzedMessage(
            { type: "Global MIDI Param", parameter: "volume", value: 1 },
            { ticks: 700, preferredSystem: "gs" }
        );
    const volumesAfter = (change: ModifyMIDIOptions) => {
        const midi = newFile([0]);
        midi.tracks[0].pushEvents(...lastEvents());
        midi.flush();
        midi.modify([at(700, change)]);
        return setupWith(midi, "Global MIDI Param volume");
    };
    const replaced = volumesAfter(masterVolume(0.5));
    check(
        "59. a change at the last System Exclusive replaces it",
        replaced === "700:Global MIDI Param volume:0.5",
        replaced
    );

    const setupFile = new MIDIBuilder({ name: "setup", format: 1 });
    setupFile.tracks[0].pushEvents(MIDIUtils.reset(480, "gs"));
    setupFile.flush();
    setupFile.modify([at(480, masterVolume(0.5))]);
    const setup = setupWith(setupFile, "Global MIDI Param");
    check(
        "59. a setup file that ends with its reset gets the change after it",
        setup ===
            "480:Global MIDI Param system:gs,480:Global MIDI Param volume:0.5",
        setup
    );

    // Files from the disk end with an End of Track
    const read = newFile([0]);
    read.tracks[0].pushEvents(...lastEvents());
    read.flush();
    const saved = BasicMIDI.fromArrayBuffer(read.writeMIDI());
    const warnings = warningsOf(() => {
        saved.modify([at(700, masterVolume(0.5))]);
    });
    const savedVolume = setupWith(saved, "Global MIDI Param volume");
    check(
        "59. a change at the last System Exclusive goes before the End of Track",
        savedVolume === "700:Global MIDI Param volume:0.5" &&
            warnings.length === 0,
        `${savedVolume}, ${warnings.join(" | ")}`
    );
}

// 60. A global change before the song's first note, with the first reset only after some notes
{
    const midi = newFile([480, 1200]);
    midi.tracks[0].deleteEvent(
        midi.tracks[0].events.findIndex(
            (e) => e.statusByte === MIDIMessageTypes.systemExclusive
        )
    );
    midi.tracks[0].pushEvents(MIDIUtils.reset(960, "gs"));
    midi.flush();
    midi.modify([at(240, masterVolume(0.5))]);
    const entries = setupWith(midi, "Global MIDI Param volume");
    check(
        "60. a global change before the first note doesn't wait for a reset after it",
        entries ===
            "240:Global MIDI Param volume:0.5,960:Global MIDI Param volume:0.5",
        entries
    );
}

// 62. Random pan off for a part without random pan
{
    const midi = newFile([0, 960]);
    midi.controllerChange(0, 1, 0, MIDIControllers.pan, 30);
    midi.flush();
    midi.modify([at(600, channel({ midiParams: { randomPan: false } }))]);
    const pan =
        playTo(midi, 1000).midiChannels[0].midiControllers[
            MIDIControllers.pan
        ] >> 7;
    check(
        "62. random pan off leaves the pan of a part without random pan",
        pan === 30,
        String(pan)
    );
}

// 64. A locked drum map with a locked drum patch. The SC-88Pro puts the part back to the first drum kit at every drum map
// Message, also at one with the same map, so none may come after the patch (verified on 88emu)
{
    const map = (value: number): ChannelModification => ({
        midiParams: { drumMap: value }
    });
    const cases: [string, ChannelModification[], string][] = [
        [
            "locked together",
            [{ patch: drumPatch(8), ...map(2) }],
            "0:map 2,0:program 8"
        ],
        [
            "locked together, the first map",
            [{ patch: drumPatch(8), ...map(1) }],
            "0:map 1,0:program 8"
        ],
        [
            "the map later",
            [{ patch: drumPatch(8) }, map(2)],
            "0:map 1,0:program 8,480:map 2,480:program 8"
        ],
        [
            "the patch later",
            [map(2), { patch: drumPatch(16) }],
            "0:map 2,480:program 16"
        ]
    ];
    for (const [name, changes, wanted] of cases) {
        const midi = newFile([0, 960]);
        midi.flush();
        midi.modify(changes.map((c, i) => at(i * 480, channel(c))));
        const written = new Array<string>();
        midi.iterate((e) => {
            if ((e.statusByte & 0xf0) === MIDIMessageTypes.programChange)
                written.push(`${e.ticks}:program ${e.data[0]}`);
            if (e.statusByte !== MIDIMessageTypes.systemExclusive) return;
            for (const s of MIDIUtils.analyzeSysEx(e.data))
                if (
                    s.type === "Channel MIDI Param" &&
                    s.parameter === "drumMap"
                )
                    written.push(`${e.ticks}:map ${s.value}`);
        });
        check(
            `64. a locked drum kit stays with its drum map, ${name}`,
            written.join(",") === wanted,
            written.join(",")
        );
    }
    // The drum parameters go after the patch, which resets them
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
                ((e.statusByte & 0xf0) === MIDIMessageTypes.programChange ||
                    isCC(e, MIDIControllers.dataEntryMSB))
        )
        .map((e) => e.data.at(-1))
        .join(",");
    check(
        "64. a new drum map writes the drum locks again after the patch",
        order === "8,20",
        order
    );
}

// 66. A part's change after the last voice message is not heard, and it would make the song longer
{
    const lengthOf = (midi: BasicMIDI) =>
        [midi.lastVoiceEventTick, midi.loop.end, midi.duration].join("/");
    const lateEvents: [string, MIDIMessage[]][] = [
        [
            "an End of Track",
            [
                new MIDIMessage(
                    9600,
                    MIDIMessageTypes.endOfTrack,
                    new IndexedByteArray(0)
                )
            ]
        ],
        [
            "a System Exclusive",
            MIDIUtils.fromAnalyzedMessage(
                { type: "Global MIDI Param", parameter: "volume", value: 1 },
                { ticks: 9600, preferredSystem: "gs" }
            )
        ]
    ];
    for (const [name, events] of lateEvents) {
        const midi = newFile([0, 960]);
        midi.tracks[1].pushEvents(...events);
        midi.flush();
        const before = lengthOf(midi);
        midi.modify([at(0, volume(50)), at(4800, volume(20))]);
        check(
            `66. a change between the last note and ${name} keeps the song's length`,
            lengthOf(midi) === before && valuesOf(midi) === "0:50",
            `${before} before, ${lengthOf(midi)} after, CC 7: ${valuesOf(midi)}`
        );
    }
}

// 67. A wrong global value throws before the file is changed, like a wrong lock of a channel
{
    const wrong: [string, number, ModifyMIDIOptions][] = [
        ["key shift", 480, { midiParams: { keyShift: 100 } }],
        ["fine tune", 480, channel({ midiParams: { fineTune: 200 } })],
        [
            "User Drum Set level",
            480,
            {
                userDrumParams: new Map([[0, new Map([[38, { level: 300 }]])]])
            }
        ],
        ["effect value", 480, { gsReverbParams: { ...reverb, time: 300 } }],
        [
            "key shift after the last event",
            99_999,
            { midiParams: { keyShift: 100 } }
        ]
    ];
    for (const [name, ticks, change] of wrong) {
        const midi = newFile([0, 960]);
        midi.flush();
        const before = Buffer.from(midi.writeMIDI()).toString("hex");
        const error = errorOf(() => {
            midi.modify([at(0, channel({ keyShift: 2 })), at(ticks, change)]);
        });
        check(
            `67. a wrong ${name} throws and leaves the file alone`,
            error !== "" &&
                Buffer.from(midi.writeMIDI()).toString("hex") === before,
            error
        );
    }
}

// 69. The file's fine tune of exactly -100 cents, while a lock waits for a place on a shared channel.
// XG has no part message for a fine tune
{
    const midi = newFile([], "xg");
    midi.tracks[0].pushEvents(partOneOn(0, 0, "xg"));
    midi.registeredParameter(0, 1, 0, 1, 0);
    for (const ticks of [100, 960]) {
        midi.noteOn(ticks, 1, 0, 60, 100);
        midi.noteOff(ticks + 60, 1, 0, 60);
    }
    midi.flush();
    midi.modify([at(480, channel({ midiParams: { fineTune: 50 } }))]);
    check(
        "69. a fine tune that waits for a place doesn't move the notes",
        keysOf(midi) === "100:60,960:60/160:60,1020:60" &&
            tuningAt(midi, 1000) === "-100/0",
        `${keysOf(midi)}, ${tuningAt(midi, 1000)}`
    );
}

// 71. A GS drum map puts the part back to the first drum kit, so the kit it plays goes in again after it
{
    const map = (value: number) =>
        channel({ midiParams: { drumMap: value } }, 9);
    const kitFile = () => {
        const midi = newFile([]);
        midi.programChange(0, 1, 9, 8);
        for (const ticks of [0, 960]) {
            midi.noteOn(ticks, 1, 9, 38, 100);
            midi.noteOff(ticks + 60, 1, 9, 38);
        }
        midi.flush();
        return midi;
    };
    const cases: [
        string,
        { ticks: number; change: ModifyMIDIOptions }[],
        string
    ][] = [
        ["from the start", [at(0, map(2))], "0:8,0:map,0:8"],
        ["in the middle", [at(480, map(2))], "0:8,480:map,480:8"],
        ["the map it has already", [at(480, map(1))], "0:8"],
        [
            "with a drum level",
            [
                at(
                    0,
                    channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9)
                ),
                at(480, map(2))
            ],
            "0:8,0:level 20,480:map,480:8,480:level 20"
        ]
    ];
    for (const [name, modifications, wanted] of cases) {
        const midi = kitFile();
        midi.modify(modifications);
        const written = midi.tracks[1].events
            .filter(
                (e) =>
                    (e.statusByte & 0xf0) === MIDIMessageTypes.programChange ||
                    e.statusByte === MIDIMessageTypes.systemExclusive ||
                    isCC(e, MIDIControllers.dataEntryMSB)
            )
            .map((e) => {
                if (e.statusByte === MIDIMessageTypes.systemExclusive)
                    return `${e.ticks}:map`;
                return isCC(e, MIDIControllers.dataEntryMSB)
                    ? `${e.ticks}:level ${e.data[1]}`
                    : `${e.ticks}:${e.data[0]}`;
            })
            .join(",");
        check(
            `71. a drum map without a locked patch keeps the drum kit, ${name}`,
            written === wanted,
            written
        );
    }
}

// 72. Part 1 of a file that turns it into a drum part on map 2 with kit 8
{
    const played = (ticks: number, change: ChannelModification) => {
        const midi = newFile([]);
        midi.tracks[1].pushEvents(
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    part: 0,
                    parameter: "drumMap",
                    value: 2
                },
                { ticks: 0, port: 0, preferredSystem: "gs" }
            )
        );
        midi.programChange(0, 1, 0, 8);
        for (const noteTicks of [10, 960]) {
            midi.noteOn(noteTicks, 1, 0, 38, 100);
            midi.noteOff(noteTicks + 60, 1, 0, 38);
        }
        midi.flush();
        midi.modify([at(ticks, channel(change))]);
        const { midiParameters, patch } = playTo(midi, 1000).midiChannels[0];
        return `map ${midiParameters.drumMap}, kit ${patch.program}`;
    };
    const patched = played(480, { patch: drumPatch(16) });
    check(
        "72. a drum patch in the middle of the song leaves the part on its drum map",
        patched === "map 2, kit 16",
        patched
    );
    for (const ticks of [0, 480]) {
        const mapped = played(ticks, { midiParams: { drumMap: 1 } });
        check(
            `72. a drum map at tick ${ticks} keeps the drum kit of a part that the file turns into a drum part`,
            mapped === "map 1, kit 8",
            mapped
        );
    }
}

// 73. A bank select that no program change has used yet, when a drum map writes the drum kit again
{
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 16);
    midi.controllerChange(500, 1, 9, MIDIControllers.bankSelectLSB, 3);
    midi.programChange(700, 1, 9, 24);
    for (const ticks of [0, 960]) {
        midi.noteOn(ticks, 1, 9, 38, 100);
        midi.noteOff(ticks + 60, 1, 9, 38);
    }
    midi.flush();
    midi.modify([at(600, channel({ midiParams: { drumMap: 2 } }, 9))]);
    let bankLSB = 0;
    const kits = new Array<string>();
    const { events } = midi.tracks[1];
    for (const e of events) {
        // The drum map puts the bank back too
        if (e.statusByte === MIDIMessageTypes.systemExclusive) bankLSB = 0;
        if (isCC(e, MIDIControllers.bankSelectLSB)) bankLSB = e.data[1];
        if ((e.statusByte & 0xf0) === MIDIMessageTypes.programChange)
            kits.push(`${e.ticks}:${bankLSB}:${e.data[0]}`);
    }
    check(
        "73. a drum map keeps the kit's own bank and the bank select for the next program change",
        kits.join(",") === "0:0:16,600:0:16,700:3:24",
        kits.join(",")
    );
}

// 74. The synthesizer reads a User Drum Set at a program change, and a locked patch leaves none in the file
{
    const drumSetLevel = (program: number, bankLSB: number) => {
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
                userDrumParams: new Map([[0, new Map([[38, { level: 20 }]])]])
            })
        ]);
        const order = new Array<string>();
        midi.iterate((e) => {
            if (e.ticks !== 480) return;
            if (e.statusByte === MIDIMessageTypes.systemExclusive)
                for (const { type } of MIDIUtils.analyzeSysEx(e.data))
                    order.push(type === "User Drum Setup" ? "set" : "map");
            if ((e.statusByte & 0xf0) === MIDIMessageTypes.programChange)
                order.push(`program ${e.data[0]}`);
            if (isCC(e, MIDIControllers.dataEntryMSB))
                order.push(`level ${e.data[1]}`);
        });
        return order.join(",");
    };
    // The first User Drum Set is program 64. Bank LSB 1 is the SC-55 map, which has none
    const cases: [string, number, number, string][] = [
        ["the changed set", 64, 0, "set,program 64,level 30"],
        ["the other set", 65, 0, "set"],
        ["the SC-55 map", 64, 1, "set"]
    ];
    for (const [name, program, bankLSB, wanted] of cases)
        check(
            `74. a User Drum Set change with a patch locked to ${name}`,
            drumSetLevel(program, bankLSB) === wanted,
            drumSetLevel(program, bankLSB)
        );

    // A change that no message carries, and XG, which has no User Drum Sets
    for (const [name, system, value] of [
        ["a fine pitch", "gs", { pitchFine: 4 }],
        ["a level in XG", "xg", { level: 20 }]
    ] as const) {
        const midi = newFile([0, 960], system);
        midi.modify([
            at(0, channel({ patch: drumPatch(64) }, 0)),
            at(480, {
                userDrumParams: new Map([[0, new Map([[38, value]])]])
            })
        ]);
        const programs = midi.tracks[1].events.filter(
            (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.programChange
        ).length;
        check(
            `74. a User Drum Set change that isn't heard doesn't write the patch again, ${name}`,
            programs === 1,
            `${programs} program changes`
        );
    }
}

// 75. A drum pitch step counts as a semitone on every map, also when the file selects the SC-55 map
for (const [name, system, bankLSB] of [
    ["GS", "gs", 0],
    ["the SC-55 map of the file", "gs", 1],
    ["XG", "xg", 0]
] as const)
    for (const ticks of [0, 480]) {
        const midi = newFile([], system);
        midi.controllerChange(0, 1, 9, MIDIControllers.bankSelectLSB, bankLSB);
        midi.programChange(0, 1, 9, 8);
        for (const noteTicks of [10, 960]) {
            midi.noteOn(noteTicks, 1, 9, 38, 100);
            midi.noteOff(noteTicks + 60, 1, 9, 38);
        }
        midi.flush();
        midi.modify([
            at(
                ticks,
                channel({ drumParams: new Map([[38, { pitchCoarse: 4 }]]) }, 9)
            )
        ]);
        const written = valuesOf(midi, MIDIControllers.dataEntryMSB);
        check(
            `75. a drum pitch of 4 at tick ${ticks} is 4 steps on ${name}`,
            written === `${ticks === 0 ? 10 : 480}:68`,
            written
        );
    }

/**
 * A parameter message of one part.
 */
const partParam = (
    ticks: number,
    part: number,
    parameter: "drumMap" | "keyShift" | "rxChannel" | "toneMap0",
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
 * The kit or program of a part at a tick.
 */
const kitAt = (midi: BasicMIDI, part: number, ticks: number) => {
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        if (e.ticks <= ticks) tracker.process(e, trackNum);
    });
    const { drumMap, patch, programBankLSB } = tracker.parts[part];
    return `map ${drumMap}, program ${patch.program}, LSB ${programBankLSB}`;
};

// 76. A locked drum map of a part that shares its channel, with a kit of another bank LSB
for (const ticks of [0, 480]) {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 8);
    midi.tracks[1].pushEvents(...partParam(0, 10, "drumMap", 2));
    midi.controllerChange(0, 1, 10, MIDIControllers.bankSelectLSB, 3);
    midi.programChange(0, 1, 10, 24);
    midi.tracks[1].pushEvents(...partParam(2, 10, "rxChannel", 9));
    addNotes(midi, 9, [10, 960]);
    const warnings = warningsOf(() => {
        midi.modify([at(ticks, channel({ midiParams: { drumMap: 1 } }, 10))]);
    });
    const [first, second] = [9, 10].map((part) => kitAt(midi, part, 1000));
    check(
        `76. a drum map at tick ${ticks} keeps the part's kit and leaves the other part alone`,
        first === "map 1, program 8, LSB 0" &&
            second === "map 1, program 24, LSB 3" &&
            warnings.length === 0,
        `${first}, second part ${second}, warnings: ${warnings.join(" | ")}`
    );
}

// 77. A cleared patch next to a locked drum map
for (const ticks of [0, 480]) {
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 24);
    for (const noteTicks of [10, 960]) {
        midi.noteOn(noteTicks, 1, 9, 38, 100);
        midi.noteOff(noteTicks + 60, 1, 9, 38);
    }
    midi.flush();
    midi.modify([
        at(0, channel({ patch: "clear" }, 9)),
        at(ticks, channel({ midiParams: { drumMap: 2 } }, 9))
    ]);
    const programs = midi.tracks[1].events.filter(
        (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.programChange
    ).length;
    check(
        `77. a drum map at tick ${ticks} doesn't bring back a cleared kit`,
        programs === 0,
        `${programs} program changes`
    );
}

// 78. The file's TONE MAP-0 NUMBER picks the map of bank LSB 0, a locked patch has its own bank
for (const ticks of [0, 480]) {
    const midi = newFile([]);
    midi.tracks[1].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 0,
                parameter: "toneMap0",
                value: 1
            },
            { ticks: 0, port: 0, preferredSystem: "gs" }
        )
    );
    midi.programChange(0, 1, 0, 5);
    for (const noteTicks of [10, 960]) {
        midi.noteOn(noteTicks, 1, 0, 60, 100);
        midi.noteOff(noteTicks + 60, 1, 0, 60);
    }
    midi.flush();
    midi.modify([
        at(ticks, channel({ patch: { ...drumPatch(48), isGMGSDrum: false } }))
    ]);
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        tracker.process(e, trackNum);
    });
    const { patch, activeToneMap } = tracker.parts[0];
    check(
        `78. a melodic patch at tick ${ticks} plays from its own map`,
        patch.program === 48 && activeToneMap === 0,
        `program ${patch.program}, map ${activeToneMap}`
    );
}

// 79. A locked kit stays on the drum map that the file gives the part, also after a reset
for (const system of ["gs", "xg"] as const)
    for (const ticks of [0, 480]) {
        const midi = newFile([], system);
        for (const start of [0, 900]) {
            if (start > 0)
                midi.tracks[1].pushEvents(MIDIUtils.reset(start, system));
            midi.tracks[1].pushEvents(
                ...partParam(start, 10, "drumMap", 2, system)
            );
            midi.programChange(start, 1, 10, 8);
            addNotes(midi, 10, [start + 10, start + 600]);
        }
        midi.modify([at(ticks, channel({ patch: drumPatch(16) }, 10))]);
        const kits = [610, 910, 1500].map((t) => kitAt(midi, 10, t));
        check(
            `79. a kit at tick ${ticks} stays on the file's drum map in ${system.toUpperCase()}`,
            kits.every((k) => k === "map 2, program 16, LSB 0"),
            kits.join(" | ")
        );
    }

// 80. A locked patch decides if the part plays drums, a locked drum map only picks which map
for (const system of ["gs", "xg"] as const) {
    const kitPlay = system === "gs" ? "map 2, program 8" : "map 4, program 8";
    const drumMap = system === "gs" ? 2 : 4;
    const strings = { ...drumPatch(48), isGMGSDrum: false };
    const later = newFile([], system);
    addNotes(later, 10, [10, 960]);
    later.modify([
        at(0, channel({ patch: drumPatch(8), midiParams: { drumMap } }, 10)),
        at(480, channel({ patch: strings }, 10))
    ]);
    const atOnce = newFile([], system);
    addNotes(atOnce, 10, [10, 960]);
    atOnce.modify([
        at(0, channel({ patch: strings, midiParams: { drumMap } }, 10))
    ]);
    const kits = [
        kitAt(later, 10, 20),
        kitAt(later, 10, 1000),
        kitAt(atOnce, 10, 1000)
    ];
    check(
        `80. strings win over a locked drum map in ${system.toUpperCase()}`,
        kits[0] === `${kitPlay}, LSB 0` &&
            kits[1] === "map 0, program 48, LSB 0" &&
            kits[2] === kits[1],
        kits.join(" | ")
    );
}

// 81. A patch of the SC-55 map (bank LSB 1) for a part that shares its channel
for (const ticks of [0, 480]) {
    const midi = newFile([]);
    midi.tracks[1].pushEvents(...partParam(0, 1, "rxChannel", 0));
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
    check(
        `81. a patch with bank LSB 1 at tick ${ticks} reaches only its part`,
        first === "map 0, program 5, LSB 0" &&
            second === "map 0, program 48, LSB 1" &&
            warnings.length === 0,
        `${first}, second part ${second}, warnings: ${warnings.join(" | ")}`
    );
}

// 82. A locked bank select stays when a drum map puts the bank back to 0
{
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
    const kits = [710, 1000].map((t) => kitAt(midi, 9, t));
    check(
        "82. a drum map keeps the locked bank select",
        kits[0] === "map 2, program 8, LSB 2" &&
            kits[1] === "map 2, program 16, LSB 2",
        kits.join(" | ")
    );
}

// 83. A drum map message of the file puts the part back to the first kit, also when a locked map removes it
{
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 8);
    midi.tracks[1].pushEvents(...partParam(500, 9, "drumMap", 2));
    addNotes(midi, 9, [10, 960]);
    midi.modify([at(0, channel({ midiParams: { drumMap: 1 } }, 9))]);
    const kits = [20, 1000].map((t) => kitAt(midi, 9, t));
    check(
        "83. a removed drum map message still changes the kit",
        kits[0] === "map 1, program 8, LSB 0" &&
            kits[1] === "map 1, program 0, LSB 0",
        kits.join(" | ")
    );
}

// 84. Damaged files hold values above 127
const damaged = [
    [
        "bank select",
        (e: MIDIMessage) =>
            (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
    ],
    [
        "program change",
        (e: MIDIMessage) =>
            (e.statusByte & 0xf0) === MIDIMessageTypes.programChange
    ],
    [
        "pan",
        (e: MIDIMessage) =>
            (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
            e.data[0] === MIDIControllers.pan
    ]
] as const;
for (const [name, damage] of damaged) {
    const midi = newFile([]);
    midi.controllerChange(0, 1, 9, MIDIControllers.bankSelect, 1);
    midi.controllerChange(0, 1, 9, MIDIControllers.pan, 1);
    midi.programChange(0, 1, 9, 8);
    addNotes(midi, 9, [10, 960]);
    const { events } = midi.tracks[1];
    for (const e of events) if (damage(e)) e.data[e.data.length - 1] = 0xff;
    const error = errorOf(() => {
        midi.modify([
            at(
                480,
                channel({ midiParams: { drumMap: 2, randomPan: false } }, 9)
            )
        ]);
    });
    check(`84. a damaged ${name} doesn't stop the edit`, error === "", error);
}

// 85. A lock that waits for a place when a reset comes
{
    const midi = newFile([]);
    midi.tracks[1].pushEvents(...partParam(0, 10, "rxChannel", 9));
    addNotes(midi, 9, [10, 700]);
    midi.tracks[1].pushEvents(MIDIUtils.reset(900, "gs"));
    midi.flush();
    const warnings = warningsOf(() => {
        midi.modify([
            at(480, channel({ drumParams: new Map([[38, { level: 20 }]]) }, 9))
        ]);
    });
    check(
        "85. a lock that never found a place before a reset warns",
        warnings.length === 1 && warnings[0].includes("reset at tick 900"),
        warnings.join(" | ")
    );
}

// 86. The first kit needs no program change after a drum map
{
    const midi = newFile([]);
    midi.programChange(0, 1, 9, 0);
    addNotes(midi, 9, [10, 960]);
    midi.modify([at(0, channel({ midiParams: { drumMap: 2 } }, 9))]);
    const voices = midi.tracks[1].events.filter((e) =>
        [
            MIDIMessageTypes.programChange,
            MIDIMessageTypes.controllerChange
        ].includes((e.statusByte & 0xf0) as never)
    ).length;
    check(
        "86. a drum map on the first kit writes only the map",
        voices === 1 && kitAt(midi, 9, 1000) === "map 2, program 0, LSB 0",
        `${voices} program and controller changes, ${kitAt(midi, 9, 1000)}`
    );
}

// 87. XG: the file's part mode turned the part into a drum part, the locked map removes that message
for (const ticks of [0, 480]) {
    const midi = newFile([], "xg");
    midi.tracks[1].pushEvents(...partParam(0, 10, "drumMap", 3, "xg"));
    midi.programChange(1, 1, 10, 8);
    addNotes(midi, 10, [10, 960]);
    midi.modify([at(ticks, channel({ midiParams: { drumMap: 2 } }, 10))]);
    check(
        `87. an XG drum map at tick ${ticks} keeps the kit`,
        kitAt(midi, 10, 1000) === "map 2, program 8, LSB 0",
        kitAt(midi, 10, 1000)
    );
}

// 88. A program change before the first note doesn't bring a locked drum map forward, all locks go in at that note
{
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
    check(
        "88. a locked drum map goes in at the first note",
        maps.join(",") === "480" &&
            kitAt(midi, 9, 1000) === "map 2, program 8, LSB 0",
        `map changes at ${maps.join(",")}, ${kitAt(midi, 9, 1000)}`
    );
}

// 89. A bank select lock in the middle of the song waits for the part's next program change, also with a locked drum map.
// The program change of another channel doesn't change the kit
{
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
    const before = kitAt(midi, 9, 1000);
    const after = kitAt(midi, 9, 1500);
    check(
        "89. a later bank select lock doesn't change the kit before the next program change",
        before === "map 2, program 8, LSB 0" &&
            after === "map 2, program 16, LSB 3",
        `${before}, then ${after}`
    );
}

// 90. A part that receives another part's channel has its own key shift in the file, but nothing plays before the reset.
// The key shift waits for a note, that is nothing to warn about
{
    const midi = newFile([]);
    midi.tracks[1].pushEvents(...partParam(0, 1, "rxChannel", 0));
    midi.tracks[1].pushEvents(...partParam(10, 1, "keyShift", 2));
    midi.tracks[1].pushEvents(MIDIUtils.reset(480, "gs"));
    addNotes(midi, 0, [960]);
    const warnings = warningsOf(() =>
        midi.modify([at(0, channel({ keyShift: 3 }))])
    );
    check(
        "90. no warning for a part that played nothing before a reset",
        warnings.length === 0,
        warnings.join(" | ")
    );
}

// 91. XG: a locked drum map on a melodic part. The file's melodic bank doesn't come back,
// Its next program change would play a melodic voice with it
{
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
    check(
        "91. XG: a melodic part with a locked drum map keeps playing drums",
        banks.join(",") === "127,127",
        `bank MSB at the notes: ${banks.join(",")}`
    );
}

// 92. A cleared patch deletes the file's bank selects, a locked drum map doesn't bring them back
{
    const midi = newFile([]);
    midi.controllerChange(0, 1, 9, MIDIControllers.bankSelectLSB, 3);
    midi.programChange(0, 1, 9, 8);
    addNotes(midi, 9, [10, 960]);
    midi.modify([
        at(0, channel({ patch: "clear", midiParams: { drumMap: 2 } }, 9))
    ]);
    const banks = midi.tracks[1].events.filter(
        (e) =>
            (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
            (e.data[0] === MIDIControllers.bankSelect ||
                e.data[0] === MIDIControllers.bankSelectLSB)
    ).length;
    check(
        "92. a locked drum map next to a cleared patch writes no bank selects",
        banks === 0 && kitAt(midi, 9, 1000) === "map 2, program 0, LSB 0",
        `${banks} bank selects, ${kitAt(midi, 9, 1000)}`
    );
}

// 93. Random pan off after a locked random pan: the edit deleted the file's pans in between, the part gets the one the
// File has by then. With a cleared pan it has none
for (const [name, clear, wanted] of [
    ["", false, 100],
    [" with a cleared pan", true, 64]
] as const) {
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
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        tracker.process(e, trackNum);
    });
    const pan = tracker.parts[0].controllers[MIDIControllers.pan] >> 7;
    check(
        `93. random pan off brings back the file's pan${name}`,
        pan === wanted &&
            !playTo(midi, 600).midiChannels[0].midiParameters.randomPan,
        `pan ${pan}`
    );
}

// 94. A program change or drum map as System Exclusive after the last note: the drum locks don't go in again after it,
// They would make the song longer
for (const [name, late] of [
    [
        "tone number",
        [MIDIMessage.systemExclusive(9600, MIDIUtils.gsToneNumber(9, 0, 0, 8))]
    ],
    ["drum map", partParam(9600, 9, "drumMap", 2)]
] as const) {
    const midi = newFile([]);
    addNotes(midi, 9, [10, 480]);
    midi.tracks[1].pushEvents(...late);
    midi.flush();
    const length = midi.lastVoiceEventTick;
    midi.modify([
        at(0, channel({ drumParams: new Map([[38, { level: 50 }]]) }, 9))
    ]);
    check(
        `94. a ${name} after the last note doesn't make the song longer`,
        midi.lastVoiceEventTick === length,
        `${length} to ${midi.lastVoiceEventTick}`
    );
}

// 96. A note off or a poly pressure for a key that didn't play yet moves with the notes.
// Otherwise the note off would end another note that moved onto its pitch
{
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
    check(
        "96. a note off for a key that never played moves with the notes",
        keysOf(midi) === "100:60/200:58,300:60" && pressure?.data[0] === 62,
        `${keysOf(midi)}, pressure for ${pressure?.data[0]}`
    );
}

// 97. A drum part ignores its fine tune, so the whole semitones don't move its notes to other drums
{
    const tunes: [string, ChannelModification, string][] = [
        ["locked", { midiParams: { fineTune: 250 } }, "0:38,960:38"],
        ["relative", { fineTune: 250 }, "0:38,960:38"],
        [
            "relative, with a relative key shift",
            { fineTune: 250, keyShift: 1 },
            "0:39,960:39"
        ]
    ];
    for (const [name, change, wanted] of tunes) {
        const midi = newFile([]);
        addNotes(midi, 9, [0, 960]);
        midi.flush();
        midi.modify([at(0, channel(change, 9))]);
        const keys = keysOf(midi).split("/", 1)[0];
        check(
            `97. a fine tune doesn't move the notes of a drum part, ${name}`,
            keys === wanted,
            keys
        );
    }
    // The file turns it into a melodic part
    const midi = newFile([]);
    addNotes(midi, 9, [0, 960]);
    midi.tracks[1].pushEvents(...partParam(480, 9, "drumMap", 0));
    midi.flush();
    midi.modify([at(0, channel({ midiParams: { fineTune: 250 } }, 9))]);
    check(
        "97. the notes move once the part is melodic",
        keysOf(midi).startsWith("0:38,960:40/") &&
            tuningAt(midi, 1000, 9) === "50/0",
        `${keysOf(midi)}, ${tuningAt(midi, 1000, 9)}`
    );
}

// 98. A melodic part and a drum part on one channel, the drum part leads: the notes stay and the melodic part gets its
// Semitones as a key shift
{
    const midi = newFile([]);
    midi.tracks[0].pushEvents(partOneOn(9, 0, "gs"));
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
    check(
        "98. a melodic part on a drum part's channel gets the semitones as its key shift",
        keysOf(midi).startsWith("10:38,960:38/") &&
            tuningAt(midi, 1000, 1) === "0/2",
        `${keysOf(midi)}, part 1: ${tuningAt(midi, 1000, 1)}`
    );
}

// 99. XG selects a drum kit with the bank, so a drum patch works the same with bank 127 as with the GS drum flag
for (const part of [3, 9]) {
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
            bytes: Buffer.from(midi.writeMIDI()).toString("hex"),
            maps: played.map((p) => p.midiParameters.drumMap).join("/"),
            levels: played.map((p) => p.drumParams[40].level).join("/")
        };
    });
    check(
        `99. XG part ${part}: a drum patch with bank 127 keeps the locked drum map and the drum locks`,
        bank.maps === "3/2" &&
            bank.levels === flag.levels &&
            bank.bytes === flag.bytes,
        `maps ${bank.maps} and levels ${bank.levels}, with the flag ${flag.maps} and ${flag.levels}`
    );
}

// 100. XG: a part with a drum map that plays a melodic bank is a melodic part, its fine tune moves the notes
for (const [bank, fineTune, wanted] of [
    [0, 100, 39],
    [0, -250, 36],
    [126, 100, 38],
    [127, 100, 38]
]) {
    const midi = newFile([], "xg");
    midi.tracks[1].pushEvents(...partParam(1, 1, "drumMap", 2, "xg"));
    midi.controllerChange(5, 1, 1, MIDIControllers.bankSelect, bank);
    midi.programChange(5, 1, 1, 0);
    addNotes(midi, 1, [10, 960]);
    midi.modify([at(0, channel({ fineTune }, 1))]);
    check(
        `100. XG part on drum map 2 with bank ${bank} and a fine tune of ${fineTune} plays key ${wanted}`,
        keysOf(midi).startsWith(`10:${wanted},960:${wanted}/`),
        keysOf(midi)
    );
}

/**
 * The bank LSB and the tone map part 0 looks its preset up with at a tick.
 */
const toneMapAt = (midi: BasicMIDI, ticks: number) => {
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        if (e.ticks <= ticks) tracker.process(e, trackNum);
    });
    const { programBankLSB, activeToneMap, toneMap0 } = tracker.parts[0];
    return `LSB ${programBankLSB}, map ${activeToneMap}, next ${toneMap0}`;
};

// 101. A locked bank LSB of 0 plays bank LSB 0 and not the file's TONE MAP-0 NUMBER, like in the synthesizer
for (const ticks of [0, 480]) {
    const midi = newFile([]);
    midi.tracks[1].pushEvents(...partParam(1, 0, "toneMap0", 1));
    midi.programChange(5, 1, 0, 16);
    midi.programChange(600, 1, 0, 17);
    midi.tracks[1].pushEvents(...partParam(700, 0, "toneMap0", 2));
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
    const maps = [10, 650, 960].map((t) => toneMapAt(midi, t));
    check(
        `101. bank LSB 0 locked from tick ${ticks} wins over the file's tone map`,
        maps[1] === "LSB 0, map 0, next 0" &&
            maps[2] === "LSB 0, map 0, next 0" &&
            maps[0] === (ticks === 0 ? maps[1] : "LSB 0, map 1, next 1"),
        maps.join(" | ")
    );
}

// 101b. A locked drum map alone: the part gets the tone map that the file has in effect, and the received one that waits
// For the next program change stays
{
    const midi = newFile([]);
    midi.programChange(5, 1, 0, 5);
    midi.tracks[1].pushEvents(...partParam(300, 0, "toneMap0", 3));
    addNotes(midi, 0, [10, 960]);
    midi.modify([
        at(0, channel({ midiParams: { drumMap: 1 } })),
        at(450, channel({ midiParams: { drumMap: 0 } }))
    ]);
    check(
        "101b. a part that is melodic again plays the tone map its program change had",
        toneMapAt(midi, 960) === "LSB 0, map 0, next 3" &&
            kitAt(midi, 0, 960) === "map 0, program 5, LSB 0",
        `${toneMapAt(midi, 960)}, ${kitAt(midi, 0, 960)}`
    );
}

// 101c. The same when the tone map was in effect already, and when the options delete it
for (const isCleared of [false, true]) {
    const midi = newFile([]);
    midi.tracks[1].pushEvents(...partParam(1, 0, "toneMap0", 3));
    midi.programChange(5, 1, 0, 5);
    midi.tracks[1].pushEvents(...partParam(300, 0, "toneMap0", 0));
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
    check(
        `101c. the part gets the file's tone map${isCleared ? " only when it isn't cleared" : ""}`,
        toneMapAt(midi, 960) === wanted &&
            kitAt(midi, 0, 960) === "map 0, program 5, LSB 0",
        `${toneMapAt(midi, 960)}, ${kitAt(midi, 0, 960)}`
    );
}

// 102. A cleared bank select with a locked drum map: the part keeps the bank it has without any bank select
for (const [system, part, drumMap, wanted] of [
    ["gm2", 9, 1, 120],
    ["gm2", 0, 0, 121],
    ["xg", 1, 2, 127],
    ["xg", 0, 0, 0],
    ["gs", 9, 1, 0]
] as const) {
    const midi = new MIDIBuilder({ name: "timed", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, system));
    if (part === 1)
        midi.tracks[1].pushEvents(
            ...partParam(1, part, "drumMap", drumMap, "xg")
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
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        tracker.process(e, trackNum);
    });
    const { programBankMSB } = tracker.parts[part];
    check(
        `102. ${system} part ${part} plays bank ${wanted} with a cleared bank select`,
        programBankMSB === wanted,
        `bank ${programBankMSB}`
    );
}

// 103. A value of 0 for CC 2 or CC 4 that the edit writes is not a Touhou loop point when the channel has other values too
for (const cc of [
    MIDIControllers.breathController,
    MIDIControllers.footController
]) {
    const midi = newFile([0, 480, 1440, 3840]);
    midi.flush();
    const before = JSON.stringify(midi.loop);
    midi.modify([
        at(0, channel({ controllers: new Map([[cc, 100]]) })),
        at(960, channel({ controllers: new Map([[cc, 0]]) }))
    ]);
    check(
        `103. CC ${cc} = 0 in the middle of the song keeps the loop`,
        JSON.stringify(midi.loop) === before,
        `${before} became ${JSON.stringify(midi.loop)}`
    );
}
{
    const midi = newFile([0, 480, 1440, 3840]);
    // Channel 0 marks the loop, channel 1 uses CC 4 as a controller
    midi.controllerChange(480, 1, 0, MIDIControllers.breathController, 0);
    midi.controllerChange(1000, 1, 1, MIDIControllers.footController, 90);
    midi.controllerChange(1200, 1, 1, MIDIControllers.footController, 0);
    midi.controllerChange(1440, 1, 0, MIDIControllers.footController, 0);
    midi.flush();
    check(
        "103b. the Touhou loop points of a channel that has no other values are still found",
        midi.loop.start === 480 &&
            midi.loop.end === 1440 &&
            midi.loop.type === "soft",
        JSON.stringify(midi.loop)
    );
}

/**
 * A sound bank with one drum kit. The synthesizer resets the drum values and reads the User Drum Sets only when a
 * program change finds a preset.
 */
function drumBank() {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const instrument = new BasicInstrument();
    instrument.createZone(sample);
    bank.addInstruments([instrument]);
    const preset = new BasicPreset(bank);
    preset.isGMGSDrum = true;
    preset.createZone(instrument);
    bank.addPresets([preset]);
    bank.flush();
    return bank;
}

// 104. A User Drum Set change waits for the part's next program change. When the patch gets locked before that one,
// The locked patch goes in for it, although the part has the same kit already
for (const isPlayedBefore of [true, false]) {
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
    const { level } = playTo(midi, 300, drumBank()).midiChannels[9]
        .drumParams[38];
    const programs = midi.tracks[1].events
        .filter((e) => (e.statusByte & 0xf0) === MIDIMessageTypes.programChange)
        .map((e) => e.ticks)
        .join(",");
    check(
        `104. a later patch lock brings the User Drum Set change${isPlayedBefore ? ", which was read already" : ""}`,
        level === 20 && programs === (isPlayedBefore ? "10,150" : "10,200"),
        `level ${level}, program changes at ${programs}`
    );
}

// 105. A locked random pan waits for a place while a later change turns it off again: the part keeps its locked pan.
// Part 32 is on port C by the track's name, so nothing on the first track can reach it. Part 33 receives its channel
// Too, so the pan has no channel message for it
{
    const midi = new MIDIBuilder({ name: "names", format: 1 });
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
    for (const [i, name] of ["A1 piano", "C1 bass"].entries()) {
        midi.addTrack(name, i * 2);
        const { events } = midi.tracks[i + 1];
        midi.tracks[i + 1].deleteEvent(
            events.findIndex((e) => e.statusByte === MIDIMessageTypes.midiPort)
        );
    }
    midi.tracks[2].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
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
    check(
        "105. a random pan that never went in doesn't take the locked pan away",
        pan === 0 &&
            !part.midiParameters.randomPan &&
            warnings.every((w) => !w.includes("randomPan")),
        `pan ${pan}, warnings: ${warnings.join(" | ")}`
    );
}

// 106. The file changes the drum map of a part with locked drum values on a shared channel. The map message resets the
// Values and nothing can write them again for that part alone, so the part stays on its map
{
    const midi = newFile([]);
    midi.tracks[0].pushEvents(partOneOn(9, 0));
    addNotes(midi, 9, [10, 600]);
    midi.tracks[1].pushEvents(...partParam(1200, 9, "drumMap", 2));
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
            playTo(midi, ticks, drumBank()).midiChannels[9].drumParams[38].level
    );
    check(
        "106. locked drum values on a shared channel stay when the file changes the drum map",
        levels.join(",") === "30,30,30" &&
            warnings.some((w) => w.includes("stays on its drum map")) &&
            warnings.every((w) => !w.includes("ends without")),
        `levels ${levels.join(",")}, warnings: ${warnings.join(" | ")}`
    );
}

// 107. A dump that the edit writes in single messages, then one half of a data entry of the file.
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
    const make = () => {
        const midi = newFile([], system);
        for (const [cc, value] of [[101, 0], [100, 0], ...before])
            midi.controllerChange(60, 1, 0, cc as MIDIController, value);
        // A bend range of 15 semitones. GS: the bytes from the modulation depth to the bend range of part 1 in the
        // Patch dump, as nibbles. XG: the parameters from the cutoff to the bend range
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
        midi.tracks[1].pushEvents(
            MIDIMessage.systemExclusive(160, [
                ...(system === "gs"
                    ? [0x41, 0x10, 0x42, 0x12]
                    : [0x43, 0x00, 0x4c]),
                ...body,
                (128 - (sum % 128)) % 128,
                0xf7
            ])
        );
        midi.controllerChange(170, 1, 0, lone[0] as MIDIController, lone[1]);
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
    check(
        `107. the bend range after a dump: ${name}`,
        inFile === wanted && inEdit === wanted,
        `${inFile} in the file, ${inEdit} after the edit`
    );
}

/**
 * The bank and program a part plays at a tick.
 */
const patchAt = (midi: BasicMIDI, part: number, ticks: number) => {
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        if (e.ticks <= ticks) tracker.process(e, trackNum);
    });
    const { programBankMSB, programBankLSB, patch } = tracker.parts[part];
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

// 108. A locked bank select is there for every program change of the file, also the one before the first note
for (const system of ["gs", "xg"] as const) {
    const midi = newFile([], system);
    midi.controllerChange(5, 1, 0, MIDIControllers.bankSelect, 3);
    midi.programChange(5, 1, 0, 5);
    midi.programChange(600, 1, 0, 6);
    midi.tracks[1].pushEvents(MIDIUtils.reset(1000, system));
    midi.programChange(1010, 1, 0, 7);
    addNotes(midi, 0, [480, 700, 1100]);
    midi.modify([at(0, bankLock(8, 2))]);
    const patches = [480, 700, 1100].map((t) => patchAt(midi, 0, t)).join(", ");
    check(
        `108. ${system}: a bank locked from tick 0 is heard with every program of the file`,
        patches === "8:2:5, 8:2:6, 8:2:7",
        patches
    );
}

// 108b. The program change comes as a GS tone number, which has the file's bank too
{
    const midi = newFile([]);
    midi.tracks[1].pushEvents(
        MIDIMessage.systemExclusive(5, MIDIUtils.gsToneNumber(0, 0, 3, 5))
    );
    addNotes(midi, 0, [480]);
    midi.modify([at(0, bankLock(8, undefined))]);
    check(
        "108b. the locked bank replaces the one of a GS tone number",
        patchAt(midi, 0, 480) === "8:0:5",
        patchAt(midi, 0, 480)
    );
}

// 108c. Only one part of a shared channel locks its bank
{
    const midi = newFile([]);
    midi.tracks[1].pushEvents(partOneOnChannelZero());
    midi.programChange(5, 1, 0, 5);
    addNotes(midi, 0, [480]);
    midi.modify([at(0, bankLock(8, undefined, 1))]);
    const patches = `${patchAt(midi, 0, 480)}, ${patchAt(midi, 1, 480)}`;
    check(
        "108c. the locked bank reaches only its part on a shared channel",
        patches === "0:0:5, 8:0:5",
        patches
    );
}

// 109. A reset selects program 0. The synthesizer does that with the locked bank, so a part without a program change
// Gets one at its first note
for (const [system, part, wanted] of [
    ["gs", 0, "8:0:0"],
    ["xg", 0, "8:0:0"],
    // Channel 10 of XG takes only drum banks, a GS drum part ignores the bank MSB
    ["xg", 9, "127:0:0"],
    ["gs", 9, "8:0:0"]
] as const) {
    const midi = newFile([], system);
    addNotes(midi, part, [480]);
    midi.modify([at(0, bankLock(8, undefined, part))]);
    const programs = midi.tracks[1].events.filter(
        (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.programChange
    ).length;
    check(
        `109. ${system} part ${part}: the locked bank is heard without a program change in the file`,
        part === 9
            ? programs === 0
            : programs === 1 && patchAt(midi, part, 480) === wanted,
        `${patchAt(midi, part, 480)}, ${programs} program changes`
    );
}

// 109b. A lock that starts after the reset waits for the next program change, also before the part's first note.
// The same for a bank that the part has already
for (const [name, ticks, bank] of [
    ["a later lock", 240, 8],
    ["a lock to the part's own bank", 0, 0]
] as const) {
    const midi = newFile([]);
    addNotes(midi, 3, [10]);
    addNotes(midi, 0, [480]);
    midi.programChange(600, 1, 0, 5);
    addNotes(midi, 0, [700]);
    midi.modify([at(ticks, bankLock(bank, undefined))]);
    const patches = `${patchAt(midi, 0, 480)}, ${patchAt(midi, 0, 700)}`;
    const programs = midi.tracks[1].events.filter(
        (e) => (e.statusByte & 0xf0) === MIDIMessageTypes.programChange
    ).length;
    check(
        `109b. ${name} adds no program change`,
        patches === `0:0:0, ${bank}:0:5` && programs === 1,
        `${patches}, ${programs} program changes`
    );
}

// 109c. GM ignores bank selects, so nothing is written for them again and again
{
    const midi = new MIDIBuilder({ name: "timed", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gm"));
    for (const t of [5, 200, 400]) midi.programChange(t, 1, 0, 5);
    addNotes(midi, 0, [480]);
    midi.modify([at(0, bankLock(8, 3))]);
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, trackNum) => {
        tracker.process(e, trackNum);
    });
    const banks = midi.tracks[1].events.filter(
        (e) =>
            isCC(e, MIDIControllers.bankSelect) ||
            isCC(e, MIDIControllers.bankSelectLSB)
    ).length;
    check(
        "109c. a bank lock in GM is written once at most",
        tracker.system !== "gm" || banks <= 2,
        `${tracker.system}, ${banks} bank selects`
    );
}

// 110. A locked drum map selects kit 0 on bank 0. The locked bank goes back in before the note, not after it
for (const ticks of [0, 20]) {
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
        if ((e.statusByte & 0xf0) !== MIDIMessageTypes.noteOn) return;
        const { programBankLSB, patch } = tracker.parts[0];
        kits.push(
            `${programBankLSB}:${patch.program}${patch.isGMGSDrum ? " drums" : ""}`
        );
    });
    const first = ticks === 0 ? "3:0 drums" : "0:5";
    check(
        `110. a drum map and a bank locked from ${ticks}: every note after it plays kit 0 on the locked bank`,
        kits.join(", ") === `${first}, 3:0 drums, 3:0 drums`,
        kits.join(", ")
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
