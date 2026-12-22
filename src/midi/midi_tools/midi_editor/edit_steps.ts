import * as DrumParameterUtils from "../../drum_parameter_utils";
import * as MIDIPatchTools from "../../../soundbank/basic_soundbank/midi_patch_tools";
import type { ChannelMIDIParameter } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import { type MIDIController, MIDIControllers } from "../../enums";
import type { DrumParameter } from "../../types";
import type {
    ChannelModification,
    ClearableParameter,
    EditOptions,
    MIDIModification,
    ModifyMIDIOptions
} from "./types";
import { parseEditOptions } from "./edit_options";
import {
    drumKeyUnit,
    type LockUnit,
    unitsOf,
    type UnitWrite
} from "./lock_units";

/**
 * The options that apply from a tick on, until the next step.
 * @internal
 */
export interface EditStep {
    readonly ticks: number;
    /**
     * Everything in effect from the tick on, all entries up to it joined.
     */
    readonly options: EditOptions;
    /**
     * The lock units whose value the step changes, in the order of unitsOf for each part. A locked drum parameter is
     * its own unit here, unless the patch changes too. Empty for the first step, the first notes write its locks.
     */
    readonly units: readonly UnitWrite[];
    /**
     * The values of the global options that the step changes. Undefined when there are none, and for the first step,
     * which the setup after a reset writes.
     */
    readonly setup: GlobalOptions | undefined;
}

type GlobalOptions = Omit<ModifyMIDIOptions, "channels">;

type DrumKeyChange<P> = ClearableParameter<{
    [K in keyof P]?: ClearableParameter<P[K]>;
}>;

type DrumChange<P> = ClearableParameter<Map<number, DrumKeyChange<P>>>;

/**
 * The options that a later step replaces whole and a setup writes.
 */
const EFFECT_OPTIONS = [
    "gsReverbParams",
    "gsChorusParams",
    "gsDelayParams",
    "gsEqualizerParams",
    "gsInsertionParams",
    "xgReverbParams",
    "xgChorusParams",
    "xgVariationParams"
] as const satisfies (keyof GlobalOptions)[];

/**
 * The entries of a map that aren't cleared.
 * @param values The map.
 */
function mapValues<K, V>(values: ReadonlyMap<K, ClearableParameter<V>>) {
    return [...values].filter(
        (entry): entry is [K, Exclude<V, "clear">] => entry[1] !== "clear"
    );
}

/**
 * An object without its undefined and cleared values.
 * @param values The object.
 */
function objectValues<T extends object>(values: T | undefined) {
    return Object.fromEntries(
        Object.entries(defined(values)).filter(([, v]) => v !== "clear")
    ) as Partial<T>;
}

/**
 * Drum options without the cleared keys and parameters.
 * @param drums The drum options.
 */
function drumValues<P>(drums: DrumChange<P> | undefined) {
    if (drums === undefined || drums === "clear") return undefined;
    const kept = new Map<number, DrumKeyChange<P>>();
    for (const [key, values] of drums)
        if (values !== "clear") kept.set(key, objectValues(values));
    return kept;
}

/**
 * An object without its undefined values, they change nothing.
 * @param values The object.
 */
function defined<T extends object>(values: T | undefined) {
    return Object.fromEntries(
        Object.entries(values ?? {}).filter(([, v]) => v !== undefined)
    ) as Partial<T>;
}

/**
 * An option value as text, with the maps, objects and arrays in it. Two values with the same text are the same.
 * @param value The value.
 */
function textOf(value: unknown) {
    return JSON.stringify(value, (_, v: unknown) =>
        v instanceof Map ? [...(v as Map<unknown, unknown>)] : v
    );
}

/**
 * Joins drum options per key and parameter.
 * A cleared drum setup or key stays cleared around the values that a later change sets on it,
 * so its clear is written out for every key or parameter.
 * @param before The drum options so far.
 * @param change The later drum options, they win.
 * @param defaults A key with all parameters, for their names.
 */
function joinDrums<P extends DrumParameter>(
    before: DrumChange<P> | undefined,
    change: DrumChange<P> | undefined,
    defaults: P
): DrumChange<P> | undefined {
    if (change === undefined) return before;
    if (before === undefined || change === "clear") return change;
    const joined = new Map<number, DrumKeyChange<P>>(
        before === "clear"
            ? Array.from({ length: 128 }, (_, key) => [key, "clear"] as const)
            : before
    );
    for (const [key, values] of change) {
        const old = joined.get(key);
        if (old === undefined || values === "clear") {
            joined.set(key, values);
            continue;
        }
        const oldValues =
            old === "clear"
                ? (Object.fromEntries(
                      Object.keys(defaults).map((p) => [p, "clear"])
                  ) as typeof values)
                : old;
        joined.set(key, { ...oldValues, ...defined(values) });
    }
    return joined;
}

