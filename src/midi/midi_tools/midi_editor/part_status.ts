import { MIDIControllers } from "../../enums";
import { MELODIC_MAP } from "../sysex_data";
import { defaultDrumMap } from "../state_tracker/part_rules";
import type { MIDIMessage } from "../../midi_message";
import type { ParameterCC } from "../state_tracker/controller_rules";
import type { ChannelModification, EditContext, PartStatus } from "./types";
import { leadPart, outputSystem, parameterMeaning } from "./edit_rules";
import { SpessaLog } from "../../../utils/loggin";
import { fineTuneOf } from "./lock_units";

/**
 * Creates the edit state of a part at the start of the file.
 * @param change The part's options, if it is modified.
 * @returns The new state.
 */
export function createPartStatus(
    change: ChannelModification | undefined
): PartStatus {
    return {
        isFirstNoteOn: true,
        openUnits: new Map(),
        fineTuneWritten: false,
        // The options delete program changes, drum map messages or bank selects of this part
        followsDrumMap:
            change !== undefined &&
            (change.patch !== undefined ||
                change.midiParams?.drumMap !== undefined ||
                change.controllers?.get(MIDIControllers.bankSelect) !==
                    undefined),
        outputDrumMap: undefined,
        outputBankMSB: undefined
    };
}

/**
 * Checks if a part plays drums for the key shift: its drum flag is set, or on XG its drum map is not melodic.
 * The output tracker has no sound bank lookup. The XG SFX kit (bank 126) off channel 10 leaves the flag off, but it
 * counts as drums here the way XG devices play it (it has Drum Setup 2). The synth plays it melodic only with a sound
 * bank that has no SFX kit at bank 126.
 * @param ctx The edit context.
 * @param part The part.
 */
export function isDrumPart(ctx: EditContext, part: number) {
    return (
        ctx.output.parts[part].drumFlag ||
        (outputSystem(ctx) === "xg" &&
            ctx.output.parts[part].drumMap !== MELODIC_MAP)
    );
}

/**
 * The key shift of a part's next note on in semitones: the relative key shift,
 * plus the whole semitones of the fine tune the part gets (see fineTuneOf).
 * The semitones count only once the fine tune unit went in, not while it waits for a place since the first note.
 * @param ctx The edit context.
 * @param part The part, -1 for none (no shift).
 */
export function noteShiftOf(ctx: EditContext, part: number) {
    const change = ctx.options.channelChanges.get(part);
    if (!change) return 0;
    const tune = fineTuneOf(change, fileFineTune(ctx, part));
    return (
        (change.keyShift ?? 0) +
        (tune === undefined || !ctx.parts[part].fineTuneWritten
            ? 0
            : Math.trunc(tune / 100))
    );
}

/**
 * The value a part's fine tune or key shift unit writes, worked out from the options and the file when it is written
 * (decision 3, see unitsOf):
 * - `fineTune`: with a fine tune option the part's tune without its whole semitones (they go into the note shifts),
 *   otherwise the file's fine tune of the part.
 * - `keyShift`: the locked key shift (0 when cleared, otherwise the file's), plus the part's note shift minus the
 *   note shift of the lead part of the channel it receives. The notes there get the lead's shift (see leadPart).
 * A value the options don't lock is written only where the part has another one in the output, compared at the
 * message's resolution (otherwise rounding would write it every time the unit opens).
 * @param ctx The edit context.
 * @param part The part.
 * @param unit The unit.
 * @returns The value and whether the options lock it, undefined when the unit writes nothing, or `wait` for a key
 * shift whose lead still waits for its first note (the unit stays open).
 */
