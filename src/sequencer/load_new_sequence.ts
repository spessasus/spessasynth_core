import { ConsoleColors, formatTime } from "../utils/other";
import { SpessaLog } from "../utils/loggin";
import { BasicMIDI } from "../midi/basic_midi";
import type { SpessaSynthSequencer } from "./sequencer";

/**
 * Assigns a MIDI port channel offset to a track.
 * @param trackNum The track number to assign the port to.
 * @param port The MIDI port number to assign.
 */
export function assignMIDIPortInternal(
    this: SpessaSynthSequencer,
    trackNum: number,
    port: number
) {
    // Do not assign ports to empty tracks
    if (this._midiData!.tracks[trackNum].channels.size === 0) {
        return;
    }

    // Assign new 16 channels if the port is not occupied yet
    if (this.midiPortChannelOffset === 0) {
        this.midiPortChannelOffset += 16;
        this.midiPortChannelOffsets[port] = 0;
    }

    if (this.midiPortChannelOffsets[port] === undefined) {
        if (this.synth.midiChannels.length < this.midiPortChannelOffset + 15) {
            this.addNewMIDIPort();
        }
        this.midiPortChannelOffsets[port] = this.midiPortChannelOffset;
        this.midiPortChannelOffset += 16;
    }

    this.currentMIDIPorts[trackNum] = port;
}

/**
 * Loads a new sequence internally.
 * @param parsedMIDI The parsed MIDI data to load.
 */
export function loadNewSequenceInternal(
    this: SpessaSynthSequencer,
    parsedMIDI: BasicMIDI
) {
    this.oneTickToSeconds = 60 / (120 * parsedMIDI.timeDivision);
    // Clear old embedded bank if exists
    this.synth.clearEmbeddedSoundBank();

    // Check for embedded soundfont
    if (parsedMIDI.embeddedSoundBank !== undefined) {
        SpessaLog.info(
            "%cEmbedded soundbank detected! Using it.",
            ConsoleColors.recognized
        );
        try {
            this.synth.setEmbeddedSoundBank(
                parsedMIDI.embeddedSoundBank,
                parsedMIDI.bankOffset
            );

            // Preload if it has an embedded sound bank
            if (this.preload) {
                parsedMIDI.preloadSynth(this.synth);
            }
        } catch (error) {
            this.unloadSong();
            throw error;
        }
    }
    // The song only counts as loaded once its bank is,
    // Otherwise play would start it without the bank
    this._midiData = parsedMIDI;
    this.isFinished = false;

    // Copy over the port data
    this.currentMIDIPorts = this._midiData.tracks.map((t) => t.port);

    // Clear last port data
    this.midiPortChannelOffset = 0;
    this.midiPortChannelOffsets = {};
    // Assign port offsets
    for (const [trackIndex, track] of this._midiData.tracks.entries()) {
        this.assignMIDIPort(trackIndex, track.port);
    }
    this.firstNoteTime = this._midiData.midiTicksToSeconds(
        this._midiData.firstNoteOn
    );
    SpessaLog.info(
        `%cTotal song time: ${formatTime(Math.ceil(this._midiData.duration)).time}`,
        ConsoleColors.recognized
    );
    this.callEvent("songChange", { songIndex: this._songIndex });

    if (this._midiData.duration === 0) {
        // The song is loaded, but there is nothing to play
        // https://github.com/spessasus/SpessaSynth/issues/106
        SpessaLog.warn("This MIDI file has a duration of exactly 0 seconds.");
        // Release the notes of the previous song here too
        this.pause();
        this.pausedTime = 0;
        this.isFinished = true;
        return;
    }

    if (this._midiData.duration <= 0.2) {
        SpessaLog.warn(
            `%cVery short song: (${formatTime(Math.round(this._midiData.duration)).time}). Disabling loop!`,
            ConsoleColors.warn
        );
        this.loopCount = 0;
    }
    // Reset the time
    this.currentTime = 0;
}
