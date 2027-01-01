import {
    dispatchEventInternal,
    externalSendPort,
    processEventInternal
} from "./process_event";
import { processTick } from "./process_tick";
import { loadNewSequenceInternal } from "./load_new_sequence";
import type { PortTracker } from "../midi/midi_tools/port_tracker";
import type { MIDIStateTracker } from "../midi/midi_tools/state_tracker/midi_state_tracker";
import type { KeptValues } from "./kept_values";
import { seek } from "./seek";
import { SongTiming } from "./song_timing";
import { BasicMIDI } from "../midi/basic_midi";
import type { SpessaSynthProcessor } from "../synthesizer/processor";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../midi/enums";
import type { SequencerEvent, SequencerEventCallback } from "./types";
import { arrayToHexString, ConsoleColors } from "../utils/other";
import { SpessaLog } from "../utils/loggin";
import type { SysExAcceptedArray } from "../utils/types";
import * as MIDIUtils from "../midi/midi_tools/midi_utils/midi_utils";

/**
 * This module is responsible for playing back {@link BasicMIDI} sequences to {@link SpessaSynthProcessor}.
 *
 * @group Sequencer
 */
export class SpessaSynthSequencer {
    /**
     * The shuffled song indexes.
     * These will be played in order when the shuffle mode is enabled.
     */
    public readonly shuffledSongIndexes: number[] = [];
    /**
     * The synthesizer connected to the sequencer.
     */
    public readonly synth: SpessaSynthProcessor;
    /**
     * If the notes that were playing when the sequencer was paused should be re-triggered.
     * This will re-trigger the notes at the same velocity when unpausing the sequencer.
     *
     * Defaults to true.
     */
    public retriggerPausedNotes = true;

    /**
     * The current loop count of the sequencer.
     * If set to `Infinity`, it will loop forever.
     * If set to `0`, the loop is disabled.
     *
     * This value will decrease with every loop.
     * Songs of 0.2 seconds or less never loop, and the count stays as it is for the songs after them.
     */
    public loopCount = 0;
    /**
     * Indicates if the sequencer should skip to the first note on event.
     * Defaults to true.
     */
    public skipToFirstNoteOn = true;

    /**
     * If the sequencer moves on to the next song in the list when a song ends.
     * When off, every song ends like the only song in a list: the sequencer pauses at its end and calls `songEnded`.
     *
     * Defaults to true.
     */
    public autoNextSong = true;

    /**
     * A boolean indicating if the smart preloading should be enabled. It is highly recommended.
     * This causes the sequencer to {@link SpessaSynthProcessor.preload} the voices of all the songs when loading them (except for those with embedded sound banks).
     *
     * Defaults to true.
     */
    public preload = true;

    /**
     * This property can be defined as a function that listens for events.
     * All events are defined in {@link SequencerEvent}.
     *
     * > **Warning**
     * >
     * > It is also called in the middle of a seek, which sends messages and reports events like playback.
     * > It must not change the sequencer (seek, change or load songs, switch {@link externalMIDIPlayback}):
     * > the seek running at that moment would end up in a wrong state.
     *
     * @param event The event that occurred.
     */
    public onEventCall?: (event: SequencerEventCallback) => unknown;
    /**
     * The time of the first note in seconds.
     * @internal
     */
    protected firstNoteTime = 0;
    /**
     * The current event index in the sorted event list.
     * This is used to track which event is currently being processed.
     * @protected
     * @internal
     */
    protected index = 0;
    /**
     * The event times and stop indexes of the current song.
     * @internal
     */
    protected readonly timing = new SongTiming();
    /**
     * The paused time of the sequencer.
     * If the sequencer is not paused, this is undefined.
     * @internal
     */
    protected pausedTime?: number = -1;
    /**
     * Absolute time of the sequencer when it started playing.
     * It is based on the synth's current time.
     * @internal
     */
    protected absoluteStartTime = 0;
    /**
     * Counts the seeks, loop jumps and song changes, so the playback notices one made by an event callback.
     * @internal
     */
    protected positionChanges = 0;
    /**
     * If the current song is too short to loop (0.2 seconds or less).
     * @internal
     */
    protected loopDisabled = false;
    /**
     * Currently playing notes, for pressing them after pausing.
     * Map per channel, key: velocity.
     * If the `.get()` method returns nothing then this note is not playing.
     * @internal
     */
    protected readonly playingNotes: Map<number, number>[] = [];
    /**
     * Follows the MIDI port of each track in the current sequence.
     * @internal
     */
    protected ports?: PortTracker;
    /**
     * The state tracker of the seek, created for the current song on its first seek.
     * It shares {@link ports}.
     * @internal
     */
    protected seekTracker?: MIDIStateTracker;
    /**
     * The values the seek keeps, created with {@link seekTracker}.
     * @internal
     */
    protected keptValues?: KeptValues;

