import type { SpessaSynthProcessor } from "../processor";
import type { MIDIChannel } from "./channel/midi_channel";
import { buildReceiveTable } from "../../midi/midi_tools/state_tracker/receive_rules";

/**
 * The receive list of a channel number no channel listens to.
 */
const NO_RECEIVERS = new Array<MIDIChannel>();

/**
 * The channels that receive a channel message, from the receive table.
 * The F5 port select offset applies here, so it works with the receive channels too.
 * @param channel The channel number of the message.
 */
export function receiversOfInternal(
    this: SpessaSynthProcessor,
    channel: number
) {
    if (this.receiversDirty) {
        this.receiversDirty = false;
        // Rebuilds only happen on Rx changes and resets
        buildReceiveTable(
            this.midiChannels,
            (ch) => ch.midiParameters.rxChannel,
            this.receivers
        );
    }
    return (
        this.receivers[channel + this.portSelectChannelOffset] ?? NO_RECEIVERS
    );
}
