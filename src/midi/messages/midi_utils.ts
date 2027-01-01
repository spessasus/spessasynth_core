/**
 * Useful utilities for manipulating and parsing System Exclusive and other MIDI 1.0 messages.
 *
 * @group MIDI.Protocol
 * @module
 */
export { gs, gsMessage, xg, xgMessage, deviceControl, reset } from "./messages";
export { gsPartToChannel, channelToGSPart } from "./addresses";
export {
    systemOf,
    getTempo,
    analyzeSysEx,
    analyzeRPN,
    analyzeNRPN
} from "./analyze";
export { DEFAULT_MIDI_ENCODE_OPTIONS, fromAnalyzedMessage } from "./encode";
