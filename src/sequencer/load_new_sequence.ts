import { ConsoleColors, formatTime } from "../utils/other";
import { SpessaLog } from "../utils/loggin";
import { BasicMIDI } from "../midi/basic_midi";
import type { SpessaSynthSequencer } from "./sequencer";
import { PortTracker } from "../midi/midi_tools/port_tracker";

/**
 * Loads a new sequence internally.
 * @param parsedMIDI The parsed MIDI data to load.
 */
export function loadNewSequenceInternal(
    this: SpessaSynthSequencer,
    parsedMIDI: BasicMIDI
) {
    this.positionChanges++;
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
                this.synth.preload(
                    parsedMIDI.getUsedProgramsAndKeys(
                        this.synth.soundBankManager,
                        0
                    )
                );
            }
        } catch (error) {
            this.unloadSong();
            throw error;
        }
    }
    // The song only counts as loaded once its bank is,
    // Otherwise play would start it without the bank
    this._midiData = parsedMIDI;
    this.timing.load(parsedMIDI);
    this.index = 0;
    this._isFinished = false;

    // Copy over the port data
    this.ports = new PortTracker(this._midiData);
    // The external seek's tracker follows the song and shares its port tracker
    this.seekTracker = undefined;
    this.keptValues = undefined;
    // Add the channels the song needs, never remove any
    while (this.synth.midiChannels.length < this._midiData.midiChannelCount)
        this.addNewMIDIPort();
    this.firstNoteTime = this._midiData.midiTicksToSeconds(
        this._midiData.firstNoteOn
    );
    SpessaLog.info(
        `%cTotal song time: ${formatTime(Math.ceil(this._midiData.duration))}`,
        ConsoleColors.recognized
    );
    // Only this song doesn't loop, the loop count stays for the next songs
    this.loopDisabled = this._midiData.duration <= 0.2;
    this.callEvent("songChange", { songIndex: this._songIndex });

    if (this._midiData.duration === 0) {
        // There is nothing to play, so the song ends on the next tick like any other
        // https://github.com/spessasus/SpessaSynth/issues/106
        SpessaLog.warn("This MIDI file has a duration of exactly 0 seconds.");
    } else if (this.loopDisabled) {
        SpessaLog.warn(
            `%cVery short song: (${formatTime(Math.round(this._midiData.duration))}). Disabling loop!`,
            ConsoleColors.warn
        );
    }
    // Reset the time
    this.currentTime = 0;
}
