import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { MIDI_DRUM_CHANNEL } from "../../../synthesizer/audio_engine/synth_constants";
import * as MIDIPatchTools from "../../../soundbank/basic_soundbank/midi_patch_tools";
import type { MIDIPatch } from "../../../soundbank/basic_soundbank/midi_patch";
import type { MIDISystem } from "../../../soundbank/types";
import type { ChannelMIDIParameter } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import { type MIDIController, MIDIControllers } from "../../enums";
import { MIDIMessage } from "../../midi_message";
import * as MIDIUtils from "../midi_utils";
import type * as AnalyzedMessage from "../analyzed_message";
import type { DrumParameter } from "../../types";
import {
    CHANNEL_MESSAGE_PARAMETERS,
    MELODIC_MAP,
    PartControllerAddressMap
} from "../sysex_data";
import { drumSetupReaches, xgGroupBase } from "../state_tracker/part_rules";
import {
    channelParameterId,
    DRUM_MAP_PARAMETER,
    PART_PARAMETER_COUNT,
    PROGRAM_PARAMETER
} from "../state_tracker/part_parameters";
import type { TrackerResult } from "../state_tracker/midi_state_tracker";
import {
    findPlaceForPart,
    type PartPlacement,
    putForPart
} from "../place_for_part";
import type {
    ChannelModification,
    ClearableParameter,
    EditContext,
    EditOptions
} from "./types";
import {
    canWriteRxLock,
    drumKeyUnit,
    fineTuneOf,
    lockedChange,
    type LockUnit,
    type UnitWrite,
    unitsOf
} from "./lock_units";
import { isDrumPart, tuningUnitValue } from "./part_status";
import { outputSystem } from "./edit_rules";

/**
 * A message for one part, built for an address: a channel for its channel message, a part for its System Exclusive.
 */
type PartMessage = (
    address: { channel: number } | { part: number }
) => AnalyzedMessage.Encodable;

/**
 * The systems a message has a part System Exclusive in, a defined value for each one.
 */
interface SysExForms {
    readonly gs?: unknown;
    readonly xg?: unknown;
}

const GS_AND_XG = { gs: true, xg: true } as const;

/**
 * The part parameter of the fine tune, see `TrackerResult.written`.
 */
const FINE_TUNE_PARAMETER = channelParameterId("fineTune");

// The part System Exclusives of the channel MIDI parameters in the encoder.
// The XG part has no fine tune, tone map or pitch offset fine, and the pressure and the pitch wheel are channel messages only
const PARAMETER_SYSEX: Record<keyof ChannelMIDIParameter, SysExForms> = {
    pressure: {},
    pitchWheel: {},
    pitchWheelRange: GS_AND_XG,
    modulationDepth: GS_AND_XG,
    rxChannel: GS_AND_XG,
    polyMode: GS_AND_XG,
    keyShift: GS_AND_XG,
    fineTune: { gs: true },
    randomPan: GS_AND_XG,
    assignMode: GS_AND_XG,
    efxAssign: { gs: true },
    eqEnabled: { gs: true },
    cc1: GS_AND_XG,
    cc2: GS_AND_XG,
    drumMap: GS_AND_XG,
    velocitySenseDepth: GS_AND_XG,
    velocitySenseOffset: GS_AND_XG,
    dryLevel: { xg: true },
    toneMap0: { gs: true },
    pitchOffsetFine: { gs: true }
};

/**
 * The system of the part System Exclusive the encoder writes for a system, picked like `fromAnalyzedMessage` does:
 * the system's own form, otherwise the GS one, then the XG one.
 * @param system The system the editor writes for.
 * @param forms The forms the message has (an entry of `PartControllerAddressMap` works too).
 */
function sysExSystemOf(system: MIDISystem, forms: SysExForms) {
    if (system === "xg" && forms.xg !== undefined) return "xg";
    if (forms.gs !== undefined) return "gs";
    return forms.xg === undefined ? undefined : "xg";
}

/**
 * Checks if a part System Exclusive sent from a device port reaches a part.
 * GS addresses the parts of the port and its pair, XG the group of 4 ports.
 * @param system The system of the System Exclusive.
 * @param part The part.
 * @param devicePort The device port it is sent from.
 */
export function partSysExReaches(
    system: "gs" | "xg",
    part: number,
    devicePort: number
) {
    return system === "gs"
        ? MIDIUtils.gsBlockFor(part, devicePort) !== -1
        : part >= xgGroupBase(devicePort) &&
              part <= xgGroupBase(devicePort) + 0x3f;
}

/**
 * How a lock unit is written.
 */
interface UnitForm {
    /**
     * The messages.
     */
    readonly messages: PartMessage[];
    /**
     * If they are channel messages, otherwise they are part System Exclusives only.
     */
    readonly hasChannelForm: boolean;
    /**
     * The system of their part System Exclusives, undefined if they have none.
     */
    readonly sysEx: "gs" | "xg" | undefined;
    /**
     * The drum pitch resolution of drum NRPNs.
     */
    readonly drumPitchStep?: number;
    /**
     * If it is the part's own value from the file and not a lock of the options (a fine tune or key shift unit of a
     * part without that option, see tuningUnitValue). It never goes on a channel the part shares, not even at the
     * first note: the other parts there would get this part's value in place of theirs.
     */
    readonly unlocked?: boolean;
    /**
     * Builds the part System Exclusive in place of the encoder, for a message it doesn't write (the GS tone number).
     * @param devicePort The device port it is sent from, which addresses the part.
     * @returns The binary data of the message, excluding the starting `0xF0` byte.
     */
    readonly partSysEx?: (devicePort: number) => number[];
}

