import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { DEFAULT_SYNTH_MODE } from "../../../synthesizer/audio_engine/synth_constants";
import type { BasicMIDI } from "../../basic_midi";
import { isNoteOn } from "../../midi_message";
import { MIDIMessageTypes } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import { PortTracker } from "../port_tracker";
import type { EditContext, ModifyMIDIOptions, ResetPosition } from "./types";
import { EventCursor } from "./event_cursor";
import { handleEvent } from "./handle_event";
import { trackInsertedSelection } from "./controller_change";
import { generateSetup } from "./generate_setup";
import { parseEditOptions } from "./edit_options";
import { createChannelStatus } from "./channel_status";
import { addMissingReset, trackIndexAt } from "./missing_reset";
import { MIDIStateTracker } from "../state_tracker/midi_state_tracker";

/**
 * A single-use class for editing a MIDI file.
 * It parses the options and runs the steps of {@link apply},
 * the event handlers are plain functions that get the {@link EditContext}.
 * Rx is not followed here yet: the editor treats part N as channel N, so a channel modification applies to the
 * messages of that channel even when the file moves the part with Rx or RX PORT.
 * @internal
 */
export class MIDIEditor {
    private readonly midi;
    /**
     * The state shared by all the event handlers.
     */
    private readonly ctx: EditContext;

    /**
     * The tick of the first note on of the file before the edit (see the constructor).
     */
    private readonly firstNoteTicks: number;

    /**
     * Allows easy editing of the file by removing channels, changing programs,
     * changing controllers and transposing channels, plus lots of other parameters.
     * Note that this modifies the MIDI in-place.
     * @internal
     */
    public constructor(midi: BasicMIDI, opts: ModifyMIDIOptions) {
        this.midi = midi;
        // Parsed before the log group opens, invalid options throw
        const options = parseEditOptions(opts);
        SpessaLog.groupCollapsed(
            "%cApplying changes to the MIDI file...",
            ConsoleColors.info
        );

        // The first note on of the file before the edit, without Rx: the earliest note on with a velocity above 0,
        // Or the earliest note on of any velocity when there is none. We don't use BasicMIDI.firstNoteOn here,
        // It follows Rx and leaves out the notes of a part with Rx OFF, but the editor treats part N as
        // Channel N (Rx is not followed in the editor yet), so those notes would play before the setup
        let firstNoteTicks = Infinity;
        let firstAnyNoteTicks = Infinity;
        for (const { events } of midi.tracks) {
            for (const e of events) {
                if ((e.statusByte & 0xf0) !== MIDIMessageTypes.noteOn) continue;
                firstAnyNoteTicks = Math.min(firstAnyNoteTicks, e.ticks);
                if (e.data[1] > 0)
                    firstNoteTicks = Math.min(firstNoteTicks, e.ticks);
            }
        }
        if (firstNoteTicks === Infinity) firstNoteTicks = firstAnyNoteTicks;
        if (firstNoteTicks === Infinity) firstNoteTicks = 0;
        this.firstNoteTicks = firstNoteTicks;

        // The channels the file needs (BasicMIDI.midiChannelCount), like in the sequencer.
        // Always at least 16 channels, even if the file has no notes
        const channelCount = midi.midiChannelCount;
        const channelStatuses = Array.from({ length: channelCount }, (_, i) =>
            createChannelStatus(i, options.channelChanges.get(i))
        );

        const ports = new PortTracker(midi);
        const requestedSystem = options.midiParams?.system;
        // The edited file starts in the synth's default system like the file, the editor replaces resets in place.
        // The tracker would replace its starting system too, so the replacement only starts once the tracker is made
        let replacing = false;
        const source = new MIDIStateTracker(midi, {
            ports,
            replaceSystem: (system) => {
                if (!replacing) return system;
                // A cleared system has no resets left, the tracker never sees them (see handleEvent)
                if (
                    requestedSystem !== undefined &&
                    requestedSystem !== "clear"
                )
                    return requestedSystem;
                // Like ctx.system, a GM reset counts as its replacement
                return system === "gm" ? options.gmReplacement : system;
            }
        });
        replacing = true;
        const cursor = new EventCursor(
            midi,
            // Keep the cached N/RPN indexes of every channel valid
            (track, index) => {
                for (const channelStatus of channelStatuses) {
                    channelStatus.param.deleteEvent(track, index);
                }
            },
            (e, track, port) =>
                trackInsertedSelection(
                    channelStatuses,
                    e,
                    port === undefined
                        ? ports.offset(track)
                        : midi.getPortOffset(port)
                )
        );

        this.ctx = {
            cursor,
            options,
            channels: channelStatuses,
            ports,
            source,
            resets: {
                meaningful: new Array<ResetPosition>(),
                gm: new Array<ResetPosition>(),
                pending: undefined,
                isPendingGM: false,
                sawNote: false
            },
            // Before the first reset, the synth is in its default mode (GS), so the editor assumes it too.
            // A reset added by the editor comes before everything,
            // So this matters for notes before the file's own first reset and for a cleared system.
            system: DEFAULT_SYNTH_MODE
        };
    }

