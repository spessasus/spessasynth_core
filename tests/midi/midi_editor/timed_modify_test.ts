// Assertion tests for changes in the middle of a song with BasicMIDI.modify.
// Usage: npx tsx tests/midi/midi_editor/timed_modify_test.ts
import { isDeepStrictEqual } from "node:util";
import {
    BasicMIDI,
    BasicSoundBank,
    type ChannelModification,
    type ClearableParameter,
    MIDIBuilder,
    type MIDIController,
    MIDIControllers,
    type MIDIMessage,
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
 * A GS Rx CHANNEL message at tick 0 that puts part 1 of port A on channel 0.
 */
const partOneOnChannelZero = () =>
    MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            part: 1,
            parameter: "rxChannel",
            value: 0,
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
        midi.tracks[0].pushEvents(partOneOnChannelZero());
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
 * Plays a file in the synthesizer up to a tick and returns it, without a sound bank.
 */
function playTo(midi: BasicMIDI, ticks: number) {
    const synth = new SpessaSynthProcessor(44_100);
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
const reverb = {
    level: 64,
    preLowpass: 0,
    character: 4,
    time: 64,
    delayFeedback: 0,
    preDelayTime: 0
};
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
        "34. a change before the first meaningful reset goes in its setup",
        entries ===
            "960:Global MIDI Param system:gs,960:Global MIDI Param volume:0.5",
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
 * Sets the key shift of part 0 in the file, with a GS part message.
 */
function setKeyShift(midi: BasicMIDI, ticks: number, value: number) {
    midi.tracks[0].pushEvents(
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 0,
                parameter: "keyShift",
                value
            },
            { ticks, port: 0, preferredSystem: "gs" }
        )
    );
}

/**
 * The volume and the key shift of a part.
 */
const lockedOptions = (value: ClearableParameter<number>) =>
    ({
        controllers: new Map([[MIDIControllers.mainVolume, value]]),
        midiParams: { keyShift: value }
    }) satisfies ChannelModification;

// 36, 37. The whole semitones of a fine tune go into the notes
{
    const fineTunes = [
        at(0, channel({ midiParams: { fineTune: 0 } })),
        at(480, channel({ midiParams: { fineTune: 150 } }))
    ];
    const midi = newFile([0, 960]);
    midi.flush();
    midi.modify(fineTunes);
    check(
        "36. a fine tune lock over time moves the notes and the cents",
        keysOf(midi) === "0:60,960:61/60:60,1020:61" &&
            tuningAt(midi, 400) === "0/0" &&
            tuningAt(midi, 700) === "50/0",
        `${keysOf(midi)}, at 400: ${tuningAt(midi, 400)}, at 700: ${tuningAt(midi, 700)}`
    );
    const held = heldFile(960);
    held.modify(fineTunes);
    check(
        "37. a note held over the change ends on its own key",
        keysOf(held) === "0:60/960:60",
        keysOf(held)
    );
}

// 38, 40. A cleared key shift, next to a relative one that gives every part a key shift unit
{
    const file = () => {
        const midi = newFile([0, 660, 960]);
        setKeyShift(midi, 600, 5);
        // The key shifts are checked again after a program change, it can switch the drum flag
        midi.programChange(630, 1, 0, 1);
        return midi;
    };
    const modifications = [
        at(0, channel({ keyShift: 2, midiParams: { keyShift: 3 } })),
        at(480, channel({ midiParams: { keyShift: "clear" } }))
    ];
    const midi = file();
    midi.flush();
    midi.modify(modifications);
    check(
        "38. a cleared key shift keeps its last value",
        tuningAt(midi, 400) === "0/3" && tuningAt(midi, 700) === "0/3",
        `at 400: ${tuningAt(midi, 400)}, at 700: ${tuningAt(midi, 700)}`
    );
    const reset = file();
    reset.tracks[0].pushEvents(MIDIUtils.reset(720, "gs"));
    reset.flush();
    reset.modify(modifications);
    check(
        "40. a reset puts a cleared key shift back to 0",
        tuningAt(reset, 1000) === "0/0",
        tuningAt(reset, 1000)
    );
}