/**
 * Writes one lock unit of a part around the current event, on the current track (see `findPlaceForPart`).
 * Only {@link tryUnit} calls it.
 * The unit is worked out from the options and the file at this moment, never from a value kept earlier.
 * It goes in whole or not at all.
 * @param ctx The edit context.
 * @param part The part.
 * @param unit The unit.
 * @param at Right before the current event, or right after it (only once the cursor passed the event on).
 * @param firstNote If it is the try at the part's first note, which may go on a channel the part
 * shares with other parts. Any later try never does, it would undo the file's event for the other parts.
 * @returns False if nothing could carry the unit there, `wait` for a key shift that waits for its lead's first note.
 * @throws Error if `at` doesn't match the cursor, or for a drum pitch that only XG can take in a GS file
 * (see {@link checkLockedValues}).
 */
function writeUnit(
    ctx: EditContext,
    part: number,
    unit: LockUnit,
    at: "before" | "after",
    firstNote: boolean
) {
    const afterEvent = at === "after";
    if (ctx.cursor.passed !== afterEvent)
        throw new Error(
            `A lock can't be written ${at} an event the cursor ${at === "after" ? "has not" : "already"} passed on.`
        );
    const system = outputSystem(ctx);
    // Every part has these with `EditOptions.tuningUnits`, with options or without (see unitsOf)
    if (unit === "fineTune" || unit === "keyShift") {
        const tuning = tuningUnitValue(ctx, part, unit);
        if (tuning === "wait") return tuning;
        if (!tuning) return true;
        const placement = findPlace(
            ctx,
            part,
            tuningForm(unit, tuning.value, system, !tuning.locked),
            unit,
            firstNote
        );
        if (!placement) return false;
        put(ctx, placement, part, unit);
        return true;
    }
    const change = lockedChange(ctx.options, part);
    if (!change) return true;
    if (unit === "patch")
        return writePatch(ctx, part, change.patch, system, firstNote);
    const rx = change.midiParams?.rxChannel;
    if (unit === "rx" && typeof rx === "number" && !canWriteRxLock(part, rx)) {
        // The file's message stays (decideChannelParam keeps it)
        SpessaLog.warn(
            `Can not lock the receive channel of ${part} to ${rx}: it is outside the part's group of 4 ports.`
        );
        return true;
    }
    const form = unitForm(change, part, unit, system);
    if (!form) return true;
    const placement = findPlace(ctx, part, form, unit, firstNote);
    if (!placement) return false;
    put(ctx, placement, part, unit);
    return true;
}

/**
 * The messages of a fine tune or key shift unit (see tuningUnitValue).
 * @param unit The unit.
 * @param value The fine tune in cents or the key shift in semitones.
 * @param system The system the editor writes for.
 * @param unlocked If the value is the part's own one from the file, not a lock of the options (see UnitForm).
 */
function tuningForm(
    unit: "fineTune" | "keyShift",
    value: number,
    system: MIDISystem,
    unlocked: boolean
): UnitForm {
    return {
        messages: [
            (address) =>
                ({
                    type: "Channel MIDI Param",
                    ...address,
                    parameter: unit,
                    value
                }) as AnalyzedMessage.ChannelMIDIParam
        ],
        hasChannelForm: true,
        // The encoder would write the GS fine tune for XG
        sysEx:
            unit === "fineTune" && system === "xg"
                ? undefined
                : sysExSystemOf(system, PARAMETER_SYSEX[unit]),
        unlocked
    };
}

/**
 * The message of one locked drum parameter of a key.
 * @param key The MIDI note number.
 * @param parameter The drum parameter.
 * @param value The locked value.
 */
function drumMessage(
    key: number,
    parameter: keyof DrumParameter,
    value: DrumParameter[keyof DrumParameter]
) {
    return (address: { channel: number } | { part: number }) =>
        ({
            type: "Channel Drum Setup",
            // Drum setups are channel messages only (NRPN), it is never built for a part
            ...address,
            key,
            parameter,
            value
        }) as AnalyzedMessage.ChannelDrumSetup;
}

/**
 * The messages of a lock unit other than the patch, the fine tune and the key shift, worked out from the options.
 * @param change The part's options.
 * @param part The part.
 * @param unit The unit.
 * @param system The system the editor writes for.
 * @returns The form, or undefined when the unit writes nothing.
 */
