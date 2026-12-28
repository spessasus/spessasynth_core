import * as BankSelectHacks from "../../bank_select_hacks";
import type * as AnalyzedMessage from "../analyzed_message";
import { MELODIC_MAP } from "../sysex_data";
import { drumSetupReaches } from "../state_tracker/part_rules";
import {
    channelParameterId,
    DRUM_MAP_PARAMETER,
    PART_PARAMETER_COUNT,
    PROGRAM_PARAMETER
} from "../state_tracker/part_parameters";
import type { TrackerResult } from "../state_tracker/midi_state_tracker";
import type { EditContext } from "./types";
import {
    canWriteRxLock,
    drumKeyOfUnit,
    drumKeyUnit,
    drumOption,
    lockedPatch,
    type LockUnit,
    type UnitWrite
} from "./lock_units";
import {
    hasOtherFineTune,
    isDrumPart,
    missingBankLocks,
    missingFromKit,
    setsFineTune,
    tuningUnitValue,
    wantedKit,
    warnOnce
} from "./part_status";
import { outputSystem } from "./edit_rules";
import { writeUnit } from "./write_for_part";

/**
 * Writes the locked bank selects of a part that it doesn't have in the output, for the program change that comes next.
 * A bank select works only with the program change after it, and the edit deletes the file's own.
 * @param ctx The edit context.
 * @param part The part that the program change reaches.
 * @internal
 */
export function writeBankLocks(ctx: EditContext, part: number) {
    if (
        part < 0 ||
        part >= ctx.parts.length ||
        ctx.options.clearedChannels.has(part)
    )
        return;
    for (const cc of missingBankLocks(ctx, part, "next program"))
        tryUnit(ctx, part, `controller${cc}`, "before");
}

/**
 * Writes the locked drum kits of the parts that wait for their first note, for a drum edit of the file that comes next.
 * A kit resets the drum values, so the ones the file sets before the first note are kept only when it goes in before
 * them. The first note writes only what the part doesn't have of its kit by then.
 * @param ctx The edit context.
 * @param parts The parts that the drum edit can reach.
 * @internal
 */
export function writeDrumKits(ctx: EditContext, parts: Iterable<number>) {
    // The setup of a cleared system goes in right before the song's first note.
    // Only a program change after it reads its User Drum Sets, so the kits wait and the file's drum edits before it are lost
    const setup = ctx.scan.clearedSystemSetup;
    if (setup && ctx.cursor.ticks < setup.ticks && ctx.options.userDrumParams)
        return;
    for (const part of parts) {
        if (
            ctx.parts[part]?.isFirstNoteOn !== true ||
            ctx.locks.unitOrder[part]?.has("patch") !== true
        )
            continue;
        const kit = wantedKit(ctx, part);
        if (
            kit?.patch?.isGMGSDrum ??
            (kit?.drumMap ?? MELODIC_MAP) !== MELODIC_MAP
        )
            tryUnit(ctx, part, "patch", "before");
    }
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
 * Tries to write a lock unit of a part, the only way a lock goes in:
 * - `first note`: right before the part's first note on after a reset (see startPart).
 *   Only this try may go on a channel the part shares with other parts.
 * - `before`: right before an event that reaches the part in the output, for a unit that is open,
 *   for a write back of the events written before the current event, or for a drum kit before the file's drum edits.
 * - `after`: right after the current event, which wrote the parameter in the output (a write back).
 *
 * An open unit is not tried again while the routing and the track are the same as at its last failed try,
 * nothing else decides where it can go, except a new value (see writeStep).
 * A unit that can't be placed is open after the try, one that goes in is not.
 * Nothing goes in after the last voice message of the file, another one would make the song longer.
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
    if (ctx.cursor.ticks > ctx.scan.lastVoiceTick) return;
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
        // The notes keep the lock's whole semitones then. They are in the part's note shifts already.
        // Without them the notes before and after would play at different shifts.
        // The cents come back with the unit's next try, or with the file's next fine tune (see retunedFineTune)
        if (unit === "fineTune" && !status.fineTuneWritten) {
            status.fineTuneWritten = true;
            // The part's whole semitones count in its note shift from now on.
            // The other parts of its channel need another key shift when it is their lead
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
 * is the first note of those of them that wait for one (it writes all of their units, see startPart)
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
        // A write can change the routing (a receive channel lock). The part's units after it see the new routing.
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
 * the locks of a part are written in that order, each on top of the ones before it. A later lock that writes an
 * earlier one's parameter is that order working as meant. The part's units after it that it overwrote (the drum values
 * after the patch's program change) open as usual.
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
        const isKit =
            parameter === DRUM_MAP_PARAMETER || parameter === PROGRAM_PARAMETER;
        keyShiftInput ||= isKit || parameter === channelParameterId("fineTune");
        const part = Math.floor(written / PART_PARAMETER_COUNT);
        const unit = ctx.locks.writeBackUnits[written];
        if (unit !== undefined) openUnit(ctx, part, unit, owner);
        // Drums don't get the global fine tune of a snapshot, so a part that starts or stops playing them needs another
        if (
            isKit &&
            ctx.locks.unitOrder[part]?.has("fineTune") === true &&
            !ctx.parts[part].isFirstNoteOn &&
            hasOtherFineTune(ctx, part)
        )
            openUnit(ctx, part, "fineTune", owner);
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
        const value = drumOption(drums, entry.key, entry.parameter);
        if (
            value !== undefined &&
            value !== "clear" &&
            !status.isFirstNoteOn &&
            drumSetupReaches(ctx.output.parts[part].drumMap, entry.drumMap)
        )
            parts.push(part);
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
    // Waiting already, or tried in this step.
    // Only the part's earlier lock opens a tried unit again. The tuning units open again for anything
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
    // The list grows while it goes (a lock can overwrite the part's later locks).
    // A unit that goes in takes out its entries that wait.
    // Those are all after the current one, so the loop sees every entry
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
            if (unit === "fineTune") hasOption = setsFineTune(ctx, part);
            else if (unit === "keyShift")
                hasOption = typeof change?.midiParams?.keyShift === "number";
            // A drum key lock is open only after a map's drum setup or a step (see mapDrumWriteBacks and writeStep)
            const drumKey = drumKeyOfUnit(unit);
            if (drumKey) {
                warnOnce(
                    ctx,
                    `open ${part} ${unit}`,
                    `Part ${part} ${ends} without its drum lock of key ${drumKey.key} (${drumKey.parameter}): a map's drum ` +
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