    /**
     * @internal
     */
    protected loadNewSequence = loadNewSequenceInternal.bind(this);
    /**
     * @internal
     */
    protected processEvent = processEventInternal.bind(this);
    /**
     * @internal
     */
    protected dispatchEvent = dispatchEventInternal.bind(this);
    /**
     * @internal
     */
    protected externalSendPort = externalSendPort.bind(this);
    /**
     * @internal
     */
    protected setTimeTo: typeof seek = seek.bind(this);

    /**
     * Initializes a new sequencer without any songs loaded.
     * @param spessasynthProcessor The synthesizer instance to use with this sequencer.
     */
    public constructor(spessasynthProcessor: SpessaSynthProcessor) {
        this.synth = spessasynthProcessor;
        this.absoluteStartTime = this.synth.currentTime;
        // Use the actual count of the synth channels (as it may have grown)
        this.playingNotes = this.synth.midiChannels.map(
            () => new Map<number, number>()
        );
        this.processTick = processTick.bind(this);
    }

    /**
     * @internal
     */
    protected _songs: readonly BasicMIDI[] = [];

    /**
     * Sequencer's current song list. Use {@link loadNewSongList} to change it.
     */
    public get songs() {
        return this._songs;
    }

    /**
     * @internal
     */
    protected _isFinished = false;

    /**
     * Indicates if the sequencer has finished playing the song list.
     */
    public get isFinished() {
        return this._isFinished;
    }

    /**
     * @internal
     */
    protected _midiData?: BasicMIDI;

