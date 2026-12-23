import type { SysExAcceptedArray } from "../../types";
import type { MIDISystem } from "../../../soundbank/types";
import { isWholeParameterMessage } from "../sysex_data";

/**
 * A Roland GS data set (DT1) with its whole address and data byte.
 * A cut off message is not a reset, like it sets no other parameter.
 * @param syx The message without the F0 byte.
 */
function isGSDataSet(syx: SysExAcceptedArray) {
    return (
        syx[0] === 0x41 &&
        syx[2] === 0x42 &&
        syx[3] === 0x12 &&
        isWholeParameterMessage(syx, 4)
    );
}

/**
 * A Yamaha XG parameter change (1n) with its whole address and data byte.
 * A bulk dump (0n) is never a reset: it holds one block of the parameter change tables, and the resets are outside
 * every block. Requests (2n, 3n) set nothing.
 * @param syx The message without the F0 byte.
 */
function isXGParameterChange(syx: SysExAcceptedArray) {
    return (
        syx[0] === 0x43 &&
        syx[2] === 0x4c &&
        (syx[1] & 0xf0) === 0x10 &&
        isWholeParameterMessage(syx, 3)
    );
}

/**
 * SYSTEM MODE SET (00 00 7F) with 00 (GS reset) or 01 (double module mode), for a GS data set.
 * @param syx The message without the F0 byte.
 */
function isGSModeSet(syx: SysExAcceptedArray) {
    const data = syx[7];
    return (
        syx[4] === 0x00 &&
        syx[5] === 0x00 &&
        syx[6] === 0x7f &&
        (data === 0x00 || data === 0x01)
    );
}

/**
 * XG system on (7E) or XG all parameter reset (7F), for an XG parameter change.
 * @param syx The message without the F0 byte.
 */
function isXGReset(syx: SysExAcceptedArray) {
    return (
        syx[3] === 0x00 &&
        syx[4] === 0x00 &&
        (syx[5] === 0x7e || syx[5] === 0x7f)
    );
}

/**
 * Checks if a System Exclusive is meant for this device.
 * @param syx The message without the F0 byte.
 * @param deviceID The device ID of the synth, -1 accepts every ID.
 * @returns True if the device ID matches or the message is a broadcast (7F).
 * @internal
 */
export function sysExDeviceMatches(syx: SysExAcceptedArray, deviceID: number) {
    if (deviceID === -1 || syx[1] === 0x7f) return true;
    // The XG device ID is the parameter change form (1n), a bulk dump (0n) with the same device number matches it
    if (syx[0] === 0x43 && syx[2] === 0x4c && (syx[1] & 0xf0) === 0x00)
        return (syx[1] | 0x10) === deviceID;
    return syx[1] === deviceID;
}

/**
 * Decides if a System Exclusive resets the synth, and to which system.
 * The caller first decides if the message reaches the synth at all (device ID, port).
 * @param syx The message without the F0 byte.
 * @returns The system to reset to, or undefined if the message is not a reset.
 * @internal
 */
export function sysExResetSystem(syx: SysExAcceptedArray) {
    if (isGSDataSet(syx)) {
        // GS reset, also the double module mode
        if (isGSModeSet(syx)) return "gs";
        const data = syx[7];
        // The mode set of the system parameters, 50 means block B.
        // GS mode off (GS exit, 7F) resets like a GS reset on the SC-88 and SC-88Pro, no device goes to GM
        // (verified on hardware). The SC-55, SC-55mkII, SC-8850 and SC-VA ignore it
        return (syx[4] === 0x40 || syx[4] === 0x50) &&
            syx[5] === 0x00 &&
            syx[6] === 0x7f &&
            (data === 0x00 || data === 0x7f)
            ? "gs"
            : undefined;
    }
    if (isXGParameterChange(syx)) {
        return isXGReset(syx) ? "xg" : undefined;
    }
    // Non-realtime General MIDI: GM system on, GM system off and GM2 system on
    if (syx[0] === 0x7e && syx[2] === 0x09) {
        switch (syx[3]) {
            case 0x01: {
                return "gm";
            }
            case 0x02: {
                return "gs";
            }
            case 0x03: {
                return "gm2";
            }
        }
    }
    return undefined;
}

/**
 * Decides if a GS data set from a port reaches nothing: block B (50-5F) from position 2 or 3 of a group
 * is ignored entirely, parts, system parameters and mode set alike.
 * Measured on hardware for 50, 51-5F follow it.
 * @param syx The message without the F0 byte.
 * @param port The port the message arrives on.
 * @internal
 */
export function gsIgnoredFromPort(syx: SysExAcceptedArray, port: number) {
    return (
        syx[0] === 0x41 &&
        syx[2] === 0x42 &&
        syx[3] === 0x12 &&
        (syx[4] & 0xf0) === 0x50 &&
        port >= 0 &&
        (port & 3) >= 2
    );
}

/**
 * What the synthesizer does with a System Exclusive: ignore it, apply it, or reset to a system.
 * A MIDI system means "reset to it".
 * @internal
 */
export type SysExAction = "ignore" | "apply" | MIDISystem;

/**
 * Checks if a message resets the system.
 * @param action What {@link sysExAction} returned for it, undefined if it isn't a System Exclusive.
 * @internal
 */
export function isSystemReset(
    action: SysExAction | undefined
): action is MIDISystem {
    return action !== undefined && action !== "apply" && action !== "ignore";
}

/**
 * Decides what happens to a System Exclusive, in the synthesizer's order: a port select (F5, live input only)
 * and a message for another device are ignored, GS block B from position C or D of a group reaches nothing,
 * then a reset message resets, everything else applies.
 * GM mode receives GS and XG messages too, like every device verified on hardware. What GM ignores is
 * the channel bank selects and NRPN (see acceptsBankMSB and acceptsNRPNDataEntry).
 * @param syx The message without the F0 byte.
 * @param port The port the message arrives on, -1 for none.
 * @param deviceID The device ID of the synth, -1 accepts every ID.
 * @internal
 */
export function sysExAction(
    syx: SysExAcceptedArray,
    port: number,
    deviceID: number
) {
    const ignored =
        syx[0] === 0xf5 ||
        !sysExDeviceMatches(syx, deviceID) ||
        gsIgnoredFromPort(syx, port);
    const action: SysExAction = ignored
        ? "ignore"
        : (sysExResetSystem(syx) ?? "apply");
    return action;
}
