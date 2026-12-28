import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import type { BasicMIDI } from "../../basic_midi";
import { MIDIMessageTypes } from "../../enums";
import * as MIDIUtils from "../midi_utils/midi_utils";
import { PortTracker, portEvent } from "../port_tracker";
import { MIDIStateTracker } from "../state_tracker/midi_state_tracker";
import type { EditContext, MIDIModification } from "./types";
import { EventCursor } from "./event_cursor";
import { handleEvent } from "./handle_event";
import { generateSetup, setupPlacement } from "./generate_setup";
import { type EditStep, parseModifications } from "./edit_steps";
import { lateXGWarning } from "./reset";
import { finishSteps, lastStepTick, startSteps } from "./start_steps";
import { createPartStatus, missingBankLocks } from "./part_status";
import {
    PART_PARAMETER_COUNT,
    PROGRAM_PARAMETER
} from "../state_tracker/part_parameters";
import { isSystemReset } from "../state_tracker/system_rules";
import { createSourceTracker, outputSystem, processSource } from "./edit_rules";
import { hasSystemReset, needsReset, scanEdit } from "./edit_scan";
import { createLockState, type UnitWrite } from "./lock_units";
import { writeProgramAgain } from "./write_for_part";
import {
    openMovedKeyShifts,
    openMovedKits,
    openRxUnits,
    openWrittenUnits,
    warnOpenUnits,
    writeOpenedUnits
} from "./open_units";
import type { PartPlacer } from "../place_for_part";
import type { MIDIMessage } from "../../midi_message";