function unitForm(
    change: ChannelModification,
    part: number,
    unit: Exclude<LockUnit, "patch" | "fineTune" | "keyShift">,
    system: MIDISystem
): UnitForm | undefined {
    // Match the synthesizer's drum pitch resolution:
    // XG and the SC-55 map (bank LSB 1) use 100 cents, otherwise 50 cents
    const drumPitchStep =
        system === "xg" ||
        (change.patch !== undefined &&
            change.patch !== "clear" &&
            change.patch.bankLSB === 1)
            ? 1
            : 0.5;
    switch (unit) {
        case "drums": {
            const drums = change.drumParams;
            if (!drums || drums === "clear") return undefined;
            const messages = new Array<PartMessage>();
            for (const [key, noteParams] of drums) {
                // Note cleared
                if (noteParams === "clear") continue;
                for (const [parameter, value] of Object.entries(noteParams) as {
                    [P in keyof DrumParameter]: [
                        P,
                        ClearableParameter<DrumParameter[P]>
                    ];
                }[keyof DrumParameter][]) {
                    // Parameter cleared
                    if (value === "clear" || value === undefined) continue;
                    messages.push(drumMessage(key, parameter, value));
                }
            }
            if (messages.length === 0) return undefined;
            return {
                messages,
                hasChannelForm: true,
                sysEx: undefined,
                drumPitchStep
            };
        }

        case "rx": {
            const value = change.midiParams?.rxChannel;
            if (value === undefined || value === "clear") return undefined;
            const xg = system === "xg";
            const messages = new Array<PartMessage>();
            // GS picks the port of the group with RX PORT first, then writes the receive channel as a channel on it.
            // XG counts the receive channel in the group, it needs no port.
            // The part listens to its own port in the output before this, the editor drops the file's RX PORT
            // For it and a reset brings the port back
            if (!xg && value !== -1 && value >> 4 !== part >> 4)
                messages.push(() => ({
                    type: "Channel MIDI Param",
                    part,
                    parameter: "rxPort",
                    value: value >> 4
                }));
            messages.push(() => ({
                type: "Channel MIDI Param",
                part,
                parameter: "rxChannel",
                value: value === -1 || xg ? value : value % 16,
                relative: !xg
            }));
            return {
                messages,
                hasChannelForm: false,
                sysEx: xg ? "xg" : "gs"
            };
        }
    }
    if (unit.startsWith("drumKey")) {
        const [key, parameter] = unit.slice("drumKey".length).split(":", 2);
        const drums = change.drumParams;
        const noteParams = drums === "clear" ? drums : drums?.get(Number(key));
        const value =
            noteParams === "clear"
                ? noteParams
                : noteParams?.[parameter as keyof DrumParameter];
        if (value === undefined || value === "clear") return undefined;
        return {
            messages: [
                drumMessage(
                    Number(key),
                    parameter as keyof DrumParameter,
                    value
                )
            ],
            hasChannelForm: true,
            sysEx: undefined,
            drumPitchStep
        };
    }
    if (unit.startsWith("controller")) {
        const cc = Number(unit.slice("controller".length)) as MIDIController;
        const value = change.controllers?.get(cc);
        if (value === undefined || value === "clear") return undefined;
        const address = PartControllerAddressMap[cc];
        return {
            messages: [
                (address) => ({
                    type: "Controller Change",
                    ...address,
                    controller: cc,
                    value
                })
            ],
            hasChannelForm: true,
            // A part pan of 0 is random pan
            sysEx:
                !address || (cc === MIDIControllers.pan && value === 0)
                    ? undefined
                    : sysExSystemOf(system, address)
        };
    }
    const parameter = unit as Exclude<
        keyof ChannelMIDIParameter,
        "rxChannel" | "fineTune" | "keyShift"
    >;
    const value = change.midiParams?.[parameter];
    if (value === undefined || value === "clear") return undefined;
    // The System Exclusives have a smaller range than the channel messages
    const fitsSysEx =
        (parameter !== "pitchWheelRange" ||
            (Number.isSafeInteger(value) &&
                (value as number) >= 0 &&
                (value as number) <= 24)) &&
        (parameter !== "modulationDepth" ||
            Math.round((value as number) / 5) <= 0x7f);
    return {
        messages: [
            (address) =>
                ({
                    type: "Channel MIDI Param",
                    ...address,
                    parameter,
                    value
                }) as AnalyzedMessage.ChannelMIDIParam
        ],
        // Random pan on has no channel message
        hasChannelForm:
            CHANNEL_MESSAGE_PARAMETERS.has(parameter) &&
            !(parameter === "randomPan" && value),
        sysEx: fitsSysEx
            ? sysExSystemOf(system, PARAMETER_SYSEX[parameter])
            : undefined
    };
}

/**
 * Writes the locked patch of a part: the GS drum mode it needs, then the bank select and the program change.
 * The output event order is: drums -> msb -> lsb -> program change.
 * Both go in or neither, the drum mode alone would only switch the file's patch to drums.
 * @param ctx The edit context.
 * @param part The part.
 * @param patch The patch option.
 * @param system The system the editor writes for.
 * @param firstNote If it is the try at the part's first note (see {@link writeUnit}).
 * @returns False if nothing could carry the drum mode or the patch.
 */