    // noinspection JSUnusedGlobalSymbols
    /**
     * The currently loaded MIDI data.
     */
    public get midiData() {
        return this._midiData;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The length of the current sequence in seconds.
     */
    public get duration() {
        return this._midiData?.duration ?? 0;
    }

    /**
     * @internal
     */
    protected _songIndex = 0;

    // noinspection JSUnusedGlobalSymbols
    /**
     * The current song index in the song list.
     * If shuffle mode is enabled, this is the index of the shuffled song list.
     *
     * This field can be set to trigger a change.
     */
    public get songIndex(): number {
        return this._songIndex;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The current song index in the song list.
     * If shuffle mode is enabled, this is the index of the shuffled song list.
     *
     * This field can be set to trigger a change.
     */
    public set songIndex(value: number) {
        // No songs to select
        if (this._songs.length === 0) return;
        this._songIndex = Math.max(0, value % this._songs.length);
        this.loadCurrentSong();
    }

    /**
     * @internal
     */
    protected _shuffleMode = false;

    // noinspection JSUnusedGlobalSymbols
    /**
     * Controls if the sequencer should shuffle the songs in the song list.
     * If true, the sequencer will play the songs in a random order.
     * Songs are shuffled on a {@link SpessaSynthSequencer.loadNewSongList `loadNewSongList`} call.
     */
    public get shuffleMode(): boolean {
        return this._shuffleMode;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Controls if the sequencer should shuffle the songs in the song list.
     * If true, the sequencer will play the songs in a random order.
     * Songs are shuffled on a {@link SpessaSynthSequencer.loadNewSongList `loadNewSongList`}  call.
     */
    public set shuffleMode(on: boolean) {
        this._shuffleMode = on;
    }

    /**
     * @internal
     */
    protected _externalMIDIPlayback = false;

    /**
     * If the MIDI messages should be sent to an event instead of the synth.
     * This is used by `spessasynth_lib` to pass them over to Web MIDI API.
     *
     * If true, {@link SequencerEvent.midiMessage} will be emitted.
     *
     * This field can be set to trigger a change: the notes end where they played before.
     *
     * > **Tip**
     * >
     * > A seek sends a GS reset, then the file's messages up to the new time without the notes.
     * > Most controllers, pitch wheels, pressures and parameter System Exclusives are sent only with their last value,
     * > in the form the file wrote them (a channel message or a part System Exclusive) and in the order they were
     * > written. Bank select, data entry and parameter selection go out every time, like everything else
     * > (program changes, resets, other System Exclusives), in file order. The controllers that stop notes are
     * > left out, and CC 84 (portamento control) is sent once at the end.
     */
    public get externalMIDIPlayback() {
        return this._externalMIDIPlayback;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * If the MIDI messages should be sent to an event instead of the synth.
     * This is used by `spessasynth_lib` to pass them over to Web MIDI API.
     *
     * If true, {@link SequencerEvent.midiMessage} will be emitted.
     *
     * This field can be set to trigger a change: the notes end where they played before.
     */
    public set externalMIDIPlayback(value: boolean) {
        if (value === this._externalMIDIPlayback) return;
        // The old target gets nothing from the song anymore, so its notes and pedals would stay down
        this.sendMIDIAllOff();
        this._externalMIDIPlayback = value;
    }

    /**
     * Internal playback rate.
     * @internal
     */
    protected _playbackRate = 1;

    // noinspection JSUnusedGlobalSymbols
    /**
     * The sequencer's playback rate.
     * This is the rate at which the sequencer plays back the MIDI data.
     *
     * This field can be set to trigger a change.
     */
    public get playbackRate() {
        return this._playbackRate;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The sequencer's playback rate.
     * This is the rate at which the sequencer plays back the MIDI data.
     *
     * This field can be set to trigger a change.
     * @param value the playback rate to set.
     * @throws RangeError if the rate isn't a finite number above 0. Use {@link pause} to stop the song.
     */
    public set playbackRate(value: number) {
        if (!(value > 0 && value < Infinity))
            throw new RangeError(
                `The playback rate must be a finite number above 0, got ${value}.`
            );
        const t = this.currentTime;
        this._playbackRate = value;
        this.recalculateStartTime(t);
    }

    /**
     * The current time of the sequencer.
     * This is the time in seconds since the sequencer started playing.
     *
     * This field can be set to trigger a change.
     */
    public get currentTime() {
        // Return the paused time if it's set to something other than undefined
        return (
            this.pausedTime ??
            (this.synth.currentTime - this.absoluteStartTime) *
                this._playbackRate
        );
    }

    /**
     * The current time of the sequencer.
     * This is the time in seconds since the sequencer started playing.
     *
     * This field can be set to trigger a change.
     *
     * > **Tip**
     * >
     * > While the song loops, a time after the loop end stops at the loop end, playback never gets past it.
     *
     * > **Tip**
     * >
     * > Setting the time resets the synthesizer and plays the file up to the new time without its notes,
     * > with only the last value of each controller and parameter. The synthesizer gets these messages like an external
     * > device would (see {@link externalMIDIPlayback}). Notes held from before the new time don't sound until they
     * > are played again, and a held sostenuto pedal holds no notes.
     * @param time the time to set in seconds.
     */
    public set currentTime(time) {
        if (!this._midiData) {
            return;
        }
        if (this.paused) {
            this.pausedTime = time;
        }
        if (time > this.endTime || time < 0) {
            // Time is 0
            this.setTimeTicks(
                this.skipToFirstNoteOn ? this._midiData.firstNoteOn - 1 : 0
            );
        } else if (this.skipToFirstNoteOn && time < this.firstNoteTime) {
            this.setTimeTicks(this._midiData.firstNoteOn - 1);
            return;
        } else {
            // Playback never passes an active loop's end, a seek past it stops there
            this.timing.update();
            const target = this.loopActive
                ? Math.min(time, this.timing.loopEndTime)
                : time;
            for (const ch of this.playingNotes) ch.clear();
            this.callEvent("timeChange", { newTime: target });
            this.setTimeTo(target);
        }
    }

    /**
     * A boolean indicating if the sequencer is currently paused.
     */
    public get paused() {
        return this.pausedTime !== undefined;
    }

    /**
     * Where the song ends in seconds: the duration, or an active loop's end set past it.
     * @internal
     */
    protected get endTime() {
        if (!this._midiData) return 0;
        const { duration } = this._midiData;
        if (!this.loopActive) return duration;
        this.timing.update();
        return Math.max(duration, this.timing.loopEndTime);
    }

    /**
     * If the song loops at its loop end. A loop that starts at or after its end counts as no loop, and so does
     * any loop in a song of 0.2 seconds or less.
     * Playback and both seeks take their end from it.
     * @internal
     */
    protected get loopActive() {
        const loop = this._midiData?.loop;
        return (
            this.loopCount > 0 &&
            !this.loopDisabled &&
            loop !== undefined &&
            loop.start < loop.end
        );
    }

    /**
     * Processes all messages at the current time.
     * Call this every rendering quantum to process the sequencer events in real-time.
     *
     * @example
     * ```ts
     * while (filledSamples < sampleCount) {
     *     // Process sequencer
     *     seq.processTick();
     *     // Render
     *     const bufferSize = Math.min(BUFFER_SIZE, sampleCount - filledSamples);
     *     synth.process(outLeft, outRight, filledSamples, bufferSize);
     *     filledSamples += bufferSize;
     * }
     * ```
     */
    public processTick() {
        // Patched in constructor.
    }

    /**
     * Starts or resumes the playback of the sequencer.
     * If the sequencer is paused, it will resume from the paused time.
     */
    public play() {
        if (!this._midiData) {
            SpessaLog.warn(
                "No songs loaded in the sequencer. Ignoring the play call."
            );
            return;
        }
        if (!this.hasPlayableSong) {
            SpessaLog.warn(
                "Every song in the list has a duration of 0. Ignoring the play call."
            );
            return;
        }

        // Reset the time
        if (this.currentTime >= this.endTime) {
            this.currentTime = 0;
        }

        // Unpause if paused
        if (this.paused) {
            // Adjust the start time
            this.recalculateStartTime(this.pausedTime ?? 0);
        }
        // Do not retrigger if external playback is enabled since we're not tracking notes there
        if (this.retriggerPausedNotes && !this.externalMIDIPlayback) {
            for (
                let channel = 0;
                channel < this.playingNotes.length;
                channel++
            ) {
                const ch = this.playingNotes[channel];
                for (const [midiNote, velocity] of ch) {
                    this.sendMIDINoteOn(channel, midiNote, velocity);
                }
            }
        }
        this.pausedTime = undefined;
        this._isFinished = false;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Pauses the playback.
     */
    public pause() {
        this.pauseInternal(false);
    }

    /**
     * Loads a new song list into the sequencer.
     * @param midiBuffers The list of songs to load.
     */
    public loadNewSongList(midiBuffers: BasicMIDI[]) {
        /**
         * Parse the MIDIs (only the array buffers, MIDI is unchanged)
         */
        this._songs = midiBuffers;
        if (this._songs.length === 0) {
            // The old song isn't in the list anymore, so it can't go on to a next song
            this.unloadSong();
            this.callEvent("songListChange", { newSongList: [] });
            return;
        }
        this._songIndex = 0;
        this.shuffleSongIndexes();
        this.callEvent("songListChange", { newSongList: [...this._songs] });
        // Preload all songs (without embedded sound banks)
        if (this.preload) {
            // The new songs don't play with the old song's bank
            this.synth.clearEmbeddedSoundBank();
            SpessaLog.group("%cPreloading all songs...", ConsoleColors.info);
            try {
                for (const song of this._songs) {
                    if (song.embeddedSoundBank === undefined) {
                        this.synth.preload(
                            song.getUsedProgramsAndKeys(
                                this.synth.soundBankManager,
                                0
                            )
                        );
                    }
                }
            } catch (error) {
                this.unloadSong();
                throw error;
            } finally {
                SpessaLog.groupEnd();
            }
        }

        this.loadCurrentSong();
    }

    /**
     * Leaves the sequencer without a song, for when the next one can't be loaded.
     * @internal
     */
    protected unloadSong() {
        this._midiData = undefined;
        this.positionChanges++;
        this._isFinished = true;
        // Release the notes and pedals of the old song, as nothing else will. It may be paused already.
        // This comes before removing the bank, as a presetListChange listener may throw
        this.sendMIDIAllOff();
        this.pausedTime = 0;
        this.synth.clearEmbeddedSoundBank();
    }

    /**
     * @internal
     */
    protected callEvent<K extends keyof SequencerEvent>(
        type: K,
        data: SequencerEvent[K]
    ) {
        this.onEventCall?.({
            type,
            data
        } as SequencerEventCallback);
    }

    /**
     * @internal
     */
    protected pauseInternal(isFinished: boolean) {
        if (this.paused) {
            return;
        }
        this.stop();
        if (isFinished) {
            this.callEvent("songEnded", {});
        }
    }

    /**
     * @internal
     */
    protected songIsFinished() {
        this._isFinished = true;
        if (this._songs.length === 1 || !this.autoNextSong) {
            this.pauseInternal(true);
            return;
        }
        this._songIndex++;
        this._songIndex %= this._songs.length;
        this.loadCurrentSong();
    }

    /**
     * Stops the playback
     * @internal
     */
    protected stop() {
        this.pausedTime = this.currentTime;
        // A paused song still needs the pedal when it goes on
        this.sendMIDIAllOff(!this._isFinished);
    }

    /**
     * Adds a new port (16 channels) to the synth.
     * @internal
     */
    protected addNewMIDIPort() {
        for (let i = 0; i < 16; i++) {
            this.synth.createMIDIChannel();
            this.playingNotes.push(new Map<number, number>());
        }
    }

    /**
     * @internal
     */
    protected sendMIDIMessage(message: number[], port: number) {
        if (!this.externalMIDIPlayback) {
            SpessaLog.warn(
                `Attempting to send ${arrayToHexString(message)} to the synthesizer via sendMIDIMessage. This shouldn't happen!`
            );
            return;
        }
        this.callEvent("midiMessage", {
            message,
            time: this.synth.currentTime,
            port
        });
    }

    /**
     * Ends every note.
     * @param keepsPedal If the synthesizer's hold pedals stay as they are, it ends the held notes without them.
     * An external device may not, so there they always go up.
     * @internal
     */
    protected sendMIDIAllOff(keepsPedal = false) {
        const channelCount = this.synth.midiChannels.length;
        // Disable sustain on every port
        if (!keepsPedal || this.externalMIDIPlayback)
            for (let i = 0; i < channelCount; i++) {
                this.sendMIDICC(i, MIDIControllers.sustainPedal, 0);
            }
        if (!this.externalMIDIPlayback) {
            this.synth.stopAll();
            return;
        }
        // External
        // Off all playing notes
        for (let channel = 0; channel < this.playingNotes.length; channel++) {
            const ch = this.playingNotes[channel];
            for (const midiNote of ch.keys())
                this.sendMIDINoteOff(channel, midiNote);
        }

        // Send off controllers
        for (let c = 0; c < channelCount; c++) {
            this.sendMIDICC(c, MIDIControllers.allNotesOff, 0);
        }
    }

    /**
     * @internal
     */
    protected sendMIDIReset() {
        this.sendMIDIAllOff();
        if (!this.externalMIDIPlayback) {
            this.synth.reset();
            return;
        }
        this.sendMIDISysEx(
            MIDIUtils.gs(
                0x40, // System parameter - Address
                0x00, // Global mode parameter -  Address
                0x7f, // MODE SET - Address
                [0x00] // 00 = GS Reset - Data
            )
        );
    }

    /**
     * @internal
     */
    protected loadCurrentSong() {
        let index = this._songIndex;
        if (this._shuffleMode) {
            index = this.shuffledSongIndexes[this._songIndex];
        }
        this.loadNewSequence(this._songs[index]);
        // A song with a duration of 0 plays like any other and the list goes on after it.
        // Only a list of nothing but such songs pauses at 0, since it would change songs forever
        if (this.hasPlayableSong) return;
        this._isFinished = true;
        if (this.paused) this.pausedTime = 0;
        else this.recalculateStartTime(0);
        this.pauseInternal(true);
    }

    /**
     * If a song in the list has a duration above 0, so playing the list doesn't change songs forever.
     * @internal
     */
    protected get hasPlayableSong() {
        return this._songs.some((song) => song.duration > 0);
    }

    /**
     * @internal
     */
    protected shuffleSongIndexes() {
        const indexes = this._songs.map((_, i) => i);
        this.shuffledSongIndexes.length = 0;
        while (indexes.length > 0) {
            const index = indexes[Math.floor(Math.random() * indexes.length)];
            this.shuffledSongIndexes.push(index);
            indexes.splice(indexes.indexOf(index), 1);
        }
    }

    /**
     * Sets the time in MIDI ticks.
     * @param ticks the MIDI ticks to set the time to.
     * @internal
     */
    protected setTimeTicks(ticks: number) {
        if (!this._midiData) {
            return;
        }
        for (const ch of this.playingNotes) ch.clear();
        // Playback never passes an active loop's end, a seek past it stops there
        const target = this.loopActive
            ? Math.min(ticks, this._midiData.loop.end)
            : ticks;
        // A tick past the end reports the end, where the seek leaves the clock
        const seconds = Math.min(
            this._midiData.midiTicksToSeconds(target),
            this.endTime
        );
        this.callEvent("timeChange", { newTime: seconds });
        this.setTimeTo(seconds, target);
    }

    /**
     * Recalculates the absolute start time of the sequencer.
     * @param time the time in seconds to recalculate the start time for.
     * @internal
     */
    protected recalculateStartTime(time: number) {
        this.absoluteStartTime =
            this.synth.currentTime - time / this._playbackRate;
    }

    /**
     * Jumps to the loop start without any further processing (the soft loop).
     * @internal
     */
    protected jumpToLoopStart() {
        if (!this._midiData) {
            return;
        }
        this.positionChanges++;
        this.sendMIDIAllOff();
        // The note offs on the skipped loop end tick never come, the all-off ended those notes
        for (const ch of this.playingNotes) ch.clear();
        const m = this._midiData;
        const timing = this.timing;
        timing.update();
        this.callEvent("timeChange", { newTime: timing.loopStartTime });
        this.recalculateStartTime(timing.loopStartTime);
        this.index = timing.loopStartIndex;

        // An event callback may have paused right before the jump
        if (this.paused) this.pausedTime = timing.loopStartTime;

        // Put the tracks on the ports they have at the loop start, the soft loop skips the seek
        this.ports!.reset();
        for (let i = 0; i < this.index; i++) {
            const { tr, ev } = m.timeline[i];
            this.ports!.update(m.tracks[tr].events[ev], tr);
        }
    }

    /*
    SEND MIDI METHOD ABSTRACTIONS
    These abstract the difference between spessasynth and external MIDI
     */
    /**
     * @internal
     */
    protected sendMIDINoteOn(
        channel: number,
        midiNote: number,
        velocity: number
    ) {
        if (!this.externalMIDIPlayback) {
            this.synth.noteOn(channel, midiNote, velocity);
            return;
        }
        const midiChannel = channel % 16;
        this.sendMIDIMessage(
            [MIDIMessageTypes.noteOn | midiChannel, midiNote, velocity],
            channel >> 4
        );
    }

    /**
     * @internal
     */
    protected sendMIDINoteOff(channel: number, midiNote: number) {
        if (!this.externalMIDIPlayback) {
            this.synth.noteOff(channel, midiNote);
            return;
        }
        const midiChannel = channel % 16;
        this.sendMIDIMessage(
            [
                MIDIMessageTypes.noteOff | midiChannel,
                midiNote,
                64 // Make sure to send velocity as well
            ],
            channel >> 4
        );
    }

    /**
     * @internal
     */
    protected sendMIDICC(channel: number, type: MIDIController, value: number) {
        if (!this.externalMIDIPlayback) {
            this.synth.controllerChange(channel, type, value);
            return;
        }
        const midiChannel = channel % 16;
        this.sendMIDIMessage(
            [MIDIMessageTypes.controllerChange | midiChannel, type, value],
            channel >> 4
        );
    }

    /**
     * @internal
     */
    protected sendMIDISysEx(syx: SysExAcceptedArray) {
        if (!this.externalMIDIPlayback) {
            this.synth.systemExclusive(syx);
            return;
        }
        // A song can leave port A out, its device is on the first port it plays on
        this.sendMIDIMessage(
            [MIDIMessageTypes.systemExclusive, ...syx],
            this._midiData?.playedDevicePorts[0] ?? 0
        );
    }
}
