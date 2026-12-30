/**
 * Handling of the various ways of selecting patches (GS, XG, GM2).
 */
import type { MIDISystem } from "./types";
import type { MIDIPatch } from "./midi_patch";

const GM2_DEFAULT_BANK = 121;

/**
 * GM2 has a different default bank number
 */
export function getDefaultBank(sys: MIDISystem) {
    return sys === "gm2" ? GM2_DEFAULT_BANK : 0;
}

export function getDrumBank(sys: MIDISystem) {
    switch (sys) {
        default: {
            throw new Error(`${sys} doesn't have a bank MSB for drums.`);
        }

        case "gm2": {
            return 120;
        }
        case "xg": {
            return 127;
        }
    }
}

/**
 * Checks if this bank number is XG drums.
 */
export function isXGDrum(bankMSB: number) {
    /*
    Note: we omit 126 (XG SFX Drums) here, as they are unwanted most of the time.
    If they are really wanted, the direct match will match them anyway.
    Testcase: Timbres of heaven, selecting 0:127:30 picked XG SFX.
     */
    return bankMSB === 120 || bankMSB === 127;
}

/**
 * Checks if a program change on this bank selects an XG drum kit, the SFX kit (126) included.
 * Decides the XG drum setup of a part, and which banks a bank offset doesn't move,
 * unlike {@link isXGDrum} which is for the preset lookup.
 * Confirmed with syxg50
 */
export function selectsXGDrumKit(bankMSB: number) {
    return isXGDrum(bankMSB) || bankMSB === 126;
}

export function isSystemXG(system: MIDISystem) {
    return system === "gm2" || system === "xg";
}

/**
 * Checks if a patch asks for drums: a GM/GS drum patch, or for XG and GM2 an XG drum bank (see isXGDrum).
 * On channel 10 the XG SFX kit bank (126) asks for drums too, as channel 10 can't become melodic there.
 * The preset lookup falls back to drum presets for these.
 * @param patch The requested patch.
 * @param system The MIDI system.
 * @param channel10 If the request comes from a default drum channel (channel 10 of a port).
 */
export function requestsDrums(
    patch: MIDIPatch,
    system: MIDISystem,
    channel10: boolean
) {
    return (
        patch.isGMGSDrum ||
        (isSystemXG(system) &&
            (isXGDrum(patch.bankMSB) ||
                (channel10 && system === "xg" && patch.bankMSB === 126)))
    );
}

/**
 * Moves the bank of a preset by the offset of its sound bank.
 * The XG drum kits stay, since XG only finds them on their own banks.
 */
export function addBankOffset(bankMSB: number, bankOffset: number) {
    return selectsXGDrumKit(bankMSB)
        ? bankMSB
        : Math.min(bankMSB + bankOffset, 127);
}

/**
 * The reverse of {@link addBankOffset}.
 * A bank that would become one of the XG drum kits stays too (121 is the default bank of GM2, not a drum kit).
 */
export function subtractBankOffset(bankMSB: number, bankOffset: number) {
    const bank = Math.max(0, bankMSB - bankOffset);
    return selectsXGDrumKit(bankMSB) || selectsXGDrumKit(bank) ? bankMSB : bank;
}
