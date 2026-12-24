/**
 * Finds a chunk in a sound bank file by its name.
 * @returns where the name starts, or -1. A list is found by its type, which is 8 bytes behind its start.
 */
export const findChunk = (file: Uint8Array, id: string, from = 0) =>
    Buffer.from(file.buffer, file.byteOffset, file.length).indexOf(id, from);

/**
 * The data of the first chunk with the name.
 */
export function chunkData(file: Uint8Array, id: string, from = 0) {
    const start = findChunk(file, id, from) + 8;
    const view = new DataView(file.buffer, file.byteOffset);
    return file.subarray(start, start + view.getUint32(start - 4, true));
}

/**
 * The modulators in a chunk without the terminal record.
 * Each one is the source, the destination, the amount, the amount source and the transform.
 */
export function modulatorRecords(
    file: Uint8Array,
    id: "DMOD" | "pmod" | "imod"
) {
    // The xdta list has chunks with the same names in front of pdta
    const from = id === "DMOD" ? 0 : findChunk(file, "pdta");
    const data = chunkData(file, id, from);
    const view = new DataView(data.buffer, data.byteOffset);
    return Array.from({ length: data.length / 10 - 1 }, (_, i) => [
        view.getUint16(i * 10, true),
        view.getUint16(i * 10 + 2, true),
        view.getInt16(i * 10 + 4, true),
        view.getUint16(i * 10 + 6, true),
        view.getUint16(i * 10 + 8, true)
    ]);
}

/**
 * The generators in a chunk without the terminal record, each one is the type and the value.
 */
export function generatorRecords(file: Uint8Array, id: "pgen" | "igen") {
    const data = chunkData(file, id, findChunk(file, "pdta"));
    const view = new DataView(data.buffer, data.byteOffset);
    return Array.from({ length: data.length / 4 - 1 }, (_, i) => [
        view.getUint16(i * 4, true),
        view.getInt16(i * 4 + 2, true)
    ]);
}

/**
 * Replaces bytes in the INFO list and corrects the sizes of the list and of the file, not those of the chunks in it.
 * @returns the changed copy.
 */
export function replaceInInfo(
    file: Uint8Array,
    start: number,
    end: number,
    bytes = new Uint8Array()
) {
    const changed = new Uint8Array(file.length - (end - start) + bytes.length);
    changed.set(file.subarray(0, start));
    changed.set(bytes, start);
    changed.set(file.subarray(end), start + bytes.length);
    const view = new DataView(changed.buffer);
    for (const offset of [4, findChunk(changed, "INFO") - 4])
        view.setUint32(
            offset,
            view.getUint32(offset, true) + changed.length - file.length,
            true
        );
    return changed;
}