function writePatch(
    ctx: EditContext,
    part: number,
    patch: ClearableParameter<MIDIPatch> | undefined,
    system: MIDISystem,
    firstNote: boolean
) {
    // A cleared patch is not a lock
    if (!patch || patch === "clear") return true;
    const isXG = BankSelectHacks.isSystemXG(system);
    let drumMode: number | undefined;
    // Part 10 is a drum part already, unless an earlier melodic patch or the file turned its drums off
    if (
        patch.isGMGSDrum &&
        !isXG &&
        (part % 16 !== MIDI_DRUM_CHANNEL ||
            ctx.output.parts[part].drumMap === MELODIC_MAP)
    )
        drumMode = 1;
    // A melodic patch on a drum part turns the drums off, the drum map the part has in the edited file so far.
    // The source tracker can't tell, the options delete the file's drum map messages and program changes of the part
    else if (
        !patch.isGMGSDrum &&
        !isXG &&
        ctx.output.parts[part].drumMap !== MELODIC_MAP
    )
        drumMode = MELODIC_MAP;
    const { bankMSB, bankLSB, program } = patchSelection(patch, system);
    // The GS tone number has no bank LSB, it is the part's message for a patch with LSB 0 while the part has LSB 0
    // In the output. Otherwise GS has no part message for the patch, like for an SC-55 map patch (LSB 1)
    const sysEx = isXG
        ? "xg"
        : bankLSB === 0 && ctx.output.parts[part].patch.bankLSB === 0
          ? "gs"
          : undefined;
    const selection = findPlace(
        ctx,
        part,
        patchForm(part, bankMSB, bankLSB, program, sysEx),
        "patch",
        firstNote
    );
    if (!selection) return false;
    let drumModePlace: PartPlacement | undefined;
    if (drumMode !== undefined) {
        const value = drumMode;
        drumModePlace = findPlace(
            ctx,
            part,
            {
                messages: [
                    () => ({
                        type: "Channel MIDI Param",
                        part,
                        parameter: "drumMap",
                        value
                    })
                ],
                hasChannelForm: false,
                sysEx: "gs"
            },
            "patch",
            firstNote
        );
        if (!drumModePlace) return false;
    }

    SpessaLog.info(
        `%cSetting %c${part}%c to %c${MIDIPatchTools.toMIDIString(patch)}%c. Track num: %c${ctx.cursor.track}`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info,
        ConsoleColors.recognized
    );
    if (drumModePlace && drumMode !== undefined) {
        SpessaLog.info(
            `%cAdding GS ${drumMode === MELODIC_MAP ? "melodic" : "Drum"} change on track %c${ctx.cursor.track}`,
            ConsoleColors.recognized,
            ConsoleColors.value
        );
        put(ctx, drumModePlace, part, "patch");
    }
    if (isXG && patch.isGMGSDrum)
        SpessaLog.info(
            `%cAdding XG Drum change on track %c${ctx.cursor.track}`,
            ConsoleColors.recognized,
            ConsoleColors.value
        );
    put(ctx, selection, part, "patch");
    return true;
}

/**
 * The bank and program a locked patch selects in a system. XG gets the XG drum bank for a drum patch.
 * @param patch The patch.
 * @param system The system.
 */
function patchSelection(patch: MIDIPatch, system: MIDISystem) {
    // Best I can do is XG drums
    return BankSelectHacks.isSystemXG(system) && patch.isGMGSDrum
        ? {
              bankMSB: BankSelectHacks.getDrumBank(system),
              bankLSB: 0,
              program: patch.program
          }
        : {
              bankMSB: patch.bankMSB,
              bankLSB: patch.bankLSB,
              program: patch.program
          };
}

/**
 * The bank select and program change of a locked patch.
 * @param part The part.
 * @param bankMSB The bank select MSB.
 * @param bankLSB The bank select LSB.
 * @param program The program.
 * @param sysEx The system of the part System Exclusives, undefined for none: XG has a message for each,
 * GS the tone number (the bank MSB with the program), which leaves the part's bank LSB as it is.
 */
function patchForm(
    part: number,
    bankMSB: number,
    bankLSB: number,
    program: number,
    sysEx: "gs" | "xg" | undefined
): UnitForm {
    return {
        messages: [
            (address) => ({
                type: "Controller Change",
                ...address,
                controller: MIDIControllers.bankSelect,
                value: bankMSB
            }),
            (address) => ({
                type: "Controller Change",
                ...address,
                controller: MIDIControllers.bankSelectLSB,
                value: bankLSB
            }),
            (address) => ({
                type: "Program Change",
                ...address,
                value: program
            })
        ],
        hasChannelForm: true,
        sysEx,
        partSysEx:
            sysEx === "gs"
                ? (devicePort) =>
                      MIDIUtils.gsToneNumber(part, devicePort, bankMSB, program)
                : undefined
    };
}

/**
 * Finds a place for the messages of a lock unit for a part on the current track (see `findPlaceForPart`).
 * @param ctx The edit context.
 * @param part The part.
 * @param form The messages.
 * @param unit The unit, for the warning of the shared form.
 * @param firstNote If they may go on a channel the part shares (the try at the part's first note).
 */
