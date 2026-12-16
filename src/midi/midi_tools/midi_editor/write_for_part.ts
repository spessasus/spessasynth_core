import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { MIDI_DRUM_CHANNEL } from "../../../synthesizer/audio_engine/synth_constants";
import * as MIDIPatchTools from "../../../soundbank/basic_soundbank/midi_patch_tools";
import type { MIDIPatch } from "../../../soundbank/basic_soundbank/midi_patch";
import type { MIDISystem } from "../../../soundbank/types";
import type { ChannelMIDIParameter } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import { type MIDIController, MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import type * as AnalyzedMessage from "../analyzed_message";
import type { DrumParameter } from "../../types";
import {
    CHANNEL_MESSAGE_PARAMETERS,
    MELODIC_MAP,
    PartControllerAddressMap
} from "../sysex_data";
import { applyProgramChange, xgGroupBase } from "../state_tracker/part_rules";
import { PART_PARAMETER_COUNT } from "../state_tracker/part_parameters";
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
    fineTuneOf,
    type LockUnit,
    type UnitWrite,
    unitsOf
} from "./lock_units";
import { partDrumMap } from "./channel_status";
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

// The part System Exclusives of the channel MIDI parameters in the encoder.
// The XG part has no fine tune, and the pressure and the pitch wheel are channel messages only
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
    dryLevel: { xg: true }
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
 * @returns False if nothing could carry the unit there.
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
    const change = ctx.options.channelChanges.get(part);
    if (!change) return true;
    const system = outputSystem(ctx);
    if (unit === "patch")
        return writePatch(ctx, part, change.patch, system, firstNote);
    const rx = change.midiParams?.rxChannel;
    if (
        unit === "rx" &&
        typeof rx === "number" &&
        !canWriteRxLock(system, part, rx)
    ) {
        // The file's message stays (decideChannelParam keeps it)
        SpessaLog.warn(
            `Can not lock the receive channel of ${part} to ${rx}: the part's port can not address it.`
        );
        return true;
    }
    const status = ctx.channels[part];
    // The file's fine tune is followed per channel. A part that hears another channel through Rx adds its relative
    // Tune to its own channel's tune, not to the one it hears
    const fileFineTune = status.fileFineTune;
    const form = unitForm(change, part, unit, system, fileFineTune);
    if (!form) return true;
    const placement = findPlace(ctx, part, form, unit, firstNote);
    if (!placement) return false;
    put(ctx, placement, part, unit);
    // The unit writes only the cents, the whole semitones go into the note shifts (see noteKeyShift).
    // Those work per channel for now: the notes of the part's own channel get them. A part that receives another
    // Channel plays its notes without the semitones then. It is checked when the unit goes in and again when the
    // Routing changes (see warnSemitones), once per part
    if (unit === "fineTune" && !status.semitonesWarned) {
        const semitones = Math.trunc(
            (fineTuneOf(change, fileFineTune) ?? 0) / 100
        );
        if (semitones === 0) ctx.locks.semitones.delete(part);
        else {
            ctx.locks.semitones.set(part, semitones);
            warnSemitones(ctx, part);
        }
    }
    // A locked bank select replaces the file's, the next program change uses it
    const bankMSB = change.controllers?.get(MIDIControllers.bankSelect);
    if (
        unit === `controller${MIDIControllers.bankSelect}` &&
        typeof bankMSB === "number"
    )
        status.outputBankMSB = bankMSB;
    // A locked drum map is tracked like the file's
    const drumMap = change.midiParams?.drumMap;
    if (unit === "drumMap" && typeof drumMap === "number")
        status.outputDrumMap = drumMap;
    return true;
}

/**
 * Warns once per part when a part whose written fine tune has whole semitones receives another channel in the output.
 * It plays that channel's notes without them, the semitones go into the notes of its own channel (see noteKeyShift).
 * @param ctx The edit context.
 * @param part The part to check, or undefined for every part in `LockState.semitones` (after a routing change).
 * @internal
 */
export function warnSemitones(ctx: EditContext, part?: number) {
    const semitones = ctx.locks.semitones;
    for (const [p, count] of semitones) {
        if (part !== undefined && p !== part) continue;
        const received = ctx.output.parts[p].rxChannel;
        if (received === p || received === -1) continue;
        SpessaLog.warn(
            `Part ${p} receives channel ${received}, so it plays without the ${count} semitones ` +
                "of its fine tune (they go into the notes of its own channel)."
        );
        ctx.channels[p].semitonesWarned = true;
        semitones.delete(p);
    }
}

/**
 * The messages of a lock unit other than the patch, worked out from the options and the file.
 * @param change The part's options.
 * @param part The part.
 * @param unit The unit.
 * @param system The system the editor writes for.
 * @param fileFineTune The file's current fine tune of the part's channel in cents.
 * @returns The form, or undefined when the unit writes nothing.
 */
