import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import type { MIDIMessage } from "../../midi_message";
import type { MIDISystem } from "../../types";
import * as MIDIUtils from "../midi_utils/midi_utils";
import type { EditContext } from "./types";
import type { EditStep } from "./edit_steps";
import { setsEffects } from "./edit_options";
import type { decideReset } from "./edit_rules";
import { generateSetup, setupPlacement } from "./generate_setup";
import { locksBank } from "./lock_units";
import { openRxUnits, warnOpenUnits } from "./open_units";
import { warnOnce } from "./part_status";

/**
 * The warning for a reset that the edit adds or puts in place of a GM one, when it is XG only because of XG effects
 * that start later in the song.
 * @param steps The steps of the edit.
 * @param system The system of the reset.
 * @returns The warning, undefined if there is nothing to warn about.
 */
export function lateXGWarning(steps: readonly EditStep[], system: MIDISystem) {
    if (system !== "xg" || steps[0].options.fallbackReset !== undefined) return;
    const first = steps.find((step) => setsEffects(step.options, "xg"));
    if (first === undefined || first.ticks === 0) return;
    return `The XG effects at tick ${first.ticks} need an XG reset, so the song plays in XG before them too.`;
}

/**
 * Handles a system reset in the file: deletes it when the system is cleared,
 * replaces it in place when another system is requested, then tracks it.
 * A meaningful reset gets the setup right after it, a meaningful GM reset is replaced first.
 * @param ctx The edit context.
 * @param e The reset event.
 * @param system The system the reset switches to.
 * @param decision What the edit does with it (see decideReset).
 */
export function handleReset(
    ctx: EditContext,
    e: MIDIMessage,
    system: MIDISystem,
    decision: ReturnType<typeof decideReset>
) {
    if (decision === "delete") {
        // Delete every reset. The locked setup is inserted
        // Before the first note on without any reset.
        SpessaLog.info("%cSystem reset cleared, removing!", ConsoleColors.info);
        ctx.cursor.deleteCurrent();
        // Do not track
        return;
    }
    const requested = ctx.options.midiParams?.system;
    // Track with the requested system, the file's reset is replaced with it (or already was it)
    const tracked =
        requested === undefined || requested === "clear" ? system : requested;
    if (decision === "replace") {
        SpessaLog.info(
            `%cReplacing ${system.toUpperCase()} reset with ${tracked.toUpperCase()}!`,
            ConsoleColors.info
        );
        ctx.cursor.replaceCurrent(MIDIUtils.reset(e.ticks, tracked));
    }
    trackReset(ctx, tracked);
    if (!ctx.scan.meaningfulResets.has(e)) return;

    // A meaningful GM reset is replaced in place with the GM replacement,
    // GM mode ignores the bank selects and NRPN of the setup
    const written = tracked === "gm" ? ctx.options.gmReplacement : tracked;
    if (written !== tracked) {
        SpessaLog.info(
            `%cReplacing meaningful GM reset with ${written.toUpperCase()}!`,
            ConsoleColors.info
        );
        const warning = lateXGWarning(ctx.steps, written);
        if (warning !== undefined) warnOnce(ctx, "late XG", warning);
        ctx.cursor.replaceCurrent(MIDIUtils.reset(e.ticks, written));
    }
    const track = ctx.cursor.track;
    const index = ctx.cursor.index + 1;
    SpessaLog.info(
        `%cInserting after reset detected on track %c${track}%c on index %c${index}%c!`,
        ConsoleColors.recognized,
        ConsoleColors.value,
        ConsoleColors.recognized,
        ConsoleColors.value,
        ConsoleColors.recognized
    );
    // The port tracker follows the file's port events and the editor's wraps end on the track's port.
    // So right after the reset it has the port the setup goes on.
    // The output tracker doesn't have the reset yet, so the setup's system comes from the reset itself
    ctx.cursor.insertAfter(
        ...generateSetup(
            ctx.options,
            e.ticks,
            written,
            setupPlacement(ctx, track, ctx.ports.port(track))
        )
    );
    ctx.setupWritten = true;
}

/**
 * Tracks a system reset: the channel state it clears.
 * @param ctx The edit context.
 * @param system The system the reset switches to.
 */
function trackReset(ctx: EditContext, system: MIDISystem) {
    SpessaLog.info(
        `%c${system.toUpperCase()} system on detected`,
        ConsoleColors.info
    );

    warnOpenUnits(ctx, ctx.cursor.ticks);
    for (const [part, status] of ctx.parts.entries()) {
        status.fineTuneWritten = false;
        status.patchWritten = false;
        status.rewritesPatch = false;
        status.needsLockedBank = locksBank(
            ctx.options.channelChanges.get(part)
        );
        // The first note after it writes every lock again
        status.openUnits.clear();
        // Do not reset noteShifts here, as they will be overwritten by note on when needed
        // Reset means that new "first notes" are here to have the setups inserted
        status.isFirstNoteOn = true;
    }
    ctx.locks.openParts.clear();
    // The first notes after it write the new values of a step at its tick
    ctx.pendingStep = undefined;
    ctx.setupWritten = false;
    // The reset puts every part back on its own channel, the receive channel locks go in again
    openRxUnits(ctx);
}