function findPlace(
    ctx: EditContext,
    part: number,
    form: UnitForm,
    unit: LockUnit,
    firstNote: boolean
) {
    const { messages, hasChannelForm, sysEx } = form;
    const drumPitchStep =
        form.drumPitchStep ??
        MIDIUtils.DEFAULT_MIDI_ENCODE_OPTIONS.drumPitchStep;
    const channelForm = (midiChannel: number, ticks: number) =>
        messages.flatMap((m) =>
            MIDIUtils.fromAnalyzedMessage(m({ channel: midiChannel }), {
                ticks,
                drumPitchStep,
                port: 0
            })
        );
    return findPlaceForPart(
        ctx.placer,
        part,
        {
            channel: hasChannelForm ? channelForm : undefined,
            sysEx: (devicePort, ticks) => {
                if (
                    sysEx === undefined ||
                    !partSysExReaches(sysEx, part, devicePort)
                )
                    return undefined;
                if (form.partSysEx)
                    return [
                        MIDIMessage.systemExclusive(
                            ticks,
                            form.partSysEx(devicePort)
                        )
                    ];
                return messages.flatMap((m) =>
                    MIDIUtils.fromAnalyzedMessage(m({ part }), {
                        ticks,
                        preferredSystem: sysEx,
                        port: devicePort
                    })
                );
            },
            // Only the first note's try of a lock with no part System Exclusive in this system (a pitch wheel,
            // A pressure, an XG fine tune) goes on a channel other parts share, the placer warns once per part and
            // Unit. A later one would give them this part's lock after the file (or another part's lock) set their
            // Own value. So such a lock stays open after a Reset All Controllers on a shared channel, and the part
            // Plays without it until it can be placed or the next reset. The end warning reports it
            shared:
                firstNote &&
                hasChannelForm &&
                sysEx === undefined &&
                form.unlocked !== true
                    ? channelForm
                    : undefined,
            parameter: unit
        },
        ctx.cursor.track,
        ctx.cursor.ticks
    );
}

/**
 * Puts messages for a part where {@link findPlace} found a place: right before the current event or, once the
 * cursor passed the event on, right after it and what was written right after it so far.
 * @param ctx The edit context.
 * @param placement The place.
 * @param part The part they are for.
 * @param unit The lock unit they write.
 */
function put(
    ctx: EditContext,
    placement: PartPlacement,
    part: number,
    unit: LockUnit
) {
    const cursor = ctx.cursor;
    // They carry the unit's value, so they don't open it again (see openWrittenUnits)
    cursor.markFor(part, unit, placement.events);
    putForPart(
        ctx.placer,
        placement,
        cursor.track,
        cursor.passed ? cursor.afterIndex : cursor.beforeIndex
    );
}

/**
 * Checks that every locked value fits its message, once when the options are parsed. Each unit is encoded for the
 * part's own channel, or as part System Exclusives from the part's own port when it has no channel message.
 * Without a requested system the file decides it, so the drum pitch gets the widest range here (XG).
 * A value only GS can't take still throws when it is written.
 * @param options The edit options.
 * @throws Error if a locked value does not fit its message.
 * @internal
 */
export function checkLockedValues(options: EditOptions) {
    const requested = options.midiParams?.system;
    for (const [part, change] of options.channelChanges)
        for (const unit of unitsOf(options, part)) {
            const system =
                requested === undefined || requested === "clear"
                    ? unit === "drums"
                        ? "xg"
                        : "gs"
                    : requested;
            const rx = change.midiParams?.rxChannel;
            // A receive channel outside the part's group is not written, it only warns
            if (
                unit === "rx" &&
                typeof rx === "number" &&
                !canWriteRxLock(part, rx)
            )
                continue;
            let form: UnitForm | undefined;
            if (unit === "patch") {
                if (!change.patch || change.patch === "clear") continue;
                const { bankMSB, bankLSB, program } = patchSelection(
                    change.patch,
                    system
                );
                form = patchForm(part, bankMSB, bankLSB, program, undefined);
            } else if (unit === "fineTune" || unit === "keyShift") {
                // The fine tune always fits, a locked key shift must. The difference to the lead is clamped
                const keyShift = change.midiParams?.keyShift;
                if (unit === "fineTune" || typeof keyShift !== "number")
                    continue;
                form = tuningForm(unit, keyShift, system, false);
            } else form = unitForm(change, part, unit, system);
            if (!form) continue;
            const { drumPitchStep, sysEx } = form;
            for (const message of form.messages)
                MIDIUtils.fromAnalyzedMessage(
                    message(
                        form.hasChannelForm ? { channel: part % 16 } : { part }
                    ),
                    {
                        drumPitchStep,
                        preferredSystem: sysEx,
                        port: form.hasChannelForm ? 0 : part >> 4
                    }
                );
        }
}

/**
 * Tries to write a lock unit of a part, the only way a lock goes in:
 * - `first note`: right before the part's first note on after a reset (see firstNoteOn).
 *   Only this try may go on a channel the part shares with other parts.
 * - `before`: right before an event that reaches the part in the output, for a unit that is open,
 *   or for a write back of the events written before the current event.
 * - `after`: right after the current event, which wrote the parameter in the output (a write back).
 *
 * An open unit is not tried again while the routing and the track are the same as at its last failed try,
 * nothing else decides where it can go, except a new value (see writeStep).
 * A unit that can't be placed is open after the try, one that goes in is not.
 * @param ctx The edit context.
 * @param part The part.
 * @param unit The unit.
 * @param attempt Which try it is.
 * @internal
 */