/**
 * Joins the options of one channel, see {@link joinOptions}.
 * @param before The channel's options so far.
 * @param change The later options, they win.
 */
function joinChannel(before: ChannelModification, change: ChannelModification) {
    const { controllers, midiParams, drumParams, ...replaced } = change;
    const joined: ChannelModification = { ...before, ...defined(replaced) };
    if (change.patch && change.patch !== "clear") {
        // It can be a preset, which has its whole sound bank with it
        const { bankMSB, bankLSB, program, isGMGSDrum } = change.patch;
        joined.patch = { bankMSB, bankLSB, program, isGMGSDrum };
    }
    if (controllers)
        joined.controllers = new Map([
            ...(before.controllers ?? []),
            ...controllers
        ]);
    if (midiParams)
        joined.midiParams = { ...before.midiParams, ...defined(midiParams) };
    if (drumParams)
        joined.drumParams = joinDrums<DrumParameter>(
            before.drumParams,
            drumParams,
            DrumParameterUtils.DEFAULT_DATA[0]
        );
    return joined;
}

/**
 * The options of a part without the cleared values.
 * @param change The part's options.
 */
function channelValues(change: ChannelModification): ChannelModification {
    return {
        ...objectValues(change),
        controllers:
            change.controllers && new Map(mapValues(change.controllers)),
        midiParams: objectValues(change.midiParams),
        drumParams: drumValues(change.drumParams)
    };
}

/**
 * The options of a part in a later step, with the last value of everything that they clear, since a clear leaves it
 * there. A clear with no value before it stays.
 * @param before The part's options so far.
 * @param after The part's options in the later step.
 * @internal
 */
export function holdChannel(
    before: ChannelModification,
    after: ChannelModification
) {
    return joinChannel(
        joinChannel(after, channelValues(before)),
        channelValues(after)
    );
}

/**
 * The global options of a setup that goes in at a tick without a reset before it: the last values up to it,
 * also of what a step cleared since.
 * @param steps The steps.
 * @param ticks The tick.
 * @internal
 */
export function setupOptions(steps: readonly EditStep[], ticks: number) {
    let held: GlobalOptions = {};
    for (const { ticks: start, options } of steps) {
        if (start > ticks) break;
        const { userDrumParams, xgInsertionParams } = options;
        held = joinOptions(held, {
            ...objectValues<GlobalOptions>(options),
            channels: undefined,
            midiParams: objectValues(options.midiParams),
            userDrumParams:
                userDrumParams &&
                new Map(
                    mapValues(userDrumParams).map(([drumSet, drums]) => [
                        drumSet,
                        drumValues(drums) ?? new Map()
                    ])
                ),
            xgInsertionParams:
                xgInsertionParams && new Map(mapValues(xgInsertionParams))
        });
    }
    return held;
}

/**
 * Joins the options in effect with a later change to them. A value that the change leaves out stays.
 * Controllers, MIDI parameters, drum parameters and XG insertion effects are joined one by one,
 * a patch and every other effect is replaced whole.
 * @param before The options in effect, not changed.
 * @param change The change, not changed.
 * @returns The new options.
 * @internal
 */
export function joinOptions(
    before: ModifyMIDIOptions,
    change: ModifyMIDIOptions
) {
    const {
        channels,
        midiParams,
        userDrumParams,
        xgInsertionParams,
        ...replaced
    } = change;
    const joined: ModifyMIDIOptions = { ...before, ...defined(replaced) };
    if (channels) {
        joined.channels = new Map(before.channels);
        for (const [channel, options] of channels) {
            const old = joined.channels.get(channel);
            joined.channels.set(
                channel,
                options === "clear"
                    ? options
                    : joinChannel(
                          old === undefined || old === "clear" ? {} : old,
                          options
                      )
            );
        }
    }
    if (midiParams)
        joined.midiParams = { ...before.midiParams, ...defined(midiParams) };
    if (userDrumParams) {
        joined.userDrumParams = new Map(before.userDrumParams);
        for (const [drumSet, options] of userDrumParams) {
            const set = joinDrums(
                joined.userDrumParams.get(drumSet),
                options,
                DrumParameterUtils.DEFAULT_USER_DATA[0]
            );
            if (set !== undefined) joined.userDrumParams.set(drumSet, set);
        }
    }
    if (xgInsertionParams)
        joined.xgInsertionParams = new Map([
            ...(before.xgInsertionParams ?? []),
            ...xgInsertionParams
        ]);
    return joined;
}

/**
 * Checks a change after tick 0 for the options that the editor decides once for the whole song.
 * @param change The change.
 * @param ticks Its tick.
 * @throws Error if it has one of them.
 */