function unitForm(
    change: ChannelModification,
    part: number,
    unit: Exclude<LockUnit, "patch">,
    system: MIDISystem,
    fileFineTune: number
): UnitForm | undefined {
    switch (unit) {
        case "fineTune": {
            const tune = fineTuneOf(change, fileFineTune);
            if (tune === undefined) return undefined;
            // The whole semitones go into the note shifts instead (see writeUnit)
            const value = tune % 100;
            return {
                messages: [
                    (address) => ({
                        type: "Channel MIDI Param",
                        ...address,
                        parameter: "fineTune",
                        value
                    })
                ],
                hasChannelForm: true,
                // The encoder would write the GS one for XG
                sysEx: system === "xg" ? undefined : "gs"
            };
        }

        case "drums": {
            const drums = change.drumParams;
            if (!drums || drums === "clear") return undefined;
            // Match the synthesizer's drum pitch resolution:
            // XG and the SC-55 map (bank LSB 1) use 100 cents, otherwise 50 cents
            const drumPitchStep =
                system === "xg" ||
                (change.patch !== undefined &&
                    change.patch !== "clear" &&
                    change.patch.bankLSB === 1)
                    ? 1
                    : 0.5;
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
                    messages.push(
                        (address) =>
                            ({
                                type: "Channel Drum Setup",
                                // Drum setups are channel messages only (NRPN), it is never built for a part
                                ...address,
                                key,
                                parameter,
                                value
                            }) as AnalyzedMessage.ChannelDrumSetup
                    );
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
            const message: AnalyzedMessage.ChannelMIDIParam = {
                type: "Channel MIDI Param",
                part,
                parameter: "rxChannel",
                // GS writes the receive channel as a channel on the part's port, XG absolute
                value: value === -1 || system === "xg" ? value : value % 16,
                relative: system !== "xg"
            };
            return {
                messages: [() => message],
                hasChannelForm: false,
                sysEx: system === "xg" ? "xg" : "gs"
            };
        }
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
        "rxChannel" | "fineTune"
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
 * The drum map they give the part is kept in the part's state, as the source tracker does not see them.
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
    const status = ctx.channels[part];
    const isXG = BankSelectHacks.isSystemXG(system);
    let drumMode: number | undefined;
    if (patch.isGMGSDrum && !isXG && part % 16 !== MIDI_DRUM_CHANNEL)
        drumMode = 1;
    // A melodic patch on a drum part turns the drums off
    else if (
        !patch.isGMGSDrum &&
        !isXG &&
        partDrumMap(ctx, part) !== MELODIC_MAP
    )
        drumMode = MELODIC_MAP;
    const { bankMSB, bankLSB, program } = patchSelection(patch, system);
    const selection = findPlace(
        ctx,
        part,
        patchForm(bankMSB, bankLSB, program, isXG),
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
        // Track it, so the file's drum map edits for the map get checked against this part
        status.outputDrumMap = drumMode;
    }
    if (isXG && patch.isGMGSDrum)
        SpessaLog.info(
            `%cAdding XG Drum change on track %c${ctx.cursor.track}`,
            ConsoleColors.recognized,
            ConsoleColors.value
        );
    put(ctx, selection, part, "patch");
    // The program change switches the XG drum setup like the file's own
    status.outputDrumMap = applyProgramChange(
        {
            bankMSB,
            bankLSB,
            program,
            isGMGSDrum: patch.isGMGSDrum
        },
        system,
        part,
        partDrumMap(ctx, part),
        program
    );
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
 * @param bankMSB The bank select MSB.
 * @param bankLSB The bank select LSB.
 * @param program The program.
 * @param isXG If the system is XG, the only one with a part program change.
 */
function patchForm(
    bankMSB: number,
    bankLSB: number,
    program: number,
    isXG: boolean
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
        // GS sets the program only with the bank (the tone number), which the encoder doesn't write
        sysEx: isXG ? "xg" : undefined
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
    // The channel of the shared form when the place is on it
    let sharedChannel = -1;
    const track = ctx.cursor.track;
    const placement = findPlaceForPart(
        ctx.placer,
        part,
        {
            channel: hasChannelForm ? channelForm : undefined,
            sysEx: (devicePort, ticks) => {
                if (sysEx === undefined) return undefined;
                // GS addresses the parts of the port and its pair, XG the group of 4 ports
                const reaches =
                    sysEx === "gs"
                        ? MIDIUtils.gsBlockFor(part, devicePort) !== -1
                        : part >= xgGroupBase(devicePort) &&
                          part <= xgGroupBase(devicePort) + 0x3f;
                if (!reaches) return undefined;
                return messages.flatMap((m) =>
                    MIDIUtils.fromAnalyzedMessage(m({ part }), {
                        ticks,
                        preferredSystem: sysEx,
                        port: devicePort
                    })
                );
            },
            // Only the first note's try goes on a channel other parts share. A later one would give them this part's
            // Lock after the file (or another part's lock) set their own value.
            // So a locked pitch wheel, pressure or controller with no part System Exclusive stays open after a Reset All
            // Controllers on a shared channel, and the part plays without it until it can be placed or the next reset.
            // The end warning reports it
            shared:
                firstNote && hasChannelForm
                    ? (midiChannel, ticks) => {
                          sharedChannel = midiChannel;
                          return channelForm(midiChannel, ticks);
                      }
                    : undefined,
            // Every unit of the part's first note goes on the channel the part shares before the part's own System
            // Exclusive, so the other parts on that channel get the lock too, and the editor warns once per part.
            // It stays that way while the note shifts (the key shift, the fine tune's semitones) work per channel.
            // The part's own System Exclusive can only go first once each part that hears a channel has its own
            // Note shifts
            sharedFirst: firstNote,
            parameter: unit
        },
        track,
        ctx.cursor.ticks
    );
    if (!placement || sharedChannel === -1) return placement;
    const channel = (ctx.placer.ports.offset(track) ?? 0) + sharedChannel;
    const others = ctx.output.receiversOf(channel).filter((p) => p !== part);
    if (others.length === 0) return placement;
    // The placer warns once per key, when the messages go in
    return {
        ...placement,
        warning: {
            key: `first note ${part}`,
            message:
                `Part ${part} gets its locks at its first note on channel ${channel}, so the other parts on that ` +
                `channel (${others.join(", ")}) get them too.`
        }
    };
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
            // A receive channel the part's port can't express is not written, it only warns
            if (
                unit === "rx" &&
                typeof rx === "number" &&
                !canWriteRxLock(system, part, rx)
            )
                continue;
            let form: UnitForm | undefined;
            if (unit === "patch") {
                if (!change.patch || change.patch === "clear") continue;
                const { bankMSB, bankLSB, program } = patchSelection(
                    change.patch,
                    system
                );
                form = patchForm(bankMSB, bankLSB, program, false);
            } else form = unitForm(change, part, unit, system, 0);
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
 * nothing else decides where it can go. A unit that can't be placed is open after the try, one that goes in is not.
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
    const status = ctx.channels[part];
    const track = ctx.cursor.track;
    const open = status.openUnits.get(unit);
    if (open?.failedRouting === locks.routing && open.failedTrack === track)
        return;
    // The routing before the try: an rx unit that goes in changes it, the part's other units then try again
    const routing = locks.routing;
    if (
        writeUnit(
            ctx,
            part,
            unit,
            attempt === "after" ? "after" : "before",
            attempt === "first note"
        )
    ) {
        // It stays true when a later write opens the unit again and the unit can't go back in.
        // The notes keep the lock's whole semitones then. They are in the part's note shifts already, and without
        // Them the notes before and after would play at different shifts. The cents come back with the unit's
        // Next try, or with the next fine tune of the file that retune rewrites
        if (unit === "fineTune") status.fineTuneWritten = true;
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
    if (open) {
        open.failedRouting = routing;
        open.failedTrack = track;
    } else
        status.openUnits.set(unit, {
            failedRouting: routing,
            failedTrack: track
        });
    locks.openParts.add(part);
}

/**
 * Tries the open lock units of the parts an event reaches in the output right before it (see {@link tryUnit}).
 * @param ctx The edit context.
 * @param parts The parts the event reaches in the output.
 * @param skip A part to leave out, the one whose first note this event is (it writes all of its units).
 * @internal
 */
export function writeOpenUnits(
    ctx: EditContext,
    parts: readonly number[],
    skip = -1
) {
    const locks = ctx.locks;
    for (const part of parts) {
        if (part === skip || !locks.openParts.has(part)) continue;
        const status = ctx.channels[part];
        // A write can change the routing (a receive channel lock). The part's units after it see the new routing,
        // A unit before it that failed gets its next try at the next event that reaches the part
        for (const unit of status.openUnits.keys())
            tryUnit(ctx, part, unit, "before");
    }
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
    const locks = ctx.locks;
    const opened = locks.opened;
    for (const written of result.written) {
        const unit = locks.writeBackUnits[written];
        if (unit === undefined) continue;
        const part = Math.floor(written / PART_PARAMETER_COUNT);
        const order = locks.unitOrder[part];
        const ownPart = owner?.part === part;
        if (
            ownPart &&
            (order?.get(unit) ?? -1) <= (order?.get(owner.unit) ?? -1)
        )
            continue;
        if (unit === "rx") {
            const value =
                ctx.options.channelChanges.get(part)?.midiParams?.rxChannel;
            if (
                typeof value !== "number" ||
                !canWriteRxLock(outputSystem(ctx), part, value)
            )
                continue;
        }
        // Waiting already, or tried in this step. Only the part's earlier lock opens a tried unit again
        if (
            opened.some(
                (o) =>
                    o.part === part && o.unit === unit && (!o.tried || !ownPart)
            )
        )
            continue;
        opened.push({ part, unit, tried: false });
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
        const units = ctx.channels[part].openUnits;
        for (const unit of units.keys())
            SpessaLog.warn(
                `Part ${part} ends without its ${unit} lock: no message could reach the part alone ` +
                    "before its first note or after the file changed it."
            );
    }
}