export function tryUnit(
    ctx: EditContext,
    part: number,
    unit: LockUnit,
    attempt: "first note" | "before" | "after"
) {
    const locks = ctx.locks;
    const status = ctx.parts[part];
    const track = ctx.cursor.track;
    const open = status.openUnits.get(unit);
    if (open?.failedRouting === locks.routing && open.failedTrack === track)
        return;
    // The routing before the try: an rx unit that goes in changes it, the part's other units then try again
    const routing = locks.routing;
    const written = writeUnit(
        ctx,
        part,
        unit,
        attempt === "after" ? "after" : "before",
        attempt === "first note"
    );
    if (written === true) {
        // It stays true when a later write opens the unit again and the unit can't go back in.
        // The notes keep the lock's whole semitones then. They are in the part's note shifts already, and without
        // Them the notes before and after would play at different shifts. The cents come back with the unit's
        // Next try, or with the next fine tune of the file that retune rewrites
        if (unit === "fineTune" && !status.fineTuneWritten) {
            status.fineTuneWritten = true;
            // The part's whole semitones count in its note shift from now on, the other parts of its channel
            // Need another key shift when it is their lead
            if (ctx.options.tuningUnits) openMovedKeyShifts(ctx);
        }
        if (status.openUnits.delete(unit) && status.openUnits.size === 0)
            locks.openParts.delete(part);
        // It went in after every event the step passed on so far, the ones that opened it are covered
        const opened = locks.opened;
        for (let i = opened.length - 1; i >= 0; i--) {
            const o = opened[i];
            if (!o.tried && o.part === part && o.unit === unit)
                opened.splice(i, 1);
        }
        return;
    }
    // A key shift that waits for its lead failed nowhere, the lead's first note opens it again in the same step
    const failedRouting = written === "wait" ? -2 : routing;
    if (open) {
        open.failedRouting = failedRouting;
        open.failedTrack = track;
    } else
        status.openUnits.set(unit, {
            failedRouting,
            failedTrack: track
        });
    locks.openParts.add(part);
}

/**
 * Opens the receive channel lock of every part that has one, at the start of the file and after every reset.
 * It goes in right before the first kept voice message that reaches the part in the file or in the output
 * (see {@link writeOpenUnits}), so the part hears no message of the wrong channel,
 * or at the part's first note after its other locks, so they can still go on the channel the part had.
 * @param ctx The edit context.
 * @internal
 */
export function openRxUnits(ctx: EditContext) {
    const locks = ctx.locks;
    for (const part of locks.rxParts) {
        // Never tried, so the first event that reaches the part tries it
        ctx.parts[part].openUnits.set("rx", {
            failedRouting: -1,
            failedTrack: -1
        });
        locks.openParts.add(part);
    }
}

/**
 * Tries the open lock units of the parts an event reaches in the output right before it (see {@link tryUnit}).
 * The receive channel lock is tried only before a voice message the edit keeps, there it also goes in for the parts
 * the message reaches in the file (the parts the lock moves onto its channel).
 * A cleared part's Rx OFF goes in only before a kept voice message that reaches it in the output, so a cleared part
 * alone on its channel never gets one.
 * @param ctx The edit context.
 * @param parts The parts the event reaches in the output.
 * @param voice For a voice message: the parts that play it in the file (see playingParts), if it is a note on that
 * is the first note of those of them that wait for one (it writes all of their units, see firstNoteOn)
 * and if the edit keeps it. Undefined for a System Exclusive.
 * @internal
 */
export function writeOpenUnits(
    ctx: EditContext,
    parts: readonly number[],
    voice?: {
        readonly sourceParts: readonly number[];
        readonly firstNote: boolean;
        readonly kept: boolean;
    }
) {
    const locks = ctx.locks;
    const rx = voice?.kept === true;
    const firstNoteOf = (part: number) =>
        voice?.firstNote === true &&
        ctx.parts[part].isFirstNoteOn &&
        voice.sourceParts.includes(part);
    for (const part of parts) {
        if (!locks.openParts.has(part) || firstNoteOf(part)) continue;
        const status = ctx.parts[part];
        // A write can change the routing (a receive channel lock). The part's units after it see the new routing,
        // A unit before it that failed gets its next try at the next event that reaches the part
        for (const unit of status.openUnits.keys())
            if (unit !== "rx" || rx) tryUnit(ctx, part, unit, "before");
    }
    if (!rx || !voice) return;
    for (const part of voice.sourceParts)
        if (
            !parts.includes(part) &&
            ctx.parts[part].openUnits.has("rx") &&
            !firstNoteOf(part)
        )
            tryUnit(ctx, part, "rx", "before");
}

