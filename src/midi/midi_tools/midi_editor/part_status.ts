import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import type { MIDIPatch } from "../../../soundbank/basic_soundbank/midi_patch";
import type { MIDISystem } from "../../../soundbank/types";
import { type MIDIController, MIDIControllers } from "../../enums";
import { MELODIC_MAP } from "../sysex_data";
import {
    acceptsBankLSB,
    acceptsBankMSB,
    isProtectedDrumPart,
    takesToneMap
} from "../state_tracker/part_rules";
import type { ChannelModification, EditContext, PartStatus } from "./types";
import {
    decideChannelParam,
    leadPart,
    outputSystem,
    parameterMeaning
} from "./edit_rules";
import { SpessaLog } from "../../../utils/loggin";
import { lockedPatch, locksBank, splitTune } from "./lock_units";

/**
 * Creates the edit state of a part at the start of the file.
 * @param change The part's options.
 * @returns The new state.
 */
export function createPartStatus(
    change: ChannelModification | undefined
): PartStatus {
    return {
        isFirstNoteOn: true,
        openUnits: new Map(),
        fineTuneWritten: false,
        rewritesPatch: false,
        needsLockedBank: locksBank(change)
    };
}

/**
 * The drum map, bank and program that a part with a locked patch or drum map has to play (see `wantedKit`).
 */
interface PartKit {
    /**
     * The drum map (`drumMap` MIDI parameter), undefined for any.
     */
    readonly drumMap: number | undefined;
    /**
     * The patch, undefined when nothing decides it: the file has no program for the drum or melodic part that the
     * locked drum map makes, or the options delete it.
     */
    readonly patch: MIDIPatch | undefined;
    /**
     * If the options lock the patch, otherwise it is the file's.
     */
    readonly isPatchLocked: boolean;
    /**
     * The bank selects that wait for the file's next program change, undefined without a {@link patch} of the file.
     * With a locked patch the edit deletes those program changes.
     */
    readonly nextBank:
        { readonly bankMSB: number; readonly bankLSB: number } | undefined;
    /**
     * The TONE MAP-0 NUMBER in effect with the patch, 0 when the edit deletes the file's.
     */
    readonly toneMap: number;
    /**
     * The TONE MAP-0 NUMBER that waits for the file's next program change, undefined like {@link nextBank}.
     */
    readonly nextToneMap: number | undefined;
}

/**
 * The kit the options and the file give a part, like {@link wantedTune} for the tuning. Nothing else decides it.
 * The drum map and the patch change each other in the synthesizer, so they are always worked out together:
 * - A locked patch decides if the part plays drums. A locked drum map only picks the map of a drum patch, and without
 *   one the patch stays on the map the file gives the part.
 * - With a locked drum map alone, the part plays the program it has in the file. The edit deletes the file's own drum
 *   map messages, which would select program 0, so only the source tracker knows that program.
 * @param ctx The edit context.
 * @param part The part.
 * @returns The kit, undefined for a part that locks neither.
 */
