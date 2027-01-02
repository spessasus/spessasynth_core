import { getStringBytes } from "../../utils/byte_functions/string";
import {
    encodeLegacyText,
    encodeUTF8,
    readInfoText
} from "../../utils/byte_functions/utf8";
import type { ExtendedSF2Chunks } from "./write/types";

// The names of presets, instruments, samples and curves (SFe 4.0, sections 5.6 and 9)

/**
 * Decodes a name after both of its halves were joined, since a character can be divided between them.
 * @param name The name as the file stores it, with one character for each byte.
 * @param isSFe If the file is an SFe file, which only has UTF-8. Old SF2 files use Latin-1.
 */
export function decodeName(name: string, isSFe: boolean) {
    return readInfoText(getStringBytes(name), !isSFe);
}

/**
 * Writes a name: the first 20 bytes to pdta and the next 20 to xdta.
 * SFe stores UTF-8. SF2 software expects one byte for each character, so a name that fits Latin-1 is written that way.
 * @param limit The most bytes the name can have, 20 if the file has no xdta.
 */
export function writeName(
    { pdta, xdta }: ExtendedSF2Chunks,
    name: string,
    isSFe: boolean,
    limit: number
) {
    const bytes = (isSFe ? encodeUTF8 : encodeLegacyText)(name, limit);
    pdta.set(bytes.subarray(0, 20), pdta.currentIndex);
    xdta.set(bytes.subarray(20, 40), xdta.currentIndex);
    pdta.currentIndex += 20;
    xdta.currentIndex += 20;
}
