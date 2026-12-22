import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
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
    PartControllerAddressMap
} from "../sysex_data";
import {
    drumSetupReaches,
    takesToneMap,
    xgGroupBase
} from "../state_tracker/part_rules";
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
    lockedChange,
    lockedPatch,
    setsFineTune,
    type LockUnit,
    type UnitWrite,
    unitsOf
} from "./lock_units";
import {
    isDrumPart,
    missingBankLocks,
    missingFromKit,
    patchSelection,
    tuningUnitValue,
    wantedKit,
    warnOnce
} from "./part_status";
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
     * If it is the part's own value from the file and not a lock of the options (a fine tune or key shift unit of a
     * part without that option, see tuningUnitValue). It never goes on a channel the part shares, not even at the
     * first note: the other parts there would get this part's value in place of theirs.
     */
    readonly unlocked?: boolean;
    /**
     * Builds the part System Exclusives in place of the encoder, for a message it doesn't write (the GS tone number).
     * @param devicePort The device port they are sent from, which addresses the part.
     * @param ticks The tick of the messages.
     */
    readonly partSysEx?: (devicePort: number, ticks: number) => MIDIMessage[];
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
 * @throws Error if `at` doesn't match the cursor.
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
    if (unit === "patch") return writeKit(ctx, part, firstNote);
    const rx = change.midiParams?.rxChannel;
    if (unit === "rx" && typeof rx === "number" && !canWriteRxLock(part, rx)) {
        // The file's message stays (decideChannelParam keeps it)
        SpessaLog.warn(
            `Can not lock the receive channel of ${part} to ${rx}: it is outside the part's group of 4 ports.`
        );
        return true;
    }
    // Only a pan turns random pan off. At the first note that is the center, later it is the pan the part has in the
    // File, since a locked random pan deletes the file's pans. A cleared pan has none, the part keeps what it has.
    // A damaged file can hold a pan above 127, which no message takes
    const pan = MIDIControllers.pan;
    const { controllers } = (
        change.controllers?.get(pan) === "clear" ? ctx.output : ctx.source
    ).parts[part];
    const form =
        unit === "randomPan" &&
        !firstNote &&
        change.midiParams?.randomPan === false
            ? unitForm(
                  {
                      controllers: new Map([
                          [pan, Math.min(127, controllers[pan] >> 7)]
                      ])
                  },
                  part,
                  `controller${pan}`,
                  system
              )
            : unitForm(change, part, unit, system);
    if (!form) return true;
    // The TONE MAP-0 NUMBER that the part got before the lock would still pick the map of a locked bank LSB of 0
    if (
        unit === `controller${MIDIControllers.bankSelectLSB}` &&
        !BankSelectHacks.isSystemXG(system) &&
        ctx.output.parts[part].toneMap0 !== 0
    ) {
        const toneMap = findPlace(
            ctx,
            part,
            parameterForm(part, "toneMap0", 0, system),
            unit,
            firstNote
        );
        if (!toneMap) return false;
        put(ctx, toneMap, part, unit);
    }
    const placement = findPlace(
        ctx,
        part,
        // CC 126 and 127 also end the notes of the channel. That is fine at the first note, and right after an event
        // Of the file that changed the poly mode, since that one ended them already
        unit === "polyMode" && !firstNote && !afterEvent && form.sysEx
            ? { ...form, hasChannelForm: false }
            : form,
        unit,
        firstNote
    );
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
 * The messages of a lock unit other than the kit, the fine tune and the key shift, worked out from the options.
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
                sysEx: undefined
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
            sysEx: undefined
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
        "drumMap" | "rxChannel" | "fineTune" | "keyShift"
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
 * Writes the drum map and the patch of a part (see {@link wantedKit}): what the part doesn't have in the output, and
 * a locked patch at the part's first note in any case.
 *
 * Each message passes to the output tracker at once, so what it changes besides its own value shows up before the next
 * one is worked out, and nothing here has to know these side effects:
 * - A GS drum map puts the part back to the first kit and bank 0, and resets the drum values. The SC-88Pro does that at
 *   every drum map, also one with the same map (verified on 88emu), so none may go in after the patch.
 * - The XG drum bank switches a melodic part to Drum Setup 2, so the patch goes in first there. That often leaves no
 *   drum map to write.
 * - A program change takes the bank selects that wait for one, they go in again after it.
 * - A melodic GS program change takes the TONE MAP-0 NUMBER, so the one of the kit goes in before it (0 for a locked
 *   patch) and the file's that waits for the next program change after it.
 * - A program change resets the drum values and takes the User Drum Set edits that wait for one. Only the locked drum
 *   values go in again (see openWrittenUnits and the limits of MIDIEditor).
 *
 * All messages have a part System Exclusive in GS and in XG, so they never go on a channel the part shares.
 * @param ctx The edit context.
 * @param part The part.
 * @param firstNote If it is the try at the part's first note (see {@link writeUnit}).
 * @returns False if a message had no place. The ones before it stay, the next try writes only the rest.
 */
