import type { MIDIChannel } from "./midi_channel";
import { MIDIControllers } from "../../../midi/enums";
import { GeneratorTypes } from "../../../soundbank/basic_soundbank/generator_types";
import {
    isMonoPart,
    monoRestoreNote
} from "../../../midi/midi_tools/state_tracker/part_rules";

/**
 * Releases a note by its MIDI note number.
 * If the synthesizer is in high performance mode and the channel is not a drum channel,
 * or the drum channel has an rxNoteOff enabled,
 * it kills the note instead of releasing it.
 * @param midiNote The MIDI note number to release (0-127).
 */
export function noteOff(this: MIDIChannel, midiNote: number) {
    if (midiNote > 127 || midiNote < 0) return;
    // The key is released in both paths, so mono mode does not restore it
    this.playingNotes[midiNote] = false;

    if (
        // If high performance mode, kill notes instead of stopping them
        (this.synthCore.systemParameters.blackMIDIMode &&
            // If the channel is percussion channel, do not kill the notes
            !this._drumChannel) ||
        // If "receive note off" is enabled, kill the note (force quick release)
        (this._drumChannel && this.drumParams[midiNote].rxNoteOff)
    ) {
        // Instantly kill the note (not during a seek, its notes never sound and the tails from before it stay)
        if (!this.synthCore.seeking) this.killNote(midiNote);
        this.synthCore.callEvent("noteOff", {
            midiNote,
            channel: this.channel
        });
        return;
    }

    // A drum part ignores mono mode
    const mono = isMonoPart(this._midiParameters.polyMode, this._drumChannel);
    // Mono mode overrides sustain
    const sustain =
        this._midiControllers[MIDIControllers.sustainPedal] >= 8192 && !mono;
    let vc = 0;
    const noteID = this.noteOffID[midiNote];
    // Only update if note on is above this
    // Testcase: overlapping_notes_test (multiple note off)
    if (noteID < this.noteOnID[midiNote]) this.noteOffID[midiNote]++;

    if (this._voiceCount > 0)
        for (const v of this.synthCore.voices) {
            if (
                !(
                    v.channel === this.channel &&
                    v.isActive &&
                    v.midiNote === midiNote &&
                    v.noteID === noteID
                ) ||
                v.isInRelease
            ) {
                continue;
            }

            // Voices that ignore note off play out on their own (XG drum "Rcv Note Off")
            // They are not held either, so the sustain pedal does not release them
            if (v.modulatedGenerators[GeneratorTypes.ignoreNoteOff] === 0) {
                if (sustain) v.isHeld = true;
                else v.releaseVoice(this.synthCore.currentTime);
            } else if (v.loopingMode === 2) {
                // Start on release never starts its sample here, so end the silent voice instead of leaking it
                v.isActive = false;
            }

            if (++vc >= this._voiceCount) break; // We already checked all the voices
        }
    this.synthCore.callEvent("noteOff", {
        midiNote,
        channel: this.channel
    });

    // Mono mode, restore highest still pressed note
    if (!mono) return;
    // With no key held, the last mono note is kept, so the next note of another key takes the voice over.
    // That happens even while the voice is still in its release, like the Sound Canvas
    // Testcase: Sound Canvas MIDI Collection_Nintendo_Mario_sm1_01.mid (ghost notes cut the long release)
    const restore = monoRestoreNote(
        this.playingNotes,
        this.lastMonoNote,
        midiNote
    );
    // The note will be set automatically in noteOn
    if (restore !== -1) this.noteOn(restore, this.lastMonoVelocity, false);
}