/**
 * Opens the lock units of the part parameters an event wrote in the output, after the output tracker processed it:
 * every part parameter in `written` that the part locks. That is any event in the output, the file's,
 * its replacement, the editor's restores and the locks.
 * An event written for a lock unit opens neither that unit nor the part's units before it in the order of unitsOf:
 * the locks of a part go in in that order, each on top of the ones before it. A later lock that writes an earlier
 * one's parameter (a part mode selects the program again) is that order working as meant. The part's units after it
 * that it overwrote (the drum map after the patch's drum mode) open as usual.
 * The walk tries them right before the current event when writes before it opened them, and right after it
 * otherwise (see {@link writeOpenedUnits}). Each one is tried once per pass, except a unit that the part's earlier
 * lock overwrote again after its try. That can't go on forever, it only moves on to later units of the part.
 * A reset is not a write back: it opens nothing, the part's first note after it writes every unit.
 * A receive channel lock that the part's port can't express is not written (the file's message stays on purpose).
 * The tracker doesn't follow drum setups, so a map's drum setup opens the locked parameter of its key itself, for every
 * part it reaches after the part's first note (see shouldClearMapDrum). When the current track can't reach the part's
 * channel, the unit stays open and goes in right before the part's next event.
 * A program change opens the part's drum locks the same way, the synthesizer resets the drum parameters there.
 * @param ctx The edit context.
 * @param result The output tracker's result for the event.
 * @param owner The lock unit the event was written for (see `EventCursor.markFor`), undefined for none.
 * @internal
 */
export function openWrittenUnits(
    ctx: EditContext,
    result: TrackerResult,
    owner: UnitWrite | undefined
) {
    if (result.kind === "sysex" && result.sysExAction !== "apply") return;
    for (const entry of result.analyzed) {
        if (entry.type !== "Map Drum Setup") continue;
        // The synthesizer applies the NRPN to the part's channel only, on purpose, like some software synthesizers.
        // On the SC-88Pro it edits the drum set of the part's map (verified on 88emu)
        for (const part of mapDrumWriteBacks(ctx, entry))
            openUnit(ctx, part, drumKeyUnit(entry.key, entry.parameter), owner);
    }
    let keyShiftInput = false;
    for (const written of result.written) {
        const parameter = written % PART_PARAMETER_COUNT;
        keyShiftInput ||=
            parameter === FINE_TUNE_PARAMETER ||
            parameter === DRUM_MAP_PARAMETER ||
            parameter === PROGRAM_PARAMETER;
        const part = Math.floor(written / PART_PARAMETER_COUNT);
        const unit = ctx.locks.writeBackUnits[written];
        if (unit !== undefined) openUnit(ctx, part, unit, owner);
        // A melodic part has no drum parameters to reset, and the first note writes every drum lock
        if (
            parameter === PROGRAM_PARAMETER &&
            ctx.locks.unitOrder[part]?.has("drums") === true &&
            !ctx.parts[part].isFirstNoteOn &&
            isDrumPart(ctx, part)
        )
            openUnit(ctx, part, "drums", owner);
    }
    // A fine tune can move a part's whole semitones, and with it the key shift of every part on its channel.
    // A drum part takes no difference (see tuningUnitValue), and a program change can switch the drum flag
    if (keyShiftInput && ctx.options.tuningUnits) openMovedKeyShifts(ctx);
}

/**
 * The parts that get their locked value back right after a map's drum setup: the ones on its map in the output, past
 * their first note, that lock its key and parameter. Before the first note there is nothing to get back, the first
 * note writes every drum lock. A cleared one has no value to write back, the walk warns about it (see handleSysEx).
 * @param ctx The edit context.
 * @param entry The drum setup.
 * @internal
 */
export function mapDrumWriteBacks(
    ctx: EditContext,
    entry: AnalyzedMessage.MapDrumSetup
) {
    const parts = new Array<number>();
    for (const [part, status] of ctx.parts.entries()) {
        const drums = ctx.options.channelChanges.get(part)?.drumParams;
        if (
            !drums ||
            drums === "clear" ||
            status.isFirstNoteOn ||
            !drumSetupReaches(ctx.output.parts[part].drumMap, entry.drumMap)
        )
            continue;
        const noteParams = drums.get(entry.key);
        const value =
            noteParams === "clear" ? noteParams : noteParams?.[entry.parameter];
        if (value !== undefined && value !== "clear") parts.push(part);
    }
    return parts;
}

/**
 * Opens one lock unit of a part for the current step, see {@link openWrittenUnits}.
 * A unit tried in this step opens again only for the part's earlier lock, so locks of parts on a shared channel can't
 * overwrite each other forever. The fine tune and the key shift open again for anything: in the step's passes they
 * only go where they reach their part alone (the shared form is for the first note), so they overwrite no other part,
 * and a key shift that a later write of the pass moved (the lead's fine tune going in, a locked patch that changes
 * the drum map) goes in during the same pass.
 * @param ctx The edit context.
 * @param part The part.
 * @param unit The unit.
 * @param owner The lock unit the event that opens it was written for, undefined for none.
 * @internal
 */
