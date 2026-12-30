interface OggPage {
    start: number;
    end: number;
    /**
     * The sample point where the audio of the page ends, 0 for the pages with the headers.
     */
    position: number;
}

const OGG_CRC_TABLE = new Uint32Array(256).map((_, i) => {
    let r = i << 24;
    for (let k = 0; k < 8; k++)
        r = r & 0x80_00_00_00 ? (r << 1) ^ 0x04_c1_1d_b7 : r << 1;
    return r >>> 0;
});

/**
 * Finds the pages of an Ogg stream.
 */
export function getOggPages(file: Uint8Array) {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const pages = new Array<OggPage>();
    let start = 0;
    while (start < file.length) {
        const segments = file[start + 26];
        let end = start + 27 + segments;
        for (let i = 0; i < segments; i++) end += file[start + 27 + i];
        pages.push({ start, end, position: view.getUint32(start + 6, true) });
        start = end;
    }
    return pages;
}

/**
 * Sets the position of a page in an Ogg stream and fixes its checksum. Decoders don't use pages with a wrong one.
 */
export function setOggPosition(
    file: Uint8Array,
    page: OggPage,
    position: number
) {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    view.setUint32(page.start + 6, position, true);
    view.setUint32(page.start + 10, 0, true);
    view.setUint32(page.start + 22, 0, true);
    let crc = 0;
    for (let i = page.start; i < page.end; i++)
        crc =
            ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ file[i]) & 0xff]) >>> 0;
    view.setUint32(page.start + 22, crc, true);
}
