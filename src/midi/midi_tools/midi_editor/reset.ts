import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import type { MIDIMessage } from "../../midi_message";
import type { MIDISystem } from "../../../soundbank/types";
import * as MIDIUtils from "../midi_utils";
import type { EditContext } from "./types";
import { nullSelection, unmodifiedSelection } from "./channel_status";
import type { decideReset } from "./edit_rules";
import { generateSetup, setupPlacement } from "./generate_setup";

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
    if (tracked === "gm") {
        const fallback = ctx.options.gmReplacement;
        SpessaLog.info(
            `%cReplacing meaningful GM reset with ${fallback.toUpperCase()}!`,
            ConsoleColors.info
        );
        ctx.cursor.replaceCurrent(MIDIUtils.reset(e.ticks, fallback));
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
    // The port tracker follows the file's port events and the editor's wraps end on the track's port,
    // So right after the reset it has the port the setup goes on
    ctx.cursor.insertAfter(
        ...generateSetup(
            ctx.options,
            e.ticks,
            ctx.system,
            setupPlacement(ctx, track, ctx.ports.port(track))
        )
    );
}

/**
 * Tracks a system reset: the system that the following setups are written for,
 * and the channel state the reset clears.
 * @param ctx The edit context.
 * @param system The system the reset switches to.
 */
function trackReset(ctx: EditContext, system: MIDISystem) {
    SpessaLog.info(
        `%c${system.toUpperCase()} system on detected`,
        ConsoleColors.info
    );
    // A GM reset with notes after it gets replaced with the fallback,
    // So the setups use the fallback already.
    // A GM reset followed by another reset before any note stays GM in the file,
    // So the SysEx between the two is handled as if the synth were in the fallback system.
    // We keep it that way because nothing between them can be heard: there are no notes,
    // And the next reset clears the controllers, effects, user drums and the tracked state.
    ctx.system = system === "gm" ? ctx.options.gmReplacement : system;

    for (const ch of ctx.channels) {
        // The reset gives every part its default drum map and bank (see partDrumMap)
        ch.outputDrumMap = undefined;
        ch.outputBankMSB = undefined;
        // The reset sets the selection to null, both in the file and the output, so there is nothing to delete
        ch.unreadSelection = nullSelection();
        ch.selectionModified = unmodifiedSelection();
        ch.outputRegistered = true;
        ch.currentFineTune = 0;
        ch.currentKeyShift = 0;
        // Do not reset noteShifts here, as they will be overwritten by note on when needed
        // Reset means that new "first notes" are here to have the setups inserted
        ch.isFirstNoteOn = true;
    }
}
