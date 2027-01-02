import type { ChannelMIDIParameter } from "../../parameters/channel";
import { type MIDIController, MIDIControllers } from "../../enums";
import {
    channelParameterId,
    PART_PARAMETER_COUNT,
    PROGRAM_PARAMETER
} from "../state_tracker/part_parameters";
import type {
    ChannelModification,
    ClearableParameter,
    EditOptions
} from "./types";
import type { DrumParameter } from "../../types";

/**
 * One lock the options put on a part. It is always written as a whole (see writeUnit), worked out from the options
 * and the file when it is written:
 * - `patch`: the locked patch and the locked drum map, one unit since they change each other (see `wantedKit`).
 * - `controller<number>`: a locked controller. Not `cc<number>`, the channel MIDI parameters `cc1` and `cc2` have that
 *   name.
 * - A channel MIDI parameter name: a locked parameter, other than the drum map, the receive channel, the fine tune and
 *   the key shift.
 * - `fineTune`: the locked fine tune plus the relative fine tune, or the file's fine tune plus the relative one.
 *   Without a fine tune option, the file's fine tune of the part.
 * - `keyShift`: the locked key shift, or the file's, plus the difference between the part's note shift and the one of
 *   the lead part of its channel (see `tuningUnitValue`).
 * - `drums`: the locked drum parameters.
 * - `drumKey<number>:<parameter>`: one locked drum parameter of a key. Only a write back after a map's drum setup
 *   or a later value from a step (see drumKeyUnit), never one of the part's units in unitsOf. The `drums` unit writes
 *   it at the first note.
 * - `rx`: the locked receive channel.
 * @internal
 */
export type LockUnit =
    | "patch"
    | `controller${number}`
    | Exclude<keyof ChannelMIDIParameter, "drumMap" | "rxChannel" | "fineTune">
    | "fineTune"
    | "drums"
    | `drumKey${number}:${keyof DrumParameter}`
    | "rx";

/**
 * The lock unit of one locked drum parameter of a key (see LockUnit).
 * @param key The MIDI note number.
 * @param parameter The drum parameter.
 * @internal
 */
export function drumKeyUnit(key: number, parameter: keyof DrumParameter) {
    return `drumKey${key}:${parameter}` as const;
}

/**
 * The key and the parameter of a drum key unit (see {@link drumKeyUnit}), undefined for any other unit.
 * @param unit The unit.
 * @internal
 */
export function drumKeyOfUnit(unit: LockUnit) {
    if (!unit.startsWith("drumKey")) return undefined;
    const [key, parameter] = unit.slice("drumKey".length).split(":", 2);
    return { key: Number(key), parameter: parameter as keyof DrumParameter };
}

/**
 * The controller of a controller unit, undefined for any other unit.
 * @param unit The unit.
 * @internal
 */
export function controllerOfUnit(unit: LockUnit) {
    return unit.startsWith("controller")
        ? (Number(unit.slice("controller".length)) as MIDIController)
        : undefined;
}

/**
 * What the drum options set for one parameter of a key.
 * @param drums The drum options of a channel or a User Drum Set.
 * @param key The MIDI note number.
 * @param parameter The drum parameter.
 * @returns The locked value, `"clear"` if the parameter, its key or the whole drum setup is cleared,
 * undefined if the options leave it alone. The file's message for it goes unless it is undefined.
 * @internal
 */
export function drumOption<T, K extends keyof T>(
    drums: ClearableParameter<Map<number, ClearableParameter<T>>> | undefined,
    key: number,
    parameter: K
) {
    const values = drums === "clear" ? drums : drums?.get(key);
    return values === "clear" ? "clear" : values?.[parameter];
}

/**
 * What the options of a channel set for a controller. Any controller can be asked for,
 * the ones the options can't have give undefined.
 * @param change The part's options.
 * @param cc The controller number.
 * @returns The locked value, `"clear"` if it is cleared, undefined if the options leave it alone.
 * @internal
 */
export function controllerOption(
    change: ChannelModification | undefined,
    cc: MIDIController
) {
    const controllers:
        ReadonlyMap<MIDIController, ClearableParameter<number>> | undefined =
        change?.controllers;
    return controllers?.get(cc);
}

/**
 * The lock unit that messages were written for, with its part (see `EventCursor.markFor`).
 * @internal
 */
export interface UnitWrite {
    readonly part: number;
    readonly unit: LockUnit;
}

/**
 * The lock units of a part, in the order they are written before its first note:
 * the patch (with the drum map), the controllers, the MIDI parameters (a locked drum map without a patch at its place
 * among them), the fine tune, the key shift (it needs the fine tune's whole semitones), the drums, then the receive
 * channel.
 * With `EditOptions.tuningUnits`, every part that isn't cleared has the fine tune and the key shift units, also without
 * options. Parts that receive one channel play its notes with its lead part's note shift, so each one gets the
 * difference as its key shift. Those units write nothing where the part has its own value in the output already
 * (see `tuningUnitValue`), so a file where no part shares a channel gets nothing more.
 * @param options The edit options.
 * @param part The part.
 * @internal
 */