function writeKit(ctx: EditContext, part: number, firstNote: boolean) {
    const kit = wantedKit(ctx, part);
    if (!kit) return true;
    const { drumMap, patch, isPatchLocked, nextBank, toneMap, nextToneMap } =
        kit;
    const status = ctx.parts[part];
    const output = ctx.output.parts[part];
    const system = outputSystem(ctx);
    const isXG = BankSelectHacks.isSystemXG(system);
    const sysEx = isXG ? "xg" : "gs";
    const write = (form: UnitForm) => {
        const placement = findPlace(ctx, part, form, "patch", firstNote);
        if (placement) put(ctx, placement, part, "patch");
        return placement !== undefined;
    };
    let isForced = isPatchLocked && (firstNote || status.rewritesPatch);
    const writePatch = () => {
        if (!patch || !(isForced || missingFromKit(ctx, part, kit).patch))
            return true;
        if (
            !isXG &&
            takesToneMap(patch) &&
            output.toneMap0 !== toneMap &&
            !write(parameterForm(part, "toneMap0", toneMap, system))
        )
            return false;
        SpessaLog.info(
            `%cSetting %c${part}%c to %c${MIDIPatchTools.toMIDIString(patch)}%c. Track num: %c${ctx.cursor.track}`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized
        );
        isForced = false;
        return write(
            patchForm(
                part,
                patch,
                sysEx,
                output.patch.bankLSB !== patch.bankLSB
            )
        );
    };

    if (isXG && patch?.isGMGSDrum && !writePatch()) return false;
    if (drumMap !== undefined && missingFromKit(ctx, part, kit).drumMap) {
        SpessaLog.info(
            `%cSetting the drum map of %c${part}%c to %c${drumMap}%c. Track num: %c${ctx.cursor.track}`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized
        );
        if (!write(parameterForm(part, "drumMap", drumMap, system)))
            return false;
    }
    if (!writePatch()) return false;
    if (
        nextToneMap !== undefined &&
        missingFromKit(ctx, part, kit).nextToneMap &&
        !write(parameterForm(part, "toneMap0", nextToneMap, system))
    )
        return false;
    return (
        nextBank === undefined ||
        !missingFromKit(ctx, part, kit).nextBank ||
        write({
            messages: bankMessages(nextBank),
            hasChannelForm: true,
            sysEx
        })
    );
}

/**
 * Writes the locked bank selects of a part that it doesn't have in the output, for the program change that comes next.
 * A bank select works only with the program change after it, and the edit deletes the file's own.
 * @param ctx The edit context.
 * @param part The part that the program change reaches.
 * @param attempt Right before or right after the current event.
 * @internal
 */
export function writeBankLocks(
    ctx: EditContext,
    part: number,
    attempt: "before" | "after"
) {
    if (
        part < 0 ||
        part >= ctx.parts.length ||
        ctx.options.clearedChannels.has(part)
    )
        return;
    for (const cc of missingBankLocks(ctx, part, "next program"))
        tryUnit(ctx, part, `controller${cc}`, attempt);
}

/**
 * Selects the program of a part again, with its locked bank selects (see `PartStatus.needsLockedBank`).
 * Called at the part's first note, and right after a part mode message later.
 * @param ctx The edit context.
 * @param part The part.
 * @param attempt Right before or right after the current event.
 * @internal
 */
export function writeProgramAgain(
    ctx: EditContext,
    part: number,
    attempt: "before" | "after"
) {
    if (missingBankLocks(ctx, part, "last program").length === 0) return;
    writeBankLocks(ctx, part, attempt);
    // Without a place for the bank selects the program change would do nothing
    if (missingBankLocks(ctx, part, "next program").length > 0) return;
    const { patch } = ctx.output.parts[part];
    const sysEx = BankSelectHacks.isSystemXG(outputSystem(ctx)) ? "xg" : "gs";
    const form = patchForm(part, patch, sysEx, false);
    const placement = findPlace(
        ctx,
        part,
        // The bank selects are there already
        { ...form, messages: form.messages.slice(-1) },
        "patch",
        true
    );
    if (placement) put(ctx, placement, part, "patch");
}