// 39. A cleared fine tune that comes from the file, with a relative one on top.
// The part's fine tune goes in at its first note, before the clear or after it
for (const notes of [[0, 660], [660]]) {
    const midi = newFile(notes);
    // 8192 steps are 100 cents
    midi.registeredParameter(240, 1, 0, 1, 8192 + Math.round(20 * 81.92));
    midi.registeredParameter(600, 1, 0, 1, 8192 + Math.round(40 * 81.92));
    midi.flush();
    midi.modify([
        at(0, channel({ fineTune: 10 })),
        at(480, channel({ midiParams: { fineTune: "clear" } }))
    ]);
    check(
        `39. a cleared fine tune keeps the file's last value, first note at ${notes[0]}`,
        tuningAt(midi, 700) === "30/0",
        `at 700: ${tuningAt(midi, 700)}`
    );
}

// 39b. A cleared fine tune whose whole semitones are in the notes
{
    const midi = newFile([0, 960]);
    midi.flush();
    midi.modify([
        at(0, channel({ midiParams: { fineTune: 150 } })),
        at(480, channel({ midiParams: { fineTune: "clear" } }))
    ]);
    check(
        "39b. a cleared fine tune keeps its whole semitones",
        keysOf(midi) === "0:61,960:61/60:61,1020:61" &&
            tuningAt(midi, 1000) === "50/0",
        `${keysOf(midi)}, at 1000: ${tuningAt(midi, 1000)}`
    );
}

// 41. The notes of a channel play with the shift of its lead part
{
    const midi = newFile([0, 960]);
    midi.tracks[0].pushEvents(partOneOnChannelZero());
    midi.flush();
    midi.modify([at(480, channel({ midiParams: { fineTune: 200 } }))]);
    check(
        "41. parts that share a channel follow the lead's change",
        keysOf(midi) === "0:60,960:62/60:60,1020:62" &&
            tuningAt(midi, 400, 1) === "0/0" &&
            tuningAt(midi, 1000, 1) === "0/-2" &&
            tuningAt(midi, 1000, 0) === "0/0",
        `${keysOf(midi)}, part 1 at 400: ${tuningAt(midi, 400, 1)}, at 1000: ${tuningAt(midi, 1000, 1)}`
    );
}

// 42. A lock goes in at the part's first note, which can come after a clear already ended it
{
    const lockThenClear = [
        at(0, channel(lockedOptions(5))),
        at(480, channel(lockedOptions("clear")))
    ];
    const played = (midi: BasicMIDI) => {
        const part = playTo(midi, 1000).midiChannels[0];
        return [
            part.midiControllers[MIDIControllers.mainVolume] >> 7,
            part.midiParameters.keyShift
        ].join(",");
    };
    const midi = volumeFile([960]);
    midi.modify(lockThenClear);
    check(
        "42. a value that was cleared before the first note still goes in there",
        played(midi) === "5,5" && valuesOf(midi) === "960:5",
        `${played(midi)}, CC 7: ${valuesOf(midi)}`
    );
    // A reset ends it
    const reset = volumeFile([960]);
    reset.tracks[0].pushEvents(MIDIUtils.reset(600, "gs"));
    reset.flush();
    reset.modify(lockThenClear);
    check(
        "42. a reset between the clear and the first note ends it",
        played(reset) === "100,0" && valuesOf(reset) === "",
        `${played(reset)}, CC 7: ${valuesOf(reset)}`
    );
}

// 43. The same for the setup of a cleared system, which goes in at the first note of the song
{
    const midi = newFile([960]);
    midi.flush();
    midi.modify([
        at(0, { midiParams: { system: "clear", volume: 0.5 } }),
        at(480, { midiParams: { volume: "clear" } })
    ]);
    const entries = setupWith(midi, "Global MIDI Param");
    check(
        "43. a cleared system's setup has the values that were cleared before it",
        entries === "960:Global MIDI Param volume:0.5",
        entries
    );
}

// 44. A channel that the file doesn't have
{
    const midi = heldFile(1920);
    const change = (value: ClearableParameter<number>) => ({
        channels: new Map(
            [0, 99].map((c) => [c, lockedOptions(value)] as const)
        )
    });
    const error = errorOf(() => {
        midi.modify([
            at(0, change(1)),
            at(480, change(2)),
            at(960, change("clear"))
        ]);
    });
    check(
        "44. changes to a channel that the file doesn't have write nothing",
        error === "" && valuesOf(midi) === "0:1,480:2",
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

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