export function unitsOf(options: EditOptions, part: number) {
    const units = new Array<LockUnit>();
    if (options.clearedChannels.has(part)) return units;
    const change = options.channelChanges.get(part);
    if (!change) {
        if (options.tuningUnits) units.push("fineTune", "keyShift");
        return units;
    }
    let rx = false;
    if (lockedPatch(change)) units.push("patch");
    if (change.controllers)
        for (const [cc, value] of change.controllers)
            if (value !== "clear") units.push(`controller${cc}`);
    if (change.midiParams)
        for (const [param, value] of Object.entries(change.midiParams) as [
            keyof ChannelMIDIParameter,
            unknown
        ][]) {
            if (
                value === "clear" ||
                param === "fineTune" ||
                param === "keyShift" ||
                // Random pan off is not written when the pan is locked, the locked pan turns it off
                (param === "randomPan" &&
                    !value &&
                    typeof change.controllers?.get(MIDIControllers.pan) ===
                        "number")
            )
                continue;
            if (param === "rxChannel") rx = true;
            else if (param !== "drumMap") units.push(param);
            else if (!units.includes("patch")) units.push("patch");
        }
    if (typeof change.midiParams?.fineTune === "number" || options.tuningUnits)
        units.push("fineTune");
    if (typeof change.midiParams?.keyShift === "number" || options.tuningUnits)
        units.push("keyShift");
    if (change.drumParams && change.drumParams !== "clear") units.push("drums");
    // The receive channel goes last, so the other locks go in on the channel the part received before.
    // An Rx change resets nothing, the part keeps them.
    // After it, a channel message would go on the new channel, which other parts may share.
    // The output would then depend on the key order of the MIDI parameters
    if (rx) units.push("rx");
    return units;
}

/**
 * Splits a fine tune that an option sets: the whole semitones go into the key shift of the part's notes, the cents into
 * the fine tune message. The file's own one is never split, its message holds -100 cents too.
 * @param tune The fine tune in cents.
 * @internal
 */
export function splitTune(tune: number) {
    return { semitones: Math.trunc(tune / 100), cents: tune % 100 };
}

/**
 * The patch that the options lock a part to, undefined for none. A cleared patch is not a lock.
 * @param change The part's options.
 * @internal
 */
export function lockedPatch(change: ChannelModification | undefined) {
    return change?.patch === "clear" ? undefined : change?.patch;
}

/**
 * Checks if the options lock a bank select of a part to a value. A patch option decides the bank on its own.
 * @param change The part's options.
 * @internal
 */
export function locksBank(change: ChannelModification | undefined) {
    return (
        !change?.patch &&
        (typeof change?.controllers?.get(MIDIControllers.bankSelect) ===
            "number" ||
            typeof change?.controllers?.get(MIDIControllers.bankSelectLSB) ===
                "number")
    );
}

/**
 * A lock unit of a part that could not be placed yet (see `PartStatus.openUnits`).
 * @internal
 */
export interface OpenUnit {
    /**
     * {@link LockState.routing} right before the unit's last try, which failed.
     * It is tried again once that or the track changed, nothing else decides where it can go.
     * -1 for an Rx lock that wasn't tried yet and for a unit that just got a new value (see writeStep),
     * -2 for a key shift that waits for its lead's first note (tried again at the next chance, see tuningUnitValue).
     */
    failedRouting: number;
    /**
     * The track of the current event when the unit last failed to go in, see {@link failedRouting}.
     */
    failedTrack: number;
}

/**
 * What opens the lock units of the parts during the edit, and the units that are open.
 * @internal
 */
export interface LockState {
    /**
     * The unit a written part parameter opens, by `part * PART_PARAMETER_COUNT + parameter`
     * (the indexes of `TrackerResult.written`). Undefined when the part doesn't lock it.
     */
    readonly writeBackUnits: (LockUnit | undefined)[];
    /**
     * The place of each lock unit of a part in the order of unitsOf, by part. Undefined for a part without options.
     */
    readonly unitOrder: (ReadonlyMap<LockUnit, number> | undefined)[];
    /**
     * If any part parameter or a map's drum setup opens a unit.
     */
    hasWriteBacks: boolean;
    /**
     * Counts the output's changes that can decide where a part's messages go: a System Exclusive that changes the
     * routing (Rx, RX PORT, a part mode), a MIDI Port event, a reset
     * and a track without MIDI Port events losing its last note on (it can take port wraps then).
     */
    routing: number;
    /**
     * The units the events of the current step opened in the output, in order. The ones the writes before the
     * current event opened are tried right before it, the rest right after it. `tried` marks the ones that were.
     */
    readonly opened: { part: number; unit: LockUnit; tried: boolean }[];
    /**
     * The parts with open units (see `PartStatus.openUnits`).
     */
    readonly openParts: Set<number>;
    /**
     * The parts with an `rx` unit: the ones with a locked receive channel, and the cleared ones (Rx OFF, see
     * `writeUnit`). It opens at the start of the file and after every reset (see `openRxUnits`).
     */
    readonly rxParts: readonly number[];
}

