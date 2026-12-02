import type { SysExAcceptedArray } from "../../types";
import type { MIDISystem } from "../../../soundbank/types";

/**
 * A Roland GS data set (DT1).
 * @param syx The message without the F0 byte.
 */
function isGSDataSet(syx: SysExAcceptedArray) {
    return syx[0] === 0x41 && syx[2] === 0x42 && syx[3] === 0x12;
}

/**
 * A Yamaha XG parameter change (1n). Bulk dumps (0n) and requests (2n, 3n) are laid out differently.
 * @param syx The message without the F0 byte.
 */
function isXGParameterChange(syx: SysExAcceptedArray) {
    return syx[0] === 0x43 && syx[2] === 0x4c && (syx[1] & 0xf0) === 0x10;
}

/**
 * SYSTEM MODE SET (00 00 7F) with 00 (GS reset) or 01 (double module mode), for a GS data set.
 * @param syx The message without the F0 byte.
 */
function isGSModeSet(syx: SysExAcceptedArray) {
    const data = Math.min(syx[7], 127);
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
    return deviceID === -1 || syx[1] === 0x7f || syx[1] === deviceID;
}

/**
 * GM mode only receives the mode messages of GS and XG (the resets and the GS exit).
 * @param syx The message without the F0 byte.
 * @returns True if a synth in GM mode ignores the message.
 * @internal
 */
export function gmIgnoresSysEx(syx: SysExAcceptedArray) {
    if (isGSDataSet(syx)) {
        // Only block A's mode parameter (40 00 7F) passes, block B's (50 00 7F) is dropped like other GS messages
        const modeParameter =
            syx[4] === 0x40 && syx[5] === 0x00 && syx[6] === 0x7f;
        return !isGSModeSet(syx) && !modeParameter;
    }
    // XG system on and all parameter reset
    return isXGParameterChange(syx) && !isXGReset(syx);
}

/**
 * Decides if a System Exclusive resets the synth, and to which system.
 * The caller first decides if the message reaches the synth at all (device ID, GM mode).
 * @param syx The message without the F0 byte.
 * @returns The system to reset to, or undefined if the message is not a reset.
 * @internal
 */
export function sysExResetSystem(syx: SysExAcceptedArray) {
    if (isGSDataSet(syx)) {
        // GS reset, also the double module mode
        if (isGSModeSet(syx)) return "gs";
        const data = Math.min(syx[7], 127);
        // The mode set of the system parameters, 50 means block B
        if (
            (syx[4] === 0x40 || syx[4] === 0x50) &&
            syx[5] === 0x00 &&
            syx[6] === 0x7f
        ) {
            if (data === 0x00) return "gs";
            // GS mode off
            if (data === 0x7f) return "gm";
        }
        return undefined;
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
 * Decides what happens to a System Exclusive, in the synthesizer's order: a port select (F5, live input only)
 * and a message for another device are ignored, GM mode ignores GS and XG messages except the mode messages,
 * GS block B from position C or D of a group reaches nothing, then a reset message resets, everything else applies.
 * @param syx The message without the F0 byte.
 * @param port The port the message arrives on, -1 for none.
 * @param deviceID The device ID of the synth, -1 accepts every ID.
 * @param system The current MIDI system.
 * @internal
 */
export function sysExAction(
    syx: SysExAcceptedArray,
    port: number,
    deviceID: number,
    system: MIDISystem
) {
    const ignored =
        syx[0] === 0xf5 ||
        !sysExDeviceMatches(syx, deviceID) ||
        (system === "gm" && gmIgnoresSysEx(syx)) ||
        gsIgnoredFromPort(syx, port);
    const action: SysExAction = ignored
        ? "ignore"
        : (sysExResetSystem(syx) ?? "apply");
    return action;
}
