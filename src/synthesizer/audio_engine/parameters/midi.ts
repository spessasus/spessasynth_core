import type { GlobalMIDIParameter } from "../../../midi/parameters/global";
import type { SpessaSynthProcessor } from "../../processor";
import type { GlobalMIDIParameterChangeEvent } from "../../events";

/**
 * Sets a global MIDI parameter of the synthesizer.
 * @param parameter The type of the global MIDI parameter to set.
 * @param value The value to set for the global MIDI parameter.
 */
export function setMIDIParameterInternal<P extends keyof GlobalMIDIParameter>(
    this: SpessaSynthProcessor,
    parameter: P,
    value: GlobalMIDIParameter[P]
) {
    if (this.lockedMIDIParameters[parameter]) return;
    // @ts-expect-error Only setter here, readonly for consumers
    this.midiParameters[parameter] = value;

    for (const ch of this.midiChannels) ch.updateInternalParams();

    this.callEvent("globalParamChange", {
        parameter,
        value
    } as GlobalMIDIParameterChangeEvent);
}

/**
 * Locks or unlocks a given Global MIDI Parameter.
 * This prevents any changes to it until it's unlocked.
 * @param parameter The Global MIDI Parameter to lock.
 * @param isLocked If the parameter should be locked.
 */
export function lockMIDIParameterInternal<P extends keyof GlobalMIDIParameter>(
    this: SpessaSynthProcessor,
    parameter: P,
    isLocked: boolean
) {
    this.lockedMIDIParameters[parameter] = isLocked;
}
