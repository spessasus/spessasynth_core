import { MIDIMessage } from "../../midi_message";
import type { MIDISystem } from "../../types";
import { rolandChecksum } from "../sysex_data";

/**
 * Gets raw GS Data set 1 (DT1) System Exclusive message bytes.
 *
 * > **Tip**
 * >
 * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf)
 * > for the addresses for specific parameters.
 *
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The binary data of the MIDI message, excluding the starting `0xF0` byte.
 */
export function gs(
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    const body = [a1, a2, a3, ...data];
    return [
        0x41, // Roland
        deviceID, // Device ID (defaults to 16 on Roland)
        0x42, // GS
        0x12, // Command ID (DT1)
        ...body,
        rolandChecksum(body),
        0xf7 // End of exclusive
    ];
}

/**
 * Gets a GS Data set 1 (DT1) System Exclusive MIDI message.
 *
 * > **Tip**
 * >
 * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf)
 * > for the addresses for specific parameters.
 *
 * @param ticks The MIDI tick time of the message.
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The System Exclusive MIDI message.
 */
export function gsMessage(
    ticks: number,
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    return MIDIMessage.systemExclusive(ticks, gs(a1, a2, a3, data, deviceID));
}

/**
 * Gets raw XG System Exclusive message bytes.
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The binary data of the MIDI message, excluding the starting `0xF0` byte.
 */
export function xg(
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    return [
        0x43, // Yamaha
        deviceID, // Device ID (defaults to 16 on Yamaha)
        0x4c, // XG
        a1,
        a2,
        a3,
        ...data,
        0xf7 // End of exclusive
    ];
}

/**
 * Gets a XG System Exclusive MIDI message.
 * @param ticks The tick time of the message.
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The System Exclusive MIDI message.
 */
export function xgMessage(
    ticks: number,
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    return MIDIMessage.systemExclusive(ticks, xg(a1, a2, a3, data, deviceID));
}

/**
 * Gets a raw Device Control System Exclusive message bytes.
 * @param subID The sub ID.
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 127 (broadcast) by default.
 * @returns The binary MIDI message data, excluding the starting `0xF0` byte.
 */
export function deviceControl(subID: number, data: number[], deviceID = 0x7f) {
    return [
        0x7f, // Universal realtime
        deviceID, // Device ID (defaults to broadcast)
        0x04, // Device Control
        subID,
        ...data,
        0xf7 // End of exclusive
    ];
}

/**
 * Gets a selected reset System Exclusive MIDI message.
 * @param ticks The tick time of the message.
 * @param system The system to reset into.
 * @returns The system exclusive MIDI message.
 */
export function reset(ticks: number, system: MIDISystem) {
    return MIDIMessage.systemExclusive(ticks, resetData(system));
}

/**
 * The data of a reset System Exclusive message.
 * @param system The system to reset into.
 * @returns The data, excluding the starting `0xF0` byte.
 */
export function resetData(system: MIDISystem) {
    switch (system) {
        case "gs": {
            return gs(
                0x40, // System parameter - Address
                0x00, // Global mode parameter -  Address
                0x7f, // MODE SET - Address
                [0x00] // 00 = GS Reset - Data
            );
        }

        case "xg": {
            return xg(
                0x00, // System parameter - Address
                0x00, // Global mode parameter -  Address
                0x7e, // XG On
                [0x00] // 00 = XG System On - Data
            );
        }

        case "gm": {
            return [
                0x7e, // Universal Non-Realtime
                0x7f, // Broadcast
                0x09, // General MIDI
                0x01, // General MIDI 1 On
                0xf7 // End of exclusive
            ];
        }

        case "gm2": {
            return [
                0x7e, // Universal Non-Realtime
                0x7f, // Broadcast
                0x09, // General MIDI
                0x03, // General MIDI 2 On
                0xf7 // End of exclusive
            ];
        }
    }
}