export function wantedKit(ctx: EditContext, part: number): PartKit | undefined {
    const change = ctx.options.channelChanges.get(part);
    const patch = lockedPatch(change);
    const system = outputSystem(ctx);
    const isXG = BankSelectHacks.isSystemXG(system);
    const source = ctx.source.parts[part];
    let drumMap = change?.midiParams?.drumMap;
    if (
        drumMap === "clear" ||
        // The part always plays drums
        (drumMap === MELODIC_MAP && isProtectedDrumPart(system, part))
    )
        drumMap = undefined;
    if (patch) {
        // XG and GM2 have no drum flag, the bank selects the drum kit there
        const isDrum =
            patch.isGMGSDrum ||
            (isXG && BankSelectHacks.selectsXGDrumKit(patch.bankMSB));
        if (drumMap === undefined || (drumMap !== MELODIC_MAP) !== isDrum) {
            // In XG and GM2 the bank alone makes it a drum part. XG picks a map with it when the file has none
            if (isDrum)
                drumMap =
                    source.drumMap ||
                    (isXG ? undefined : ctx.output.parts[part].drumMap || 1);
            else
                drumMap =
                    system === "gm2" || isProtectedDrumPart(system, part)
                        ? undefined
                        : MELODIC_MAP;
        }
        return {
            drumMap,
            patch: { ...patchSelection(patch, system), isGMGSDrum: isDrum },
            isPatchLocked: true,
            nextBank: undefined,
            toneMap: 0,
            nextToneMap: undefined
        };
    }
    if (drumMap === undefined) return undefined;
    const isDrum = isXG
        ? source.drumFlag ||
          BankSelectHacks.selectsXGDrumKit(source.programBankMSB)
        : drumMap !== MELODIC_MAP;
    // An XG file has no kit for the other kind of part, its bank would turn the part back at the next program change.
    // With a cleared patch the edit deletes the bank selects and program changes
    if (change?.patch === "clear" || isDrum !== (drumMap !== MELODIC_MAP))
        return {
            drumMap,
            patch: undefined,
            isPatchLocked: false,
            nextBank: undefined,
            toneMap: 0,
            nextToneMap: undefined
        };
    // A locked bank select wins over the file's, and a cleared one leaves the bank of a part without bank selects.
    // A damaged file can hold values above 127, which no message takes
    const bankValue = (cc: MIDIController, file: number, cleared: number) => {
        const lock = change?.controllers?.get(cc);
        return lock === "clear" ? cleared : (lock ?? file & 0x7f);
    };
    const clearedMSB =
        isXG && isDrum
            ? BankSelectHacks.getDrumBank(system)
            : BankSelectHacks.getDefaultBank(system);
    const bank = (bankMSB: number, bankLSB: number) => ({
        bankMSB: bankValue(MIDIControllers.bankSelect, bankMSB, clearedMSB),
        bankLSB: bankValue(MIDIControllers.bankSelectLSB, bankLSB, 0)
    });
    const keepsToneMap =
        decideChannelParam(ctx.options, part, { parameter: "toneMap0" }) ===
        "keep";
    return {
        drumMap,
        patch: {
            ...bank(source.programBankMSB, source.programBankLSB),
            program: source.patch.program & 0x7f,
            isGMGSDrum: isDrum
        },
        isPatchLocked: false,
        nextBank: bank(source.patch.bankMSB, source.patch.bankLSB),
        toneMap: keepsToneMap ? source.activeToneMap : 0,
        nextToneMap: keepsToneMap ? source.toneMap0 : 0
    };
}

/**
 * What a part doesn't have from its kit in the output.
 * @param ctx The edit context.
 * @param part The part.
 * @param kit The kit, see {@link wantedKit}.
 */
export function missingFromKit(ctx: EditContext, part: number, kit: PartKit) {
    const { system } = ctx.output;
    const has = ctx.output.parts[part];
    const isXG = BankSelectHacks.isSystemXG(system);
    const { drumMap, patch, nextBank, toneMap, nextToneMap } = kit;
    // A bank the part doesn't receive (any in GM, a melodic one on XG part 10) is not missing.
    // It would be written again and again
    const isMSBMissing = (value: number, wanted: number) =>
        value !== wanted && acceptsBankMSB(false, system, part, wanted);
    const isLSBMissing = (value: number, wanted: number) =>
        value !== wanted && acceptsBankLSB(false, system);
    // GS drum parts ignore the bank MSB
    const ignoresMSB = patch?.isGMGSDrum === true && !isXG;
    return {
        drumMap: drumMap !== undefined && has.drumMap !== drumMap,
        patch:
            patch !== undefined &&
            (has.patch.program !== patch.program ||
                isLSBMissing(has.programBankLSB, patch.bankLSB) ||
                (!ignoresMSB &&
                    isMSBMissing(has.programBankMSB, patch.bankMSB)) ||
                // The TONE MAP-0 NUMBER picks the map of bank LSB 0 there
                (!isXG &&
                    takesToneMap(patch) &&
                    patch.bankLSB === 0 &&
                    has.activeToneMap !== toneMap)),
        nextBank:
            nextBank !== undefined &&
            (isMSBMissing(has.patch.bankMSB, nextBank.bankMSB) ||
                isLSBMissing(has.patch.bankLSB, nextBank.bankLSB)),
        nextToneMap:
            !isXG && nextToneMap !== undefined && has.toneMap0 !== nextToneMap
    };
}

/**
 * The locked bank selects that a program change of a part would not play in the output, or that its last one didn't.
 * A bank the part doesn't receive (any in GM, a melodic one on XG part 10) is not missing, like in
 * {@link missingFromKit}.
 * @param ctx The edit context.
 * @param part The part.
 * @param at The bank selects that wait for the next program change, or the ones of the last one.
 */