function checkWholeSongOptions(change: ModifyMIDIOptions, ticks: number) {
    const refuse = (option: string, value: unknown) => {
        if (value !== undefined)
            throw new Error(
                `${option} can only be set at tick 0, got it at tick ${ticks}.`
            );
    };
    refuse("The system", change.midiParams?.system);
    refuse("The fallback reset", change.fallbackReset);
    const channels = change.channels ?? [];
    for (const [channel, options] of channels) {
        if (options === "clear") {
            refuse(`The clear of channel ${channel}`, options);
            continue;
        }
        refuse(
            `The relative key shift of channel ${channel}`,
            options.keyShift
        );
        refuse(
            `The relative fine tune of channel ${channel}`,
            options.fineTune
        );
        refuse(
            `The receive channel of channel ${channel}`,
            options.midiParams?.rxChannel
        );
    }
}

/**
 * The parameters of a drum key that a step sets to another value.
 * @param before The key's options before the step.
 * @param after The key's options in the step.
 */
function changedDrumValues<P>(
    before: DrumKeyChange<P> | undefined,
    after: DrumKeyChange<P>
) {
    if (after === "clear") return [];
    return (Object.keys(after) as (keyof P)[]).filter((parameter) => {
        const value = after[parameter];
        return (
            value !== undefined &&
            value !== "clear" &&
            (before === undefined ||
                before === "clear" ||
                before[parameter] !== value)
        );
    });
}

/**
 * The key options of a drum map, undefined when there are none or all are cleared.
 * @param drums The drum options.
 * @param key The MIDI note number.
 */
function drumKeyOf<P>(drums: DrumChange<P> | undefined, key: number) {
    return drums === "clear" ? undefined : drums?.get(key);
}

/**
 * The drum key units of the locked drum parameters that a step changes.
 * @param part The part.
 * @param before The part's drum options before the step.
 * @param after The part's drum options in the step.
 */
function changedDrumUnits(
    part: number,
    before: DrumChange<DrumParameter> | undefined,
    after: DrumChange<DrumParameter> | undefined
) {
    if (after === undefined || after === "clear") return [];
    return [...after].flatMap(([key, values]) =>
        changedDrumValues(drumKeyOf(before, key), values).map((parameter) => ({
            part,
            unit: drumKeyUnit(key, parameter)
        }))
    );
}

/**
 * Checks if a step changes the value of a controller or a MIDI parameter unit.
 * @param unit The unit, one that the step locks.
 * @param before The part's options before the step.
 * @param after The part's options in the step.
 */
function isUnitChanged(
    unit: LockUnit,
    before: ChannelModification | undefined,
    after: ChannelModification
) {
    // The receive channel can't change after tick 0
    if (unit === "rx") return false;
    if (unit.startsWith("controller")) {
        const cc = Number(unit.slice("controller".length)) as MIDIController;
        return (
            after.controllers?.get(cc) !== before?.controllers?.get(cc) ||
            // Only a pan turns random pan off, and unitsOf leaves out the random pan when the pan is locked
            (cc === MIDIControllers.pan &&
                after.midiParams?.randomPan === false &&
                before?.midiParams?.randomPan === true)
        );
    }
    const parameter = unit as keyof ChannelMIDIParameter;
    const value = after.midiParams?.[parameter];
    // The tuning units are there without an option too (see unitsOf)
    return (
        value !== undefined &&
        value !== "clear" &&
        value !== before?.midiParams?.[parameter]
    );
}

/**
 * The lock units whose value a step changes. A clear has no value to write, it is never one of them.
 * @param before The options before the step.
 * @param after The options in the step.
 */
function changedUnits(before: EditOptions, after: EditOptions) {
    const changed = new Array<UnitWrite>();
    for (const [part, change] of after.channelChanges) {
        const old = before.channelChanges.get(part);
        if (change === old) continue;
        const { patch } = change;
        const oldPatch = old?.patch;
        const patchChanged =
            patch !== undefined &&
            patch !== "clear" &&
            (oldPatch === undefined ||
                oldPatch === "clear" ||
                !MIDIPatchTools.matches(oldPatch, patch));
        const units = unitsOf(after, part);
        for (const unit of units) {
            if (unit === "patch" || unit === "drums") {
                // The synthesizer resets the drum parameters on a program change, so a new patch needs all of them
                if (patchChanged) changed.push({ part, unit });
                else if (unit === "drums")
                    changed.push(
                        ...changedDrumUnits(
                            part,
                            old?.drumParams,
                            change.drumParams
                        )
                    );
            } else if (isUnitChanged(unit, old, change))
                changed.push({ part, unit });
        }
    }
    return changed;
}

/**
 * The values of the global options that a step changes, as options for a setup. A clear has nothing to write.
 * @param before The options before the step.
 * @param after The options in the step.
 * @returns The options, undefined when the step changes none.
 */