/**
 * A single-use class for editing a MIDI file.
 * It parses the options, then {@link apply} scans the file for the facts that need the future (see {@link scanEdit})
 * and walks it once. The event handlers are plain functions that get the {@link EditContext}.
 * The options can change in the middle of the song: each event is edited with the options of its tick (see startSteps).
 * A channel modification is a change to that part: the editor follows Rx CHANNEL and RX PORT like the synth
 * (with the options' own Rx locks, see createSourceTracker) and decides every voice message for the parts that
 * receive it (see decideEvent).
 *
 * Limits:
 * - An edit that changes the port map (clears a whole port) doesn't walk the file again with the new map.
 * - Parts that receive one channel play its notes and its fine tune messages with the lead part's note shift and
 *   relative fine tune (see leadPart). The other parts get their own fine tune and the difference as their key shift
 *   as part messages. XG has no part fine tune: a part's own fine tune goes on a shared channel only for a fine tune
 *   option at the part's first note, otherwise it waits for a channel of its own (the end warning reports it).
 *   A drum part has no key shift for the difference, it plays the lead's shift with a warning. A difference beyond
 *   the -24 to 24 semitones a part takes is limited to it, with a warning.
 * - A note off gets the shift that the last note on of its key got. The shift can still change while keys are held, when
 *   the file's own fine tune moves a relative one to another whole semitone, or when the file or a change turns a part
 *   with a fine tune of a semitone or more into a drum part or back. The held notes keep their key and only get the
 *   new cents, and a key that is held twice over that change, or a note that lands on the pitch of another held key,
 *   can end at the wrong time.
 * - A cleared parameter (not a cleared part) of a part that shares a channel: the channel's messages for it stay for
 *   the other parts, so the part hears them. The same for a drum setup data entry that only some of the parts
 *   lock or clear (the editor doesn't follow drum setups, so there is nothing to write back). Both warn once per
 *   part and parameter.
 * - A lock with no part System Exclusive (pitch wheel, pressure, XG fine tune) goes on a shared channel only at the
 *   part's first note, with a warning. After a file's message or a Reset All Controllers on that channel it
 *   waits for a place of its own, the end warning reports it when there is none. The lead part's first note goes
 *   last, so where the lead has a value of its own the channel keeps it, and the other part's lock waits too.
 *   We don't keep it for a part that starts to receive the channel after the lead's first note: its own first note
 *   writes its value over the lead's there, and the lead's lock waits.
 *   The pitch wheel and the pressure come back after a Reset All Controllers the same way, only at the next place
 *   that reaches the part alone.
 * - A message for one part waits for a later event when nothing can carry it (see findPlaceForPart). That happens on
 *   a track with notes and no MIDI Port event at all when the message needs one (a GS layer on a part of port C or
 *   D in a file that routes its ports by track name), and for a GS part on a device port that no port of the file
 *   names while another part receives its channel too. The end warning reports what never found a place.
 * - A change in the middle of the song goes in right before the next event, on the track of that event, which can be
 *   another track than the channel's own. The change has its own tick there, or the next one when it would play before
 *   a System Exclusive of the file at its tick otherwise. When that place can't reach the part, the change waits like
 *   the ones above and has the tick of the place it gets. That is also what happens to a later value of a lock with no
 *   part System Exclusive on a shared channel, since the part's first note is over.
 * - A change after the last voice message and System Exclusive of the song is not written. A part's change is not
 *   written after the last voice message, it would make the song longer.
 * - The notes before the first meaningful reset play without the global options of tick 0, those go in after it.
 *   A later change of a global option goes in at its tick when notes play before that reset.
 * - The reset is picked once for the whole song. Without one for them in the file, XG effects that start later in the
 *   song still switch it to XG from the start (or from its GM reset), with a warning.
 * - A User Drum Set change is heard from the next program change that selects the set, like on a Sound Canvas.
 *   Only a locked patch that selects it is written again.
 * - A program change that the edit writes resets the part's drum values and takes the User Drum Set edits that wait for
 *   one, like any program change. Only the locked drum values go in again after it, the file's own before it are lost
 *   (the editor doesn't follow them). A locked drum kit goes in before the file's first drum edit, so it loses none.
 *   One that starts later in the song does, and so does a locked bank select that selects the program again, or a
 *   User Drum Set edit between the drum edit and the part's first note, which needs the kit again.
 * - A program change or drum map of the file that a lock removes doesn't reset the drum values unless the edit writes
 *   the part's kit there, and the User Drum Set edits before it aren't heard.
 * - A part with a locked patch and locked drum values stays on its drum map on a channel it shares in GS, with a warning,
 *   when the file only changes the map: the map message would reset the values and nothing could write them again.
 * - A step of a drum pitch counts as a semitone on every map. The GS maps from the SC-88 on play half a semitone per
 *   step, so a locked drum pitch moves half as far there.
 * - A GS receive channel lock on another port of the part's group is written as RX PORT first, then Rx CHANNEL.
 *   XG counts the receive channel in the group and needs no port.
 * @internal
 */
export class MIDIEditor {
    private readonly midi;
    private readonly steps: readonly EditStep[];

    /**
     * Allows easy editing of the file by removing channels, changing programs,
     * changing controllers and transposing channels, plus lots of other parameters.
     * Note that this modifies the MIDI in-place.
     * @param midi The file.
     * @param modifications The changes, each one with the tick it starts at.
     * @internal
     */
    public constructor(
        midi: BasicMIDI,
        modifications: readonly MIDIModification[]
    ) {
        this.midi = midi;
        // Parsed before the log group opens, invalid options throw
        this.steps = parseModifications(modifications, lastStepTick(midi));
        SpessaLog.groupCollapsed(
            "%cApplying changes to the MIDI file...",
            ConsoleColors.info
        );
    }