export function openUnit(
    ctx: EditContext,
    part: number,
    unit: LockUnit,
    owner: UnitWrite | undefined
) {
    const opened = ctx.locks.opened;
    const order = ctx.locks.unitOrder[part];
    const ownPart = owner?.part === part;
    if (ownPart && (order?.get(unit) ?? -1) <= (order?.get(owner.unit) ?? -1))
        return;
    if (unit === "rx") {
        const value =
            ctx.options.channelChanges.get(part)?.midiParams?.rxChannel;
        if (typeof value !== "number" || !canWriteRxLock(part, value)) return;
    }
    // Waiting already, or tried in this step. Only the part's earlier lock opens a tried unit again, or anything
    // For the tuning units
    const reopens = ownPart || unit === "fineTune" || unit === "keyShift";
    if (
        opened.some(
            (o) => o.part === part && o.unit === unit && (!o.tried || !reopens)
        )
    )
        return;
    opened.push({ part, unit, tried: false });
}

/**
 * Opens the key shift units of the parts whose key shift in the output is not the one they need now
 * (see tuningUnitValue). It is called with `EditOptions.tuningUnits` for every change of what that value reads:
 * - The routing (the channel the part receives and its lead): every change of the output's routing. The source
 *   tracker locks the Rx of the parts whose Rx messages the editor drops, so its routing changes only with messages
 *   the output gets too.
 * - The note shifts of the part and its lead: every fine tune the output gets, and a part's fine tune unit going in
 *   for the first time since its first note.
 * - The drum flag in the output (with the drum map it decides which parts are drum parts, see isDrumPart): every
 *   program the output gets, since the flag follows the selected preset. Bank selects don't move it.
 * - The drum map in the output: every drum map the output gets.
 * The part's own key shift (the file's, or the output's) opens the unit as a write back. A part waiting for its
 * first note gets them there.
 * @param ctx The edit context.
 * @internal
 */
export function openMovedKeyShifts(ctx: EditContext) {
    for (const [part, status] of ctx.parts.entries()) {
        if (
            status.isFirstNoteOn ||
            ctx.locks.unitOrder[part]?.has("keyShift") !== true
        )
            continue;
        // A key shift that waited for its lead opens too, it goes in or the end warning reports it
        const tuning = tuningUnitValue(ctx, part, "keyShift");
        if (
            status.openUnits.has("keyShift") ||
            (typeof tuning === "object" &&
                tuning.value !== Math.round(ctx.output.parts[part].keyShift))
        )
            openUnit(ctx, part, "keyShift", undefined);
    }
}

/**
 * Tries the units the step opened so far, in the order they opened
 * (Reset All Controllers: the pitch wheel, the pressure, then the controllers it resets), see {@link tryUnit}.
 * The walk calls it twice per event:
 * - `before`, before the cursor passes the event on: the units that the writes before the event opened
 *   (another part's first note on a shared channel, a corrected fine tune), so the event plays with them.
 * - `after`, once the cursor passed the event on: the units the event and the writes after it opened.
 * @param ctx The edit context.
 * @param attempt Right before or right after the current event.
 * @internal
 */
export function writeOpenedUnits(
    ctx: EditContext,
    attempt: "before" | "after"
) {
    const opened = ctx.locks.opened;
    if (opened.length === 0) return;
    // The list grows while it goes (a lock can overwrite the part's later locks), and a unit that goes in takes out
    // Its entries that wait. Those are all after the current one, so the loop sees every entry
    for (const o of opened) {
        o.tried = true;
        tryUnit(ctx, o.part, o.unit, attempt);
    }
    opened.length = 0;
}

/**
 * Warns once for every lock unit still open at the end of the file.
 * @param ctx The edit context.
 * @internal
 */
export function warnOpenUnits(ctx: EditContext) {
    for (const part of ctx.locks.openParts) {
        const units = ctx.parts[part].openUnits;
        const change = ctx.options.channelChanges.get(part);
        for (const [unit, open] of units) {
            // An Rx lock that no message needed since the last reset was never tried
            if (open.failedRouting === -1) continue;
            // The tuning units also run without an option, for the part's own tuning from the file
            // (or the key shift difference to the lead of its channel)
            let hasOption = true;
            if (unit === "fineTune")
                hasOption =
                    change !== undefined && fineTuneOf(change, 0) !== undefined;
            else if (unit === "keyShift")
                hasOption = typeof change?.midiParams?.keyShift === "number";
            // A drum key lock is open only after a map's drum setup or a step (see mapDrumWriteBacks and writeStep)
            const drumKey = /^drumKey(\d+):(\w+)$/.exec(unit);
            if (drumKey) {
                SpessaLog.warn(
                    `Part ${part} ends without its drum lock of key ${drumKey[1]} (${drumKey[2]}): a map's drum ` +
                        "setup changed it or it changed during the song, and the part had no channel of its own " +
                        "after it to get its value."
                );
                continue;
            }
            const what = hasOption
                ? `its ${unit} lock`
                : unit === "fineTune"
                  ? "the fine tune of its file"
                  : "its key shift difference to the lead of its channel";
            SpessaLog.warn(
                `Part ${part} ends without ${what}: no message could reach the part alone ` +
                    "before its first note or after the file or a modification changed it."
            );
        }
    }
}