function changedSetup(before: EditOptions, after: EditOptions) {
    const setup: GlobalOptions = {};
    const midiParams = Object.entries(after.midiParams ?? {}).filter(
        ([parameter, value]) =>
            value !== undefined &&
            value !== "clear" &&
            value !==
                before.midiParams?.[
                    parameter as keyof NonNullable<EditOptions["midiParams"]>
                ]
    );
    if (midiParams.length > 0)
        setup.midiParams = Object.fromEntries(midiParams);
    for (const effect of EFFECT_OPTIONS) {
        const value = after[effect];
        if (
            value !== undefined &&
            value !== "clear" &&
            textOf(value) !== textOf(before[effect])
        )
            Object.assign(setup, { [effect]: value });
    }
    if (setup.xgVariationParams && after.xgVariationPartChannel !== undefined)
        setup.xgVariationPartChannel = after.xgVariationPartChannel;
    const insertions = [...(after.xgInsertionParams ?? [])].filter(
        ([number, value]) =>
            value !== "clear" &&
            textOf(value) !== textOf(before.xgInsertionParams?.get(number))
    );
    if (insertions.length > 0) {
        setup.xgInsertionParams = new Map(insertions);
        if (after.xgInsertionPartChannels)
            setup.xgInsertionPartChannels = after.xgInsertionPartChannels;
    }
    const drumSets: NonNullable<GlobalOptions["userDrumParams"]> = new Map();
    const allDrums = after.userDrumParams ?? [];
    for (const [drumSet, drums] of allDrums) {
        if (drums === "clear") continue;
        const old = before.userDrumParams?.get(drumSet);
        const keys: Exclude<typeof drums, "clear"> = new Map();
        for (const [key, values] of drums) {
            const changed = changedDrumValues(drumKeyOf(old, key), values);
            if (values === "clear" || changed.length === 0) continue;
            keys.set(
                key,
                Object.fromEntries(changed.map((p) => [p, values[p]]))
            );
        }
        if (keys.size > 0) drumSets.set(drumSet, keys);
    }
    if (drumSets.size > 0) setup.userDrumParams = drumSets;
    return Object.keys(setup).length > 0 ? setup : undefined;
}

/**
 * Parses the timed changes of an edit into steps, sorted by tick. The first one is always at tick 0.
 * At one tick the later entry of the list wins. A step that changes nothing is left out.
 * @param modifications The changes, in any order. They are not changed.
 * @param lastTick The last tick where a step can go in. The changes after it are checked, but make no step.
 * @returns The steps.
 * @throws Error for a tick that isn't a whole number of 0 or more, for an option after tick 0 that only works for the
 * whole song, and for everything {@link parseEditOptions} throws for.
 * @internal
 */
export function parseModifications(
    modifications: readonly MIDIModification[],
    lastTick = Infinity
): readonly EditStep[] {
    // What each tick changes, with the entries at one tick joined
    const changes = new Map<number, ModifyMIDIOptions>([[0, {}]]);
    for (const { ticks, change } of modifications) {
        if (!Number.isSafeInteger(ticks) || ticks < 0)
            throw new Error(
                `The tick of a modification must be a whole number of 0 or more, got ${ticks}.`
            );
        if (ticks > 0) checkWholeSongOptions(change, ticks);
        changes.set(ticks, joinOptions(changes.get(ticks) ?? {}, change));
    }
    const sorted = [...changes];
    sorted.sort(([a], [b]) => a - b);
    const joined = new Array<{ ticks: number; options: ModifyMIDIOptions }>();
    let options: ModifyMIDIOptions = {};
    let text: string | undefined;
    for (const [ticks, change] of sorted) {
        let next = change;
        if (ticks > 0 && change.channels)
            // A cleared channel has nothing left to change
            next = {
                ...change,
                channels: new Map(
                    [...change.channels].filter(
                        ([channel]) =>
                            options.channels?.get(channel) !== "clear"
                    )
                )
            };
        next = joinOptions(options, next);
        options = next;
        const nextText = textOf(next);
        if (nextText === text) {
            // The same values, but reportTracker is a function and has no text
            joined[joined.length - 1].options = next;
            continue;
        }
        text = nextText;
        joined.push({ ticks, options });
    }
    // The song never reaches the steps after the last tick, so they decide nothing. Only their values are checked
    const isReached = ({ ticks }: { ticks: number }) =>
        ticks === 0 || ticks <= lastTick;
    const all = joined
        .filter((step) => isReached(step))
        .map((step) => step.options);
    const steps = new Array<EditStep>();
    for (const step of joined) {
        const parsed = parseEditOptions(step.options, all);
        if (!isReached(step)) continue;
        const before = steps.at(-1)?.options;
        steps.push({
            ticks: step.ticks,
            options: parsed,
            units: before ? changedUnits(before, parsed) : [],
            setup: before ? changedSetup(before, parsed) : undefined
        });
    }
    return steps;
}
