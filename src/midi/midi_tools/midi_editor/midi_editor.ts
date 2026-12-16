import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import type { BasicMIDI } from "../../basic_midi";
import { MIDIMessageTypes } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import { PortTracker, portEvent } from "../port_tracker";
import { MIDIStateTracker } from "../state_tracker/midi_state_tracker";
import type { EditContext, ModifyMIDIOptions } from "./types";
import { EventCursor } from "./event_cursor";
import { handleEvent } from "./handle_event";
import { generateSetup, setupPlacement } from "./generate_setup";
import { parseEditOptions } from "./edit_options";
import { createChannelStatus } from "./channel_status";
import { trackIndexAt } from "./missing_reset";
import { createSourceTracker, outputSystem } from "./edit_rules";
import { hasSystemReset, needsReset, scanEdit } from "./edit_scan";

/**
 * A single-use class for editing a MIDI file.
 * It parses the options, then {@link apply} scans the file for the facts that need the future (see {@link scanEdit})
 * and walks it once. The event handlers are plain functions that get the {@link EditContext}.
 * Rx is not followed here yet: the editor treats part N as channel N, so a channel modification applies to the
 * messages of that channel even when the file moves the part with Rx or RX PORT.
 * @internal
 */
export class MIDIEditor {
    private readonly midi;
    private readonly options;

    /**
     * Allows easy editing of the file by removing channels, changing programs,
     * changing controllers and transposing channels, plus lots of other parameters.
     * Note that this modifies the MIDI in-place.
     * @internal
     */
    public constructor(midi: BasicMIDI, opts: ModifyMIDIOptions) {
        this.midi = midi;
        // Parsed before the log group opens, invalid options throw
        this.options = parseEditOptions(opts);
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
        const midi = this.midi;
        // A file without tracks has nothing to edit
        if (midi.tracks.length === 0) {
            SpessaLog.groupEnd();
            return;
        }
        const scan = this.scan();

        // The channels the file needs (BasicMIDI.midiChannelCount), like in the sequencer.
        // Always at least 16 channels, even if the file has no notes
        const channels = Array.from({ length: midi.midiChannelCount }, (_, i) =>
            createChannelStatus(i, this.options.channelChanges.get(i))
        );
        const ports = new PortTracker(midi);
        const source = createSourceTracker(midi, this.options, ports);
        // The output tracker follows the edited file in output order, with no system replacement:
        // The editor replaces the resets in the file itself, the tracker reads what it wrote
        const outputPorts = new PortTracker(midi);
        const output = new MIDIStateTracker(midi, { ports: outputPorts });
        const cursor = new EventCursor(midi, (e, track, port) => {
            if (port === undefined) {
                output.process(e, track);
                return;
            }
            // A message in a port wrap comes without the wrap's MIDI Port events,
            // So it goes to the tracker between MIDI Port events of its own. The track is back on its port after it
            const trackPort = outputPorts.port(track);
            output.process(portEvent(e.ticks, port), track);
            output.process(e, track);
            output.process(portEvent(e.ticks, trackPort), track);
        });
        const ctx: EditContext = {
            midi,
            cursor,
            options: this.options,
            channels,
            ports,
            source,
            output,
            scan
        };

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
            midi.tracks[skippedTrack].addEvents(0, ...setup);
            for (const e of setup) output.process(e, skippedTrack);
            clearedSetup = undefined;
        }

        midi.iterate((e, track, eventIndexes) => {
            if (track === skippedTrack) return;
            cursor.begin(track, eventIndexes);
            // The port before the event, for a cleared system's setup that goes in before it
            const portBefore = ports.port(track);
            handleEvent(ctx, e, track);
            if (
                clearedSetup?.track === track &&
                placeClearedSetup(ctx, clearedSetup, portBefore)
            )
                clearedSetup = undefined;
            cursor.finishStep();
        });

        midi.flush();
        this.options.reportTracker?.(output);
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
        const { midi, options } = this;
        if (!needsReset(options)) return scanEdit(midi, options);
        // A file without a reset has no meaningful one, the first pass only runs when the file has resets
        if (hasSystemReset(midi)) {
            const scan = scanEdit(midi, options);
            if (scan.meaningfulResets.size > 0) return scan;
        }
        // A requested system, or the GM replacement (the fallback, XG for XG-only effects, otherwise GS).
        // A cleared system never needs a reset
        const requested = options.midiParams?.system;
        const system =
            requested === undefined || requested === "clear"
                ? options.gmReplacement
                : requested;
        midi.tracks[0].addEvents(
            trackIndexAt(midi, 0),
            MIDIUtils.reset(0, system)
        );
        SpessaLog.info(
            `%c${system} reset not detected. Adding it.`,
            ConsoleColors.info
        );
        // The added reset changes the system and the part state for the whole file, so the scan runs again with it
        return scanEdit(midi, options);
    }
}

/**
 * Inserts the setup of a cleared system once the walk reached its place, after handling an event of its track.
 * The output tracker only gets the events of that step afterward, so it still sees them in output order.
 * It goes after everything before its tick and the meta events at it,
 * so it comes before the first voice message or SysEx at that tick and the track stays sorted.
 * @param ctx The edit context.
 * @param setup Where the setup goes (see `EditScan.clearedSystemSetup`).
 * @param portBefore The track's port before the current event.
 * @returns True if it went in, false if its place is further in the track.
 */
function placeClearedSetup(
    ctx: EditContext,
    setup: { track: number; ticks: number },
    portBefore: number
) {
    const { cursor } = ctx;
    const events = ctx.midi.tracks[setup.track].events;
    // The events written for the current event, the ones before them are already checked
    let port = portBefore;
    for (let i = cursor.groupStart; i <= cursor.index; i++) {
        const e = events[i];
        if (
            e.ticks > setup.ticks ||
            (e.ticks === setup.ticks &&
                e.statusByte >= MIDIMessageTypes.noteOff)
        ) {
            cursor.insertInGroup(
                i,
                port,
                ...clearedSystemSetup(ctx, setup, port)
            );
            return true;
        }
        // The setup can land inside a wrap of the current event, then it is on the wrapped port
        port = PortTracker.portOf(e) ?? port;
    }
    // After the last event of the track, also when the walk deleted every event of it
    if (cursor.index + 1 < events.length) return false;
    cursor.insertInGroup(
        events.length,
        port,
        ...clearedSystemSetup(ctx, setup, port)
    );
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
    const output = generateSetup(
        ctx.options,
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
