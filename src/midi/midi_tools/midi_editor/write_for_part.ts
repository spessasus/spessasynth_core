import { gsBlockFor } from "../midi_utils/addresses";
import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import * as MIDIPatchTools from "../../midi_patch_tools";
import * as BankSelectHacks from "../../bank_select_hacks";
import { MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils/midi_utils";
import { takesToneMap, xgGroupBase } from "../state_tracker/part_rules";
import {
    findPlaceForPart,
    type PartPlacement,
    putForPart
} from "../place_for_part";
import type { ChannelModification, EditContext } from "./types";
import { canWriteRxLock, type LockUnit } from "./lock_units";
import {
    lockedBankKit,
    missingFromKit,
    tuningUnitValue,
    wantedKit,
    warnOnce
} from "./part_status";
import { outputSystem } from "./edit_rules";
import {
    type UnitForm,
    tuningForm,
    unitForm,
    parameterForm,
    bankMessages,
    patchForm
} from "./unit_form";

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
        ? gsBlockFor(part, devicePort) !== -1
        : part >= xgGroupBase(devicePort) &&
              part <= xgGroupBase(devicePort) + 0x3f;
}

/**
 * Writes one lock unit of a part around the current event, on the current track (see `findPlaceForPart`).
 * Only `tryUnit` calls it.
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
 * @internal
 */
export function writeUnit(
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
    // A cleared part's messages all go, the only lock it gets is Rx OFF.
    // It goes in only where another part plays a channel the cleared part receives in the output (see writeOpenUnits)
    const change: ChannelModification | undefined =
        ctx.options.clearedChannels.has(part)
            ? { midiParams: { rxChannel: -1 } }
            : ctx.options.channelChanges.get(part);
    if (!change) return true;
    if (unit === "patch") return writeKit(ctx, part, firstNote);
    const rx = change.midiParams?.rxChannel;
    if (unit === "rx" && typeof rx === "number" && !canWriteRxLock(part, rx)) {
        // The file's message stays (decideChannelParam keeps it)
        warnOnce(
            ctx,
            `rx lock ${part}`,
            `Can not lock the receive channel of ${part} to ${rx}: it is outside the part's group of 4 ports.`
        );
        return true;
    }
    // Only a pan turns random pan off. At the first note that is the center.
    // Later it is the pan the part has in the file, since a locked random pan deletes the file's pans.
    // A cleared pan has none, the part keeps what it has.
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
        // CC 126 and 127 also end the notes of the channel. That is fine at the first note.
        // It is also fine right after an event of the file that changed the poly mode, that one ended them already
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
 * Writes the drum map and the patch of a part (see {@link wantedKit}): what the part doesn't have in the output, and
 * a locked patch once after a reset in any case.
 *
 * Each message passes to the output tracker at once, so what it changes besides its own value shows up before the next
 * one is worked out, and nothing here has to know these side effects:
 * - A GS drum map puts the part back to the first kit and bank MSB 0, and resets the drum values, also one with the same
 *   map. So none may go in after the patch.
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
 * @param kit The kit, another one only for a locked bank select (see {@link lockedBankKit}).
 * @returns False if a message had no place. The ones before it stay, the next try writes only the rest.
 */
function writeKit(
    ctx: EditContext,
    part: number,
    firstNote: boolean,
    kit = wantedKit(ctx, part)
): boolean {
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
    let isForced =
        isPatchLocked &&
        ((status.isFirstNoteOn && !status.patchWritten) ||
            status.rewritesPatch);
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
        const written = write(
            patchForm(
                part,
                patch,
                sysEx,
                output.patch.bankLSB !== patch.bankLSB
            )
        );
        status.patchWritten ||= written && isPatchLocked;
        return written;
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
        // The map selected its first kit without a locked bank select. The kit has no patch to write after it here
        if (!patch) {
            const bankKit = lockedBankKit(ctx, part);
            return !bankKit || writeKit(ctx, part, firstNote, bankKit);
        }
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
 * Selects the program of a part again, with its locked bank selects (see `PartStatus.needsLockedBank`).
 * A bank select or TONE MAP-0 NUMBER of the file that waits for the next program change keeps waiting.
 * Called at the part's first note, and right after an event that selected a program with another bank later.
 * @param ctx The edit context.
 * @param part The part.
 * @internal
 */
export function writeProgramAgain(ctx: EditContext, part: number) {
    const kit = lockedBankKit(ctx, part);
    if (kit) writeKit(ctx, part, false, kit);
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
            // A lock can have no part System Exclusive in this system (a pitch wheel, a pressure, an XG fine tune).
            // Only its try at the first note goes on a channel other parts share (the placer warns once).
            // A later one would replace the values that the file or another part's lock set for those parts.
            // So such a lock stays open after a Reset All Controllers on a shared channel.
            // The part plays without it until it can be placed or the next reset. The end warning reports it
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