/**
 * Opens the kit of every part whose program or drum map an event of the file wrote, when the part doesn't have that
 * kit in the output. That happens when the edit deleted the event: a drum map message selects the first kit of its map.
 * Called after the output tracker processed the event. A part that waits for its first note gets its kit there.
 * @param ctx The edit context.
 * @param written The part parameters the event wrote in the file (see `TrackerResult.written`).
 * @internal
 */
export function openMovedKits(ctx: EditContext, written: readonly number[]) {
    // Another message after the last voice message would make the song longer
    if (written.length === 0 || ctx.cursor.ticks > ctx.scan.lastVoiceTick)
        return;
    for (const w of written) {
        const parameter = w % PART_PARAMETER_COUNT;
        if (parameter !== PROGRAM_PARAMETER && parameter !== DRUM_MAP_PARAMETER)
            continue;
        const part = Math.floor(w / PART_PARAMETER_COUNT);
        if (ctx.parts[part].isFirstNoteOn) continue;
        const kit = wantedKit(ctx, part);
        if (!kit) continue;
        const missing = missingFromKit(ctx, part, kit);
        // On a channel the part shares, no message can write its drum values again after the drum map reset them
        if (
            missing.drumMap &&
            !missing.patch &&
            !missing.nextBank &&
            !missing.nextToneMap &&
            !BankSelectHacks.isSystemXG(outputSystem(ctx)) &&
            ctx.locks.unitOrder[part]?.has("drums") === true &&
            !ctx.parts[part].openUnits.has("drums") &&
            ctx.output.parts[part].rxChannel >= 0 &&
            ctx.output.soleChannelOf(part) === undefined
        ) {
            warnOnce(
                ctx,
                `drum map ${part}`,
                `Part ${part} stays on its drum map: the file's drum map ${kit.drumMap} would reset the locked drum ` +
                    "values, and the part has no channel of its own to get them again."
            );
            continue;
        }
        if (Object.values(missing).includes(true))
            openUnit(ctx, part, "patch", undefined);
    }
}

/**
 * The message of a channel MIDI parameter that only a part System Exclusive sets.
 * @param part The part.
 * @param parameter The parameter.
 * @param value The value.
 * @param system The system the editor writes for.
 */
function parameterForm(
    part: number,
    parameter: "drumMap" | "toneMap0",
    value: number,
    system: MIDISystem
): UnitForm {
    return {
        messages: [
            () => ({ type: "Channel MIDI Param", part, parameter, value })
        ],
        hasChannelForm: false,
        sysEx: sysExSystemOf(system, PARAMETER_SYSEX[parameter])
    };
}

/**
 * The two bank selects.
 * @param bank The bank.
 */
function bankMessages(bank: {
    readonly bankMSB: number;
    readonly bankLSB: number;
}): PartMessage[] {
    return [
        (address) => ({
            type: "Controller Change",
            ...address,
            controller: MIDIControllers.bankSelect,
            value: bank.bankMSB
        }),
        (address) => ({
            type: "Controller Change",
            ...address,
            controller: MIDIControllers.bankSelectLSB,
            value: bank.bankLSB
        })
    ];
}

/**
 * The bank selects and the program change of a patch.
 * @param part The part.
 * @param patch The patch.
 * @param sysEx The system of the part System Exclusives. XG has a message for each value. GS has the tone number for the
 * bank MSB with the program, and the TONE MAP NUMBER for the bank LSB, which works like CC 32 right before the tone
 * number (verified on 88emu).
 * @param needsLSB If the part has another bank LSB, otherwise the GS tone number is enough.
 */