export function missingBankLocks(
    ctx: EditContext,
    part: number,
    at: "next program" | "last program"
) {
    const missing = new Array<MIDIController>();
    const change = ctx.options.channelChanges.get(part);
    if (!locksBank(change)) return missing;
    const { system } = ctx.output;
    const has = ctx.output.parts[part];
    const isXG = BankSelectHacks.isSystemXG(system);
    const [bankMSB, bankLSB, toneMap] =
        at === "next program"
            ? [has.patch.bankMSB, has.patch.bankLSB, has.toneMap0]
            : [has.programBankMSB, has.programBankLSB, has.activeToneMap];
    const msb = change?.controllers?.get(MIDIControllers.bankSelect);
    if (
        typeof msb === "number" &&
        msb !== bankMSB &&
        acceptsBankMSB(false, system, part, msb) &&
        // GS drum parts ignore the bank MSB
        (isXG || !has.patch.isGMGSDrum)
    )
        missing.push(MIDIControllers.bankSelect);
    const lsb = change?.controllers?.get(MIDIControllers.bankSelectLSB);
    if (
        typeof lsb === "number" &&
        acceptsBankLSB(false, system) &&
        (lsb !== bankLSB ||
            // The TONE MAP-0 NUMBER would pick another map (see writeUnit)
            (!isXG && lsb === 0 && toneMap !== 0 && takesToneMap(has.patch)))
    )
        missing.push(MIDIControllers.bankSelectLSB);
    return missing;
}

/**
 * The program a part has in the output, with its locked bank selects in place of the ones it was selected with.
 * Everything else stays as the output has it, like in the synthesizer, which only puts the locked bank back.
 * @param ctx The edit context.
 * @param part The part.
 * @returns The kit, undefined if the part plays its locked bank already.
 */
export function lockedBankKit(
    ctx: EditContext,
    part: number
): PartKit | undefined {
    if (missingBankLocks(ctx, part, "last program").length === 0)
        return undefined;
    const controllers = ctx.options.channelChanges.get(part)?.controllers;
    const msb = controllers?.get(MIDIControllers.bankSelect);
    const lsb = controllers?.get(MIDIControllers.bankSelectLSB);
    const has = ctx.output.parts[part];
    // A damaged file can hold values above 127, which no message takes
    const bank = (bankMSB: number, bankLSB: number) => ({
        bankMSB: typeof msb === "number" ? msb : bankMSB & 0x7f,
        bankLSB: typeof lsb === "number" ? lsb : bankLSB & 0x7f
    });
    // The TONE MAP-0 NUMBER would pick another map than the locked bank LSB
    const locksMap = typeof lsb === "number";
    return {
        drumMap: undefined,
        patch: {
            ...bank(has.programBankMSB, has.programBankLSB),
            program: has.patch.program & 0x7f,
            isGMGSDrum: has.patch.isGMGSDrum
        },
        isPatchLocked: false,
        nextBank: bank(has.patch.bankMSB, has.patch.bankLSB),
        toneMap: locksMap ? 0 : has.activeToneMap,
        nextToneMap: locksMap ? 0 : has.toneMap0
    };
}

/**
 * The bank and program a locked patch selects in a system. A drum patch gets the drum bank of XG or GM2 there, one that
 * is on it already keeps its bank LSB. In XG a patch on the GM2 drum bank (120) keeps its bank too: the synthesizer
 * plays it, and applySnapshot gives a kit that was locked in GM2 no bank of its own.
 * @param patch The patch.
 * @param system The system.
 */
