import { getStringBytes, readBinaryString } from "./string";

// The audio worklet has no TextDecoder and TextEncoder, and sound banks are loaded there

const REPLACEMENT = 0xff_fd;

/**
 * Decodes UTF-8 text. Every invalid sequence becomes U+FFFD, the same way as in `TextDecoder`.
 * @param data The bytes to decode.
 * @returns The text and whether all the bytes were valid.
 *
 * @remarks
 * This is here because `TextDecoder` can't be used in a worklet. See docs/extra/developer-docs.md for more details.
 */
export function decodeUTF8(data: Uint8Array) {
    let text = "";
    let valid = true;
    let i = 0;
    while (i < data.length) {
        const lead = data[i++];
        if (lead < 0x80) {
            text += String.fromCodePoint(lead);
            continue;
        }

        // The bytes that follow and the allowed range of the first one,
        // Which rules out overlong forms, surrogates and everything above U+10FFFF
        let remaining: number;
        let codePoint: number;
        let min = 0x80;
        let max = 0xbf;
        if (lead >= 0xc2 && lead <= 0xdf) {
            remaining = 1;
            codePoint = lead & 0x1f;
        } else if (lead >= 0xe0 && lead <= 0xef) {
            remaining = 2;
            codePoint = lead & 0x0f;
            if (lead === 0xe0) min = 0xa0;
            else if (lead === 0xed) max = 0x9f;
        } else if (lead >= 0xf0 && lead <= 0xf4) {
            remaining = 3;
            codePoint = lead & 0x07;
            if (lead === 0xf0) min = 0x90;
            else if (lead === 0xf4) max = 0x8f;
        } else {
            remaining = 0;
            codePoint = REPLACEMENT;
            valid = false;
        }

        while (remaining > 0) {
            const next = data[i];
            // Also false past the end. The byte is not skipped, since it may start the next character
            if (!(next >= min && next <= max)) {
                codePoint = REPLACEMENT;
                valid = false;
                break;
            }
            codePoint = (codePoint << 6) | (next & 0x3f);
            min = 0x80;
            max = 0xbf;
            i++;
            remaining--;
        }
        text += String.fromCodePoint(codePoint);
    }
    return { text, valid };
}

/**
 * Reads the text of an INFO chunk, up to its first zero byte.
 * @param data The data of the chunk.
 * @param allowLatin1 If text that is not valid UTF-8 is read as Latin-1, which old files use.
 */
export function readInfoText(data: Uint8Array, allowLatin1 = true) {
    const end = data.indexOf(0);
    const bytes = data.subarray(0, end === -1 ? undefined : end);
    const { text, valid } = decodeUTF8(bytes);
    return valid || !allowLatin1 ? text : readBinaryString(bytes);
}

/**
 * Encodes the text of an SF2 or DLS file. It becomes Latin-1 if it reads back the same that way, and UTF-8 otherwise.
 * Old files use Latin-1, and text in an unknown encoding was read as Latin-1, so this keeps its bytes.
 * @param text The text to encode.
 * @param limit The most bytes the text can have. Longer text is cut between characters.
 */
export function encodeLegacyText(text: string, limit = Infinity) {
    const cut = text.slice(0, limit);
    const latin1 = getStringBytes(cut);
    return readInfoText(latin1) === cut ? latin1 : encodeUTF8(text, limit);
}

/**
 * Encodes text as UTF-8. A lone surrogate becomes U+FFFD, the same way as in `TextEncoder`.
 * @param text The text to encode.
 * @param limit The most bytes the text can have. Longer text is cut between characters.
 */
export function encodeUTF8(text: string, limit = Infinity) {
    const bytes = new Array<number>();
    for (const character of text) {
        let c = character.codePointAt(0)!;
        if (c >= 0xd8_00 && c <= 0xdf_ff) c = REPLACEMENT;
        if (c < 0x80) {
            bytes.push(c);
        } else if (c < 0x8_00) {
            bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if (c < 0x1_00_00) {
            bytes.push(
                0xe0 | (c >> 12),
                0x80 | ((c >> 6) & 0x3f),
                0x80 | (c & 0x3f)
            );
        } else {
            bytes.push(
                0xf0 | (c >> 18),
                0x80 | ((c >> 12) & 0x3f),
                0x80 | ((c >> 6) & 0x3f),
                0x80 | (c & 0x3f)
            );
        }
    }
    let length = Math.min(bytes.length, limit);
    while ((bytes[length] & 0xc0) === 0x80) length--;
    return new Uint8Array(bytes.slice(0, length));
}