    /**
     * Applies the edit to the file, in these steps:
     * 1. Add a reset at the start if the setup needs one and the file has none that will be kept.
     * 2. The main loop ({@link handleEvent}) edits every event and collects the meaningful resets.
     * 3. A file without notes keeps its last reset as meaningful.
     * 4. Meaningful GM resets are replaced.
     * 5. A cleared system has no resets left, so the setup goes in once on the first track.
     * 6. The setup goes in after every meaningful reset.
     */
    public apply() {
        // A file without tracks has nothing to edit
        if (this.midi.tracks.length === 0) {
            SpessaLog.groupEnd();
            return;
        }
        const { options, resets } = this.ctx;
        const requestedSystem = options.midiParams?.system;

        // Step 1: add a missing reset
        addMissingReset(this.midi, options);

        // Step 2: go through all events one by one and perform the initial edit
        this.midi.iterate((e, track, eventIndexes) =>
            handleEvent(this.ctx, e, track, eventIndexes)
        );

        // Step 3: a file without notes (a setup file) gets the setup after its last reset.
        // A GM one is handled like a meaningful GM reset,
        // GM mode ignores the bank selects and NRPN of the setup.
        //
        // Note:
        // GM always gets replaced. Even when the setup only has things GM can carry,
        // As this approach is simpler and GS acts like GM with no special messages.
        if (!resets.sawNote && resets.pending !== undefined) {
            if (resets.isPendingGM) resets.gm.push(resets.pending);
            else resets.meaningful.push(resets.pending);
            resets.pending = undefined;
        }

        // Step 4: the meaningful GM resets are replaced in place with the GM replacement.
        for (const gmReset of resets.gm) {
            const events = this.midi.tracks[gmReset.track].events;
            const index = events.indexOf(gmReset.event);
            if (index === -1) continue;
            const fallback = options.gmReplacement;
            SpessaLog.info(
                `%cReplacing meaningful GM reset with ${fallback.toUpperCase()}!`,
                ConsoleColors.info
            );
            const replaced = MIDIUtils.reset(gmReset.event.ticks, fallback);
            events[index] = replaced;
            resets.meaningful.push({
                event: replaced,
                track: gmReset.track,
                system: fallback
            });
        }

        // Step 5: cleared system. Every reset was deleted, so there is nothing to add the setup to.
        // Insert the locked setup once instead, right before the first note
        // (on the first track, or for format 2 on the track of the first note)
        if (requestedSystem === "clear") {
            let targetTicks = Math.max(0, this.firstNoteTicks);
            // Format 2 tracks play one after another, so the first track may end before the first note.
            // The setup goes on the track of the first note there (it only holds global parameters, no channels).
            // The note is found in the edited tracks, so notes of cleared channels don't count
            let track = 0;
            if (this.midi.format === 2) {
                let firstTick = Infinity;
                for (const [t, { events }] of this.midi.tracks.entries()) {
                    const note = events.find((e) => isNoteOn(e));
                    if (!note || note.ticks >= firstTick) continue;
                    firstTick = note.ticks;
                    track = t;
                }
                if (firstTick !== Infinity) targetTicks = firstTick;
            }
            const index = trackIndexAt(this.midi, targetTicks, track);
            const output = generateSetup(
                options,
                targetTicks,
                this.ctx.system,
                this.placement(track, index)
            );
            if (output.length > 0) {
                SpessaLog.info(
                    `%cInserting setup without a reset on track %c${track}%c on index %c${index}%c!`,
                    ConsoleColors.recognized,
                    ConsoleColors.value,
                    ConsoleColors.recognized,
                    ConsoleColors.value,
                    ConsoleColors.recognized
                );
                this.midi.tracks[track].addEvents(index, ...output);
            }
        }

        // Step 6: the setup after every meaningful reset
        for (const reset of resets.meaningful) {
            const index = this.midi.tracks[reset.track].events.indexOf(
                reset.event
            );
            SpessaLog.info(
                `%cInserting after reset detected on track %c${reset.track}%c on index %c${index}%c!`,
                ConsoleColors.recognized,
                ConsoleColors.value,
                ConsoleColors.recognized,
                ConsoleColors.value,
                ConsoleColors.recognized
            );
            this.midi.tracks[reset.track].addEvents(
                index + 1,
                ...generateSetup(
                    options,
                    reset.event.ticks,
                    reset.system,
                    this.placement(reset.track, index + 1)
                )
            );
        }

        this.midi.flush();
        SpessaLog.groupEnd();
    }

    /**
     * Where a setup inserted at an index of a track goes, see {@link generateSetup}.
     * @param track The track number.
     * @param index The event index the setup is inserted at.
     */
    private placement(track: number, index: number) {
        const events = this.midi.tracks[track].events;
        let trackPort = this.midi.tracks[track].port;
        let hasPortEvent = false;
        for (const [i, e] of events.entries()) {
            const port = PortTracker.portOf(e);
            if (port === undefined) continue;
            hasPortEvent = true;
            if (i < index) trackPort = port;
        }
        // A first port event on a track with notes would change the port routing of the whole file
        const canWrap = hasPortEvent || !events.some((e) => isNoteOn(e));
        return { midi: this.midi, trackPort, canWrap };
    }
}