export function tuningUnitValue(
    ctx: EditContext,
    part: number,
    unit: "fineTune" | "keyShift"
) {
    const change = ctx.options.channelChanges.get(part);
    const output = ctx.output.parts[part];
    if (unit === "fineTune") {
        const file = fileFineTune(ctx, part);
        const tune = change && fineTuneOf(change, file);
        if (tune !== undefined) return { value: tune % 100, locked: true };
        // The RPN and the GS part fine tune both have 8192 steps over 200 cents
        return Math.round(file * 81.92) === Math.round(output.fineTune * 81.92)
            ? undefined
            : { value: file, locked: false };
    }
    const locked = change?.midiParams?.keyShift;
    const source = ctx.source.parts[part];
    const base =
        typeof locked === "number"
            ? locked
            : locked === "clear"
              ? 0
              : source.keyShift;
    // The notes of the channel get the lead part's note shift, the part needs the difference to its own.
    // A drum part has no key shift for it (GS ignores it, XG turns it into a pitch change), it plays the lead's
    // Shift and handleEvent warns
    const lead =
        source.rxChannel < 0
            ? -1
            : leadPart(ctx.options, ctx.source, source.rxChannel);
    // The lead's first note since the reset is still to come (handleEvent runs it after the other parts'), its fine
    // Tune can move its note shift then. The key shift waits open, the lead's first note opens it again.
    // Without tuning units every note shift is 0, there is nothing to wait for
    if (
        ctx.options.tuningUnits &&
        lead !== -1 &&
        lead !== part &&
        ctx.parts[lead].isFirstNoteOn
    )
        return "wait";
    const difference =
        lead === -1 || lead === part || isDrumPart(ctx, part)
            ? 0
            : noteShiftOf(ctx, part) - noteShiftOf(ctx, lead);
    // The message holds -64 to 63 semitones, a locked value or the file's goes in as it is.
    // A difference is limited to what the GS and XG parts take (-24 to 24, the part messages and the coarse tune RPN)
    const wanted = base + difference;
    const value =
        difference === 0
            ? Math.max(-64, Math.min(63, wanted))
            : Math.max(-24, Math.min(24, wanted));
    if (difference !== 0 && value !== wanted)
        warnOnce(
            ctx,
            `key shift range ${part}`,
            `Part ${part} needs a key shift of ${wanted} semitones to play its own shift on channel ` +
                `${source.rxChannel} with part ${lead}, parts take -24 to 24. It plays ${value}.`
        );
    if (typeof locked === "number") return { value, locked: true };
    return value === Math.round(output.keyShift)
        ? undefined
        : { value, locked: false };
}

/**
 * The file's current fine tune of a part in cents, which its relative fine tune is added to:
 * the source tracker's, or the complete value while the current event is the first half of a fine tune whose
 * second half follows (see `EditScan.completedHalves`), since the tracker has only that half.
 * 0 when the options clear the part's fine tune, the edit deletes the file's fine tunes then.
 * @param ctx The edit context.
 * @param part The part.
 */
export function fileFineTune(ctx: EditContext, part: number) {
    if (ctx.options.channelChanges.get(part)?.midiParams?.fineTune === "clear")
        return 0;
    const tracked = ctx.source.parts[part];
    const e = ctx.cursor.fileEvent;
    const half = e && ctx.scan.completedHalves.get(e);
    if (half === undefined) return tracked.fineTune;
    // Only the parts that read the half as a fine tune
    const data = parameterMeaning(tracked);
    return ctx.source.receiversOf(half.channel).includes(part) &&
        data.type === "Channel MIDI Param" &&
        data.parameter === "fineTune"
        ? half.value
        : tracked.fineTune;
}

/**
 * Logs a warning once per edit.
 * @param ctx The edit context.
 * @param key What the warning is about, the same key warns once.
 * @param message The warning.
 */
export function warnOnce(ctx: EditContext, key: string, message: string) {
    if (ctx.warnings.has(key)) return;
    ctx.warnings.add(key);
    SpessaLog.warn(message);
}

/**
 * The drum map a part has in the edited file.
 * The source tracker has it, except for a part whose drum map the editor follows itself
 * (see `followsDrumMap` in the channel state).
 * @param ctx The edit context.
 * @param part The part, with the port offset.
 */
export function partDrumMap(ctx: EditContext, part: number) {
    const status = ctx.parts[part];
    return status.followsDrumMap
        ? (status.outputDrumMap ?? defaultDrumMap(outputSystem(ctx), part))
        : ctx.source.parts[part].drumMap;
}

/**
 * The N/RPN selection after a reset or Reset All Controllers: null, so there is nothing to delete.
 * The scan tracks the selection events no data entry has read yet with it, per controller.
 * Some MIDIs send param MSB once and then set via LSB only, like:
 * MSB,
 * LSB,
 * Data,
 * LSB,
 * Data,
 * And even though it violates MIDI 1.0, it works...
 * So a selection is only deleted with the first data entry that reads it (see `EditScan.deletedSelections`),
 * later data entries don't read it again.
 * RPN and NRPN selections are separate, the synth remembers all 4 (MSB and LSB for both).
 * @returns No unread selection event for any controller.
 */
export function nullSelection(): Record<ParameterCC, MIDIMessage | undefined> {
    return {
        [MIDIControllers.registeredParameterMSB]: undefined,
        [MIDIControllers.registeredParameterLSB]: undefined,
        [MIDIControllers.nonRegisteredParameterMSB]: undefined,
        [MIDIControllers.nonRegisteredParameterLSB]: undefined
    };
}