function patchForm(
    part: number,
    patch: MIDIPatch,
    sysEx: "gs" | "xg",
    needsLSB: boolean
): UnitForm {
    const banks = bankMessages(patch);
    return {
        messages: [
            ...banks,
            (address) => ({
                type: "Program Change",
                ...address,
                value: patch.program
            })
        ],
        hasChannelForm: true,
        sysEx,
        partSysEx:
            sysEx === "gs"
                ? (devicePort, ticks) => [
                      ...(needsLSB
                          ? MIDIUtils.fromAnalyzedMessage(banks[1]({ part }), {
                                ticks,
                                preferredSystem: "gs",
                                port: devicePort
                            })
                          : []),
                      MIDIMessage.systemExclusive(
                          ticks,
                          MIDIUtils.gsToneNumber(
                              part,
                              devicePort,
                              patch.bankMSB,
                              patch.program
                          )
                      )
                  ]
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
    const channelForm = (midiChannel: number, ticks: number) =>
        messages.flatMap((m) =>
            MIDIUtils.fromAnalyzedMessage(m({ channel: midiChannel }), {
                ticks,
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
                if (form.partSysEx) return form.partSysEx(devicePort, ticks);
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
                    ? "gs"
                    : requested;
            const rx = change.midiParams?.rxChannel;
            // A receive channel outside the part's group is not written, it only warns
            if (
                unit === "rx" &&
                typeof rx === "number" &&
                !canWriteRxLock(part, rx)
            )
                continue;
            const forms = new Array<UnitForm | undefined>();
            if (unit === "patch") {
                const patch = lockedPatch(change);
                if (patch)
                    forms.push(
                        patchForm(
                            part,
                            { ...patch, ...patchSelection(patch, system) },
                            "gs",
                            true
                        )
                    );
                const drumMap = change.midiParams?.drumMap;
                if (drumMap !== undefined && drumMap !== "clear")
                    forms.push(parameterForm(part, "drumMap", drumMap, system));
            } else if (unit === "fineTune" || unit === "keyShift") {
                // The fine tune always fits, a locked key shift must. The difference to the lead is clamped
                const keyShift = change.midiParams?.keyShift;
                if (unit === "fineTune" || typeof keyShift !== "number")
                    continue;
                forms.push(tuningForm(unit, keyShift, system, false));
            } else forms.push(unitForm(change, part, unit, system));
            for (const form of forms) {
                if (!form) continue;
                const { messages, hasChannelForm, sysEx } = form;
                for (const message of messages)
                    MIDIUtils.fromAnalyzedMessage(
                        message(
                            hasChannelForm ? { channel: part % 16 } : { part }
                        ),
                        {
                            preferredSystem: sysEx,
                            port: hasChannelForm ? 0 : part >> 4
                        }
                    );
            }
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
 * one's parameter is that order working as meant. The part's units after it that it overwrote (the drum values after the patch's program change) open as usual.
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
        // A melodic part has no drum parameters to reset, and the first note writes every drum lock.
        // After the last voice message (a program change can be a System Exclusive) they would make the song longer
        if (
            parameter === PROGRAM_PARAMETER &&
            ctx.locks.unitOrder[part]?.has("drums") === true &&
            !ctx.parts[part].isFirstNoteOn &&
            ctx.cursor.ticks <= ctx.scan.lastVoiceTick &&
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
 * Warns once for every lock unit that is still open at the end of the file, or at a reset, which starts the locks
 * over.
 * @param ctx The edit context.
 * @param resetTicks The tick of the reset, undefined for the end of the file.
 * @internal
 */
export function warnOpenUnits(ctx: EditContext, resetTicks?: number) {
    const ends =
        resetTicks === undefined
            ? "ends"
            : `gets to the reset at tick ${resetTicks}`;
    for (const part of ctx.locks.openParts) {
        // A part that played nothing since the last reset lost nothing (a key shift can wait for its first note)
        if (ctx.parts[part].isFirstNoteOn) continue;
        const units = ctx.parts[part].openUnits;
        const change = ctx.options.channelChanges.get(part);
        for (const [unit, open] of units) {
            // An Rx lock that no message needed since the last reset was never tried
            if (open.failedRouting === -1) continue;
            // The tuning units also run without an option, for the part's own tuning from the file
            // (or the key shift difference to the lead of its channel)
            let hasOption = true;
            if (unit === "fineTune") hasOption = setsFineTune(change);
            else if (unit === "keyShift")
                hasOption = typeof change?.midiParams?.keyShift === "number";
            // A drum key lock is open only after a map's drum setup or a step (see mapDrumWriteBacks and writeStep)
            const drumKey = /^drumKey(\d+):(\w+)$/.exec(unit);
            if (drumKey) {
                warnOnce(
                    ctx,
                    `open ${part} ${unit}`,
                    `Part ${part} ${ends} without its drum lock of key ${drumKey[1]} (${drumKey[2]}): a map's drum ` +
                        "setup changed it or it changed during the song, and the part had no channel of its own " +
                        "after it to get its value."
                );
                continue;
            }
            // The patch unit has the drum map too
            const option =
                unit === "patch" && !lockedPatch(change) ? "drumMap" : unit;
            const what = hasOption
                ? `its ${option} lock`
                : unit === "fineTune"
                  ? "the fine tune of its file"
                  : "its key shift difference to the lead of its channel";
            warnOnce(
                ctx,
                `open ${part} ${unit}`,
                `Part ${part} ${ends} without ${what}: no message could reach the part alone ` +
                    "before its first note or after the file or a modification changed it."
            );
        }
    }
}