    /**
     * Applies the edit to the file in one walk ({@link handleEvent}), which never edits behind itself:
     * - A reset is added at the start first if the setup needs one and the file has no meaningful one.
     * - The setup goes in right after every meaningful reset when the walk reaches it,
     *   a meaningful GM reset is replaced first.
     * - A cleared system has no resets left, so the setup goes in once right before the first note.
     */
    public apply() {
        const { midi, steps } = this;
        const { options } = steps[0];
        // A file without tracks has nothing to edit
        if (midi.tracks.length === 0) {
            SpessaLog.groupEnd();
            return;
        }
        const scan = this.scan();

        // The channels the file needs (BasicMIDI.midiChannelCount), like in the sequencer, one part on each.
        // Always at least 16 channels, even if the file has no notes
        const parts = Array.from({ length: midi.midiChannelCount }, (_, part) =>
            createPartStatus(options.channelChanges.get(part))
        );
        const noteShifts = Array.from(
            { length: parts.length },
            () => new Map<number, number>()
        );
        const ports = new PortTracker(midi);
        // The options the source tracker reads are the same in every step
        const source = createSourceTracker(midi, options, ports);
        // The output tracker follows the edited file in output order, with no system replacement:
        // The editor replaces the resets in the file itself, the tracker reads what it wrote
        const outputPorts = new PortTracker(midi);
        const output = new MIDIStateTracker(midi, { ports: outputPorts });
        const locks = createLockState(options, parts.length);
        // The parts that got a program without their locked bank select from the current event
        const wrongBanks = new Set<number>();
        // An event in the output can write a part parameter that the options lock.
        // The lock is written again right after it, unless the event was written for that lock (see openWrittenUnits)
        const process = (
            e: MIDIMessage,
            track: number,
            owner: UnitWrite | undefined
        ) => {
            const result = output.process(e, track);
            const action = result.sysExAction;
            // A program change reads the User Drum Set change and the locked bank that waited for it.
            // A reset selects programs too, trackReset has set these for it already
            if (action === undefined || action === "apply")
                for (const written of result.written)
                    if (written % PART_PARAMETER_COUNT === PROGRAM_PARAMETER) {
                        const part = Math.floor(written / PART_PARAMETER_COUNT);
                        parts[part].rewritesPatch = false;
                        parts[part].needsLockedBank =
                            missingBankLocks(ctx, part, "last program").length >
                            0;
                        if (parts[part].needsLockedBank) wrongBanks.add(part);
                    }
            // Only a program change reads a User Drum Set, so a locked kit that went in for a drum edit goes in once more
            for (const entry of result.analyzed)
                if (entry.type === "User Drum Setup")
                    for (const [part, status] of parts.entries())
                        if (output.parts[part].userDrumSet === entry.drumSet)
                            status.patchWritten = false;
            if (
                result.routingChanged ||
                result.kind === "port" ||
                isSystemReset(action)
            ) {
                locks.routing++;
                // The key shift units depend on the routing, the notes of a channel get its lead part's shift
                if (options.tuningUnits) openMovedKeyShifts(ctx);
            }
            if (locks.hasWriteBacks) openWrittenUnits(ctx, result, owner);
        };
        const cursor = new EventCursor(
            midi,
            (e, track, port, owner) => {
                if (port === undefined) {
                    process(e, track, owner);
                    return;
                }
                // A message in a port wrap comes without the wrap's MIDI Port events.
                // So it goes to the tracker between MIDI Port events of its own. The track is back on its port after it
                const trackPort = outputPorts.port(track);
                output.process(portEvent(e.ticks, port), track);
                process(e, track, owner);
                output.process(portEvent(e.ticks, trackPort), track);
            },
            // A track whose last note on went can take MIDI Port events, so the open units get another try
            () => locks.routing++
        );
        // The lock writes go around the current event of the walk, through the cursor
        const placer: PartPlacer = {
            midi,
            output,
            ports: outputPorts,
            insert: (_track, index, events, port) => {
                cursor.insertForPart(index, events, port);
            },
            remove: (_track, index) => {
                cursor.removeForPart(index);
            },
            get lastWrap() {
                return cursor.lastWrap;
            },
            set lastWrap(wrap) {
                cursor.lastWrap = wrap;
            },
            canWrap: (track) => cursor.canWrap(track)
        };
        const ctx: EditContext = {
            midi,
            cursor,
            options,
            steps,
            stepIndex: 0,
            pendingStep: undefined,
            pendingSysExTrack: -1,
            setupWritten: scan.playsBeforeReset,
            parts,
            noteShifts,
            warnings: new Set(),
            ports,
            placer,
            locks,
            source,
            output,
            scan
        };

        // The parts start on their own channels, the receive channel locks go in before anything reaches them
        openRxUnits(ctx);

        let clearedSetup = scan.clearedSystemSetup;
        // An empty track has nothing for the walk to visit, the setup goes in before it.
        // The walk skips the track, the setup is not the file's.
        // A track the walk empties itself is different, the setup goes in through the cursor there
        let skippedTrack = -1;
        if (
            clearedSetup !== undefined &&
            midi.tracks[clearedSetup.track].events.length === 0
        ) {
            skippedTrack = clearedSetup.track;
            const setup = clearedSystemSetup(
                ctx,
                clearedSetup,
                ports.port(skippedTrack)
            );
            midi.tracks[skippedTrack].addEvents(0, setup);
            for (const e of setup) output.process(e, skippedTrack);
            clearedSetup = undefined;
        }

        midi.iterate((e, track, eventIndexes) => {
            if (track === skippedTrack) return;
            cursor.begin(track, eventIndexes);
            // The port before the event, for a cleared system's setup
            const portBefore = ports.port(track);
            // The setup goes in first, before anything the step writes before the event
            if (
                clearedSetup?.track === track &&
                placeClearedSetup(ctx, clearedSetup, e, portBefore)
            )
                clearedSetup = undefined;
            startSteps(ctx, e);
            // The source tracker gets the event before the editor changes anything
            const result = processSource(ctx.options, source, ports, e, track);
            handleEvent(ctx, e, track, result);
            if (
                clearedSetup?.track === track &&
                placeClearedSetupAtEnd(ctx, clearedSetup, portBefore)
            )
                clearedSetup = undefined;
            // The locks that the writes before the event overwrote go in before it, so it plays with them.
            // Then the output tracker gets the event, and the locks it wrote go right after it
            writeOpenedUnits(ctx, "before");
            cursor.passEvent();
            openMovedKits(ctx, result.written);
            if (wrongBanks.size > 0) {
                for (const part of wrongBanks)
                    if (
                        parts[part].needsLockedBank &&
                        !parts[part].isFirstNoteOn &&
                        // Another message after the last voice message would make the song longer
                        e.ticks <= scan.lastVoiceTick
                    )
                        writeProgramAgain(ctx, part);
                wrongBanks.clear();
            }
            writeOpenedUnits(ctx, "after");
            if (e === scan.lastEvent) finishSteps(ctx);
            cursor.finishStep();
        });
        warnOpenUnits(ctx);

        midi.flush();
        steps.at(-1)?.options.reportTracker?.(output);
        SpessaLog.groupEnd();
    }