/**
 * Creates the lock state of an edit.
 * @param options The edit options of the first step.
 * @param partCount The number of parts the trackers follow.
 * @internal
 */
export function createLockState(options: EditOptions, partCount: number) {
    const locks: LockState = {
        writeBackUnits: new Array<LockUnit | undefined>(
            partCount * PART_PARAMETER_COUNT
        ),
        unitOrder: new Array<Map<LockUnit, number> | undefined>(partCount),
        hasWriteBacks: false,
        routing: 0,
        opened: [],
        openParts: new Set(),
        // The same in every step, so they are only worked out here.
        // A cleared part has only its Rx OFF, which never opens from a write
        rxParts: Array.from({ length: partCount }, (_, part) => part).filter(
            (part) =>
                options.clearedChannels.has(part) ||
                unitsOf(options, part).includes("rx")
        )
    };
    setLockOptions(locks, options, partCount);
    return locks;
}

/**
 * Sets what opens the lock units to the options of a step.
 * @param locks The lock state.
 * @param options The edit options of the step.
 * @param partCount The number of parts the trackers follow.
 * @internal
 */
export function setLockOptions(
    locks: LockState,
    options: EditOptions,
    partCount: number
) {
    const { writeBackUnits, unitOrder } = locks;
    writeBackUnits.fill(undefined);
    unitOrder.fill(undefined);
    locks.hasWriteBacks = false;
    for (let part = 0; part < partCount; part++) {
        const units = unitsOf(options, part);
        if (units.length === 0) continue;
        const change = options.channelChanges.get(part);
        const base = part * PART_PARAMETER_COUNT;
        const order = new Map<LockUnit, number>();
        unitOrder[part] = order;
        const set = (parameter: number, unit: LockUnit) => {
            if (parameter < 0) return;
            writeBackUnits[base + parameter] = unit;
            locks.hasWriteBacks = true;
        };
        for (const unit of units) {
            order.set(unit, order.size);
            switch (unit) {
                case "patch": {
                    // A bank select changes nothing until the next program change.
                    // With a locked drum map alone, the part plays the file's program changes.
                    // An XG one that switches the drum map reports that too
                    if (lockedPatch(change)) set(PROGRAM_PARAMETER, unit);
                    set(channelParameterId("drumMap"), unit);
                    break;
                }

                case "drums": {
                    // The tracker doesn't follow the drum setups.
                    // A map's drum setup that reaches the part opens its locked key, and a program change opens them all
                    // (see openWrittenUnits)
                    locks.hasWriteBacks = true;
                    break;
                }

                case "rx": {
                    set(channelParameterId("rxChannel"), unit);
                    break;
                }

                case "fineTune": {
                    set(channelParameterId("fineTune"), unit);
                    break;
                }

                case "keyShift": {
                    set(channelParameterId(unit), unit);
                    break;
                }

                case "randomPan": {
                    // A pan turns random pan off. That is the lock when it is off.
                    // When it is on, the options delete the pans
                    if (change?.midiParams?.randomPan === true)
                        set(channelParameterId(unit), unit);
                    break;
                }

                default: {
                    const cc = controllerOfUnit(unit);
                    if (cc !== undefined) {
                        // A data entry applies the selected parameter, writing it again would apply it twice.
                        // A selection clears the data entry, which the tracker reports as written
                        if (
                            cc === MIDIControllers.dataEntryMSB ||
                            cc === MIDIControllers.dataEntryLSB
                        )
                            break;
                        // A cleared or missing value is not a lock
                        if (controllerOption(change, cc) !== undefined)
                            set(cc, unit);
                        break;
                    }
                    if (
                        change?.midiParams?.[
                            unit as keyof ChannelMIDIParameter
                        ] === undefined
                    )
                        break;
                    set(channelParameterId(unit), unit);
                }
            }
        }
    }
}

/**
 * Decides if a locked receive channel can be written for a part: OFF, or a channel of the part's group of 4 ports.
 * XG counts the receive channel in the group, GS picks the port of the group with RX PORT and the channel on it
 * with Rx (see `acceptsRxPort`). Another group can't be reached, writing it modulo would move the lock
 * (part 70 locked to 5 would read back as 69).
 * @param part The part.
 * @param value The locked receive channel, -1 for OFF.
 * @internal
 */
export function canWriteRxLock(part: number, value: number) {
    return value === -1 || value >> 6 === part >> 6;
}
