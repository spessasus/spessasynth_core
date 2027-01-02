import { IndexedByteArray } from "../indexed_array";

/**
 * Reads bytes as an ASCII string. This version works with any numeric array.
 * @param dataArray the array to read from.
 * @param bytes the amount of bytes to read.
 * @param offset the offset in the array to start reading from.
 * @returns the string.
 */
export function readBinaryString(
    dataArray: ArrayLike<number>,
    bytes = dataArray.length,
    offset = 0
) {
    let string = "";
    for (let i = 0; i < bytes; i++) {
        const byte = dataArray[offset + i];
        if (byte === 0) {
            return string;
        }

        // Note: do not replace with fromCodePoint
        // Corrupted files that are readable right now will break!
        // Testcase: 01 - House.rmi
        string += String.fromCharCode(byte);
    }
    return string;
}

/**
 * Reads bytes as an ASCII string from an IndexedByteArray.
 * @param dataArray the IndexedByteArray to read from.
 * @param bytes the amount of bytes to read.
 * @returns the string.
 */
export function readBinaryStringIndexed(
    dataArray: IndexedByteArray,
    bytes: number
) {
    const startIndex = dataArray.currentIndex;
    dataArray.currentIndex += bytes;
    return readBinaryString(dataArray, bytes, startIndex);
}

/**
 * Gets ASCII bytes from string.
 * @param string the string.
 * @param zeroTerminate adds a zero terminator at the end.
 * @returns the binary data.
 */
export function getStringBytes(
    string: string,
    zeroTerminate = false
): IndexedByteArray {
    let len = string.length;
    if (zeroTerminate) {
        len++;
    }
    const arr = new IndexedByteArray(len);
    writeBinaryStringIndexed(arr, string);
    return arr;
}

/**
 * Writes ASCII bytes into a specified array.
 * @param string the string.
 * @param outArray the target array
 * @param padLength pad with zeros if the string is shorter
 * @returns modified _in-place_
 */
export function writeBinaryStringIndexed(
    outArray: IndexedByteArray,
    string: string,
    padLength = 0
): IndexedByteArray {
    if (padLength > 0 && string.length > padLength) {
        string = string.slice(0, padLength);
    }
    for (let i = 0; i < string.length; i++) {
        // One byte for each character. One above U+00FF becomes "?", since its low byte could be 0 and end the text
        const code = string.charCodeAt(i);
        outArray[outArray.currentIndex++] = code > 0xff ? 0x3f : code;
    }

    // Pad with zeros if needed
    if (padLength > string.length) {
        for (let i = 0; i < padLength - string.length; i++) {
            outArray[outArray.currentIndex++] = 0;
        }
    }
    return outArray;
}
