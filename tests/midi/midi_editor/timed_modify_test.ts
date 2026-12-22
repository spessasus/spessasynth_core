// Assertion tests for changes in the middle of a song with BasicMIDI.modify.
// Usage: npx tsx tests/midi/midi_editor/timed_modify_test.ts
import { isDeepStrictEqual } from "node:util";
import {
    type BasicMIDI,
    type ChannelModification,
    type ClearableParameter,
    MIDIBuilder,
    type MIDIController,
    MIDIControllers,
    type MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    type ModifyMIDIOptions,
    SpessaLog
} from "../../../src";
import {
    type EditStep,
    parseModifications
} from "../../../src/midi/midi_tools/midi_editor/edit_steps";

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
        ["a cleared channel", channel("clear")],
        ["the key shift", channel({ keyShift: 0 })],
        ["the fine tune", channel({ fineTune: 0 })],
        ["the receive channel", channel({ midiParams: { rxChannel: 3 } })],
        [
            "a cleared receive channel",
            channel({ midiParams: { rxChannel: "clear" } })
        ],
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

// A clear has no value to write
{
    const steps = parseModifications([
        at(0, { ...volume(1), midiParams: { volume: 0.5 } }),
        at(480, { ...volume("clear"), midiParams: { volume: "clear" } })
    ]);
    check(
        "11b. a clear makes a step, but gives it nothing to write",
        steps.length === 2 &&
            volumeOf(steps[1]) === "clear" &&
            steps[1].units.length === 0 &&
            steps[1].setup === undefined
    );
}

// What the whole edit decides once
{
    const steps = parseModifications([
        at(0, {}),
        at(480, channel({ midiParams: { fineTune: 150 } }))
    ]);
    check(
        "11c. the facts about the whole edit are the same in every step",
        steps[0].options.tuningUnits && steps[1].options.tuningUnits
    );
}

const isCC = (e: MIDIMessage, cc: MIDIController) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
    e.data[0] === cc;
const isNoteOn = (e: MIDIMessage) =>
    (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn && e.data[1] > 0;

/**
 * A file with a GS reset at tick 0 on its first track and short notes of channel 0 on its second track.
 */
function newFile(noteTicks: number[]) {
    const midi = new MIDIBuilder({ name: "timed", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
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
 * A GS Rx CHANNEL message at tick 0 for a part from port A, the channel counted on the part's port.
 */
const gsRx = (part: number, value: number) =>
    MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            part,
            parameter: "rxChannel",
            value,
            relative: true
        },
        { ticks: 0, port: 0, preferredSystem: "gs" }
    )[0];

// 12. A clear in the middle of the song
{
    const midi = volumeFile([0, 480, 960]);
    midi.modify([at(480, volume("clear"))]);
    check(
        "12. a clear at tick 480 keeps the volume before it and removes the one after it",
        valuesOf(midi) === "0:64",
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
    midi.modify([
        at(480, channel({ midiParams: { pitchWheelRange: "clear" } }))
    ]);
    const selection =
        valuesOf(midi, MIDIControllers.registeredParameterMSB) +
        " " +
        valuesOf(midi, MIDIControllers.registeredParameterLSB);
    const data = valuesOf(midi, MIDIControllers.dataEntryMSB);
    check(
        "15. a selection is deleted only with a data entry that is deleted",
        selection === "0:0 0:0" && data === "0:12",
        `selection ${selection}, data entries ${data}`
    );
}

// 15b. A lock that waits for a place when a clear ends it.
// Part 1 receives channel 0 too, so its pressure can't go back in after the Reset All Controllers
{
    const warnings = (modifications: ReturnType<typeof at>[]) => {
        const midi = newFile([0, 480, 960]);
        midi.tracks[0].pushEvents(gsRx(1, 0));
        midi.controllerChange(
            240,
            1,
            0,
            MIDIControllers.resetAllControllers,
            0
        );
        midi.flush();
        return warningsOf(() => {
            midi.modify(modifications);
        }).filter((w) => w.includes("ends without"));
    };
    const lock = at(0, channel({ midiParams: { pressure: 50 } }, 1));
    const clear = at(480, channel({ midiParams: { pressure: "clear" } }, 1));
    const locked = warnings([lock]);
    const cleared = warnings([lock, clear]);
    check(
        "15b. a clear ends a lock that still waits for a place",
        locked.length === 1 && cleared.length === 0,
        `locked: ${locked.join(" | ")}, cleared: ${cleared.join(" | ")}`
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