    /**
     * Scans the file (see {@link scanEdit}).
     * When the setup needs a reset and the file has no meaningful one, a reset is added at the start of the
     * first track before the scan's last pass, so the scan and the walk see it like the file's own.
     * It is always meaningful then: the notes the edit keeps all come before the file's first reset,
     * or there are no such notes and it is the only reset.
     */
    private scan() {
        const { midi, steps } = this;
        if (steps.every((step) => !needsReset(step.options)))
            return scanEdit(midi, steps);
        // A file without a reset has no meaningful one, the first pass only runs when the file has resets
        if (hasSystemReset(midi)) {
            const scan = scanEdit(midi, steps);
            if (scan.meaningfulResets.size > 0) return scan;
        }
        // A requested system, or the GM replacement (the fallback, XG for XG-only effects, otherwise GS).
        // A cleared system never needs a reset. Both are the same in every step
        const { options } = steps[0];
        const requested = options.midiParams?.system;
        const system =
            requested === undefined || requested === "clear"
                ? options.gmReplacement
                : requested;
        // It goes after the meta events at the start, before the first voice message or SysEx
        const warning =
            requested === undefined ? lateXGWarning(steps, system) : undefined;
        if (warning !== undefined) SpessaLog.warn(warning);
        const events = midi.tracks[0].events;
        const index = events.findIndex(
            (e) => e.ticks > 0 || e.statusByte >= MIDIMessageTypes.noteOff
        );
        midi.tracks[0].addEvents(index === -1 ? events.length : index, [
            MIDIUtils.reset(0, system)
        ]);
        SpessaLog.info(
            `%c${system} reset not detected. Adding it.`,
            ConsoleColors.info
        );
        // The added reset changes the system and the part state for the whole file, so the scan runs again with it
        return scanEdit(midi, steps);
    }
}