export function patchSelection(patch: MIDIPatch, system: MIDISystem) {
    // Best I can do is XG drums
    return BankSelectHacks.isSystemXG(system) &&
        patch.isGMGSDrum &&
        !(system === "xg"
            ? BankSelectHacks.isXGDrum(patch.bankMSB)
            : patch.bankMSB === BankSelectHacks.getDrumBank(system))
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
 * Checks if a part plays drums for the key shift: its drum flag is set, or on XG its bank selects a drum kit.
 * The output tracker has no sound bank lookup. The XG SFX kit (bank 126) off channel 10 leaves the flag off, but it
 * counts as drums here the way XG devices play it. The synth plays it melodic only with a sound bank that has no SFX
 * kit at bank 126.
 * An XG part on a drum map can still play a melodic bank, so the map doesn't decide it.
 * @param ctx The edit context.
 * @param part The part.
 */
export function isDrumPart(ctx: EditContext, part: number) {
    return (
        ctx.output.parts[part].drumFlag ||
        (outputSystem(ctx) === "xg" &&
            BankSelectHacks.selectsXGDrumKit(
                ctx.output.parts[part].programBankMSB
            ))
    );
}

/**
 * The key shift of a part's next note on in semitones: the relative key shift and the one for melodic parts,
 * plus the whole semitones of the fine tune the part gets (see wantedTune).
 * The semitones count only once the fine tune unit went in, not while it waits for a place since the first note.
 * A drum part ignores its fine tune, the semitones would only play other drums.
 * @param ctx The edit context.
 * @param part The part, -1 for none (no shift).
 */
export function noteShiftOf(ctx: EditContext, part: number) {
    const change = ctx.options.channelChanges.get(part);
    if (!change) return 0;
    const { keyShift = 0, melodicKeyShift = 0 } = change;
    if (isDrumPart(ctx, part)) return keyShift;
    const hasTune = ctx.parts[part].fineTuneWritten;
    return (
        keyShift +
        melodicKeyShift +
        (hasTune ? wantedTune(ctx, part).semitones : 0)
    );
}

/**
 * The relative fine tune of a part in cents: its own one and the one for melodic parts, which a drum part doesn't get.
 * @param ctx The edit context.
 * @param part The part.
 */
function relativeFineTune(ctx: EditContext, part: number) {
    const { fineTune = 0, melodicFineTune = 0 } =
        ctx.options.channelChanges.get(part) ?? {};
    return isDrumPart(ctx, part) ? fineTune : fineTune + melodicFineTune;
}

/**
 * Checks if the options set a part's fine tune, with a lock or a relative one.
 * @param ctx The edit context.
 * @param part The part.
 */
export function setsFineTune(ctx: EditContext, part: number) {
    return (
        typeof ctx.options.channelChanges.get(part)?.midiParams?.fineTune ===
            "number" || relativeFineTune(ctx, part) !== 0
    );
}

/**
 * The fine tune the options and the file give a part: the locked one or the file's, with the relative one added.
 * @param ctx The edit context.
 * @param part The part.
 */
export function wantedTune(ctx: EditContext, part: number) {
    const lock = ctx.options.channelChanges.get(part)?.midiParams?.fineTune;
    const relative = relativeFineTune(ctx, part);
    // The edit deletes the file's fine tunes for a clear, so the relative one goes on top of 0
    if (lock === "clear") return splitTune(relative);
    if (lock !== undefined) return splitTune(relative + lock);
    const file = fileFineTune(ctx, part);
    return relative === 0
        ? { semitones: 0, cents: file }
        : splitTune(relative + file);
}

/**
 * Checks if a part has another fine tune in the output than it needs now (see wantedTune).
 * @param ctx The edit context.
 * @param part The part.
 */
export function hasOtherFineTune(ctx: EditContext, part: number) {
    const { cents } = wantedTune(ctx, part);
    // The RPN and the GS part fine tune both have 8192 steps over 100 cents
    return (
        Math.round(cents * 81.92) !==
        Math.round(ctx.output.parts[part].fineTune * 81.92)
    );
}

/**
 * The value a part's fine tune or key shift unit writes, worked out from the options and the file when it is written
 * (see unitsOf):
 * - `fineTune`: with a fine tune option the part's tune without its whole semitones (they go into the note shifts),
 *   otherwise the file's fine tune of the part.
 * - `keyShift`: the locked key shift (0 when cleared, otherwise the file's), plus the part's note shift
 *   minus the note shift of the lead part of the channel it receives. The notes there get the lead's shift
 *   (see leadPart).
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
    if (unit === "fineTune") {
        const { cents } = wantedTune(ctx, part);
        if (setsFineTune(ctx, part)) return { value: cents, locked: true };
        return hasOtherFineTune(ctx, part)
            ? { value: cents, locked: false }
            : undefined;
    }
    const locked = ctx.options.channelChanges.get(part)?.midiParams?.keyShift;
    const source = ctx.source.parts[part];
    const base =
        typeof locked === "number"
            ? locked
            : locked === "clear"
              ? 0
              : source.keyShift;
    // The notes of the channel get the lead part's note shift, the part needs the difference to its own.
    // A drum part has no key shift for it (GS ignores it, XG turns it into a pitch change).
    // It plays the lead's shift and handleEvent warns
    const lead =
        source.rxChannel < 0
            ? -1
            : leadPart(ctx.options, ctx.source, source.rxChannel);
    // The lead's first note since the reset is still to come (handleEvent runs it after the other parts').
    // Its fine tune can move its note shift then.
    // The key shift waits open, the lead's first note opens it again.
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
    return value === Math.round(ctx.output.parts[part].keyShift)
        ? undefined
        : { value, locked: false };
}

/**
 * The file's current fine tune of a part in cents, which its relative fine tune is added to:
 * the source tracker's, or the complete value while the current event is the first half of a fine tune whose
 * second half follows (see `EditScan.completedHalves`), since the tracker has only that half.
 * @param ctx The edit context.
 * @param part The part.
 */
export function fileFineTune(ctx: EditContext, part: number) {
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
