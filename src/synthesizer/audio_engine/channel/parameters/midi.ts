import type { ChannelMIDIParameter } from "../../../../midi/parameters/channel";
import type { MIDIChannel } from "../midi_channel";
import { ModulatorControllerSources } from "../../../../soundbank/enums";
import type { ChannelMIDIParameterChangeEvent } from "../../../events";

/**
 * Sets a channel MIDI parameter of the synthesizer.
 * @param parameter The type of the channel MIDI parameter to set.
 * @param value The value to set for the channel MIDI parameter.
 * @internal
 */
export function setMIDIParameterInternal<P extends keyof ChannelMIDIParameter>(
    this: MIDIChannel,
    parameter: P,
    value: ChannelMIDIParameter[P]
) {
    if (this.lockedMIDIParameters[parameter]) return;
    // The pitch wheel indexes the 14-bit source table, so it must be a whole 0 to 16383
    if (parameter === "pitchWheel")
        value = Math.min(
            16_383,
            Math.max(0, Math.round(value as number))
        ) as ChannelMIDIParameter[P];
    // The GS range is 12 Hz either way, a larger value would bend the notes past it
    else if (parameter === "pitchOffsetFine")
        value = Math.min(
            12,
            Math.max(-12, value as number)
        ) as ChannelMIDIParameter[P];
    const changed = this._midiParameters[parameter] !== value;
    // @ts-expect-error This is the only place where we set them
    this._midiParameters[parameter] = value;

    switch (parameter) {
        case "pitchWheel": {
            this.computeModulatorsAll(0, ModulatorControllerSources.pitchWheel);
            break;
        }

        case "rxChannel": {
            // The synthesizer rebuilds its receive table on the next channel message
            if (changed) this.synthCore.receiversDirty = true;
            break;
        }

        case "polyMode": {
            // A mode switch starts mono mode fresh, without a note to take over.
            // GS and XG SysEx may send the same mode again while a key is held, that keeps the note
            if (changed) this.lastMonoNote = -1;
            break;
        }

        case "pressure": {
            this.computeModulatorsAll(
                0,
                ModulatorControllerSources.channelPressure
            );
            break;
        }

        case "pitchWheelRange": {
            // Sounding voices follow RPN 0 through the Pitch Wheel Sensitivity source
            this.computeModulatorsAll(
                0,
                ModulatorControllerSources.pitchWheelRange
            );
            break;
        }

        case "modulationDepth": {
            // Sounding voices follow RPN 5 through the Modulation Depth Range source
            this.computeModulatorsAll(
                0,
                ModulatorControllerSources.modulationDepthRange
            );
            break;
        }

        case "cc1":
        case "cc2": {
            // The matrix reads the newly bound controller at once
            this.recomputeMatrix();
            break;
        }
    }

    this.updateInternalParams();

    this.synthCore.callEvent("channelParamChange", {
        channel: this.channel,
        parameter,
        value
    } as ChannelMIDIParameterChangeEvent);
}

/**
 * Locks or unlocks a given Channel MIDI Parameter.
 * This prevents any changes to it until it's unlocked.
 * @param parameter The Channel MIDI Parameter to lock.
 * @param isLocked If the parameter should be locked.
 */
export function lockMIDIParameterInternal<P extends keyof ChannelMIDIParameter>(
    this: MIDIChannel,
    parameter: P,
    isLocked: boolean
) {
    this.lockedMIDIParameters[parameter] = isLocked;
}