/**
 * Inserts the setup of a cleared system once the walk reached its place, right before the current event of its track
 * and before anything the step writes, so the output tracker gets it in output order.
 * It goes after everything before its tick and the meta events at it,
 * so it comes before the first voice message or SysEx at that tick and the track stays sorted.
 * @param ctx The edit context.
 * @param setup Where the setup goes (see `EditScan.clearedSystemSetup`).
 * @param e The current event.
 * @param port The track's port before the current event.
 * @returns True if it went in, false if its place is further in the track.
 */
function placeClearedSetup(
    ctx: EditContext,
    setup: { track: number; ticks: number },
    e: MIDIMessage,
    port: number
) {
    if (
        e.ticks < setup.ticks ||
        (e.ticks === setup.ticks && e.statusByte < MIDIMessageTypes.noteOff)
    )
        return false;
    const { cursor } = ctx;
    cursor.insertInGroup(
        cursor.groupStart,
        port,
        ...clearedSystemSetup(ctx, setup, port)
    );
    // Its MIDI Port events can let a part's message wrap on the track
    ctx.locks.routing++;
    return true;
}

/**
 * Inserts the setup of a cleared system after the last event of its track, after handling it,
 * when no event of the track reached its place (see {@link placeClearedSetup}).
 * It also goes in there when the walk deleted every event of the track.
 * @param ctx The edit context.
 * @param setup Where the setup goes.
 * @param portBefore The track's port before the current event.
 * @returns True if it went in, false if the current event isn't the last one of the track.
 */
function placeClearedSetupAtEnd(
    ctx: EditContext,
    setup: { track: number; ticks: number },
    portBefore: number
) {
    const { cursor } = ctx;
    const events = ctx.midi.tracks[setup.track].events;
    if (cursor.index + 1 < events.length) return false;
    // The track ends on the port the events written for the current event leave it on
    let port = portBefore;
    for (let i = cursor.groupStart; i <= cursor.index; i++)
        port = PortTracker.portOf(events[i]) ?? port;
    cursor.insertInGroup(
        events.length,
        port,
        ...clearedSystemSetup(ctx, setup, port)
    );
    ctx.locks.routing++;
    return true;
}

/**
 * The setup of a cleared system.
 * @param ctx The edit context.
 * @param setup Where the setup goes.
 * @param trackPort The track's port where it goes.
 */
function clearedSystemSetup(
    ctx: EditContext,
    setup: { track: number; ticks: number },
    trackPort: number
) {
    const { track, ticks } = setup;
    // The options up to its tick, the walk can reach the track after a later step started
    let { options } = ctx.steps[0];
    for (const step of ctx.steps)
        if (step.ticks <= ticks) options = step.options;
    const output = generateSetup(
        options,
        ticks,
        outputSystem(ctx),
        setupPlacement(ctx, track, trackPort)
    );
    if (output.length > 0)
        SpessaLog.info(
            `%cInserting setup without a reset on track %c${track}%c at tick %c${ticks}%c!`,
            ConsoleColors.recognized,
            ConsoleColors.value,
            ConsoleColors.recognized,
            ConsoleColors.value,
            ConsoleColors.recognized
        );
    return output;
}
