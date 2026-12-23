/**
 * Builds an Impulse Tracker module in sample mode. It has one looped square wave at volume 40 of 64,
 * and a pattern of 64 rows that plays it once.
 */
export function buildITFile() {
    const packedPattern = [
        // First channel: the note C-5 with sample 1
        0x81,
        3,
        60,
        1,
        // The end of each row
        ...new Array<number>(64).fill(0)
    ];
    const wave = Array.from({ length: 64 }, (_, i) => (i < 32 ? 0x40 : 0xc0));

    // The parts follow each other
    const orders = 0xc0;
    const sample = orders + 10;
    const pattern = sample + 0x50;
    const sampleData = pattern + 8 + packedPattern.length;
    const file = new Uint8Array(sampleData + wave.length);
    const view = new DataView(file.buffer);
    const setText = (offset: number, text: string) => {
        file.set(new TextEncoder().encode(text), offset);
    };

    setText(0, "IMPM");
    setText(0x04, "Test module");
    // The number of orders, samples and patterns
    view.setUint16(0x20, 2, true);
    view.setUint16(0x24, 1, true);
    view.setUint16(0x26, 1, true);
    // Made with Impulse Tracker 2.14 and compatible with 2.00
    view.setUint16(0x28, 0x2_14, true);
    view.setUint16(0x2a, 0x2_00, true);
    // Stereo with linear slides
    view.setUint16(0x2c, 9, true);
    // Global volume, mix volume, speed, tempo and pan separation
    file.set([128, 48, 6, 125, 128], 0x30);
    // All channels in the middle at full volume
    file.fill(32, 0x40, 0x80);
    file.fill(64, 0x80, 0xc0);
    // The first pattern, then the end
    file.set([0, 255], orders);
    view.setUint32(orders + 2, sample, true);
    view.setUint32(orders + 6, pattern, true);

    setText(sample, "IMPS");
    setText(sample + 0x14, "Square");
    // Global volume, the flags for data and a loop, and the volume
    file.set([64, 0x11, 40], sample + 0x11);
    // Signed points
    file[sample + 0x2e] = 1;
    view.setUint32(sample + 0x30, wave.length, true);
    view.setUint32(sample + 0x38, wave.length, true);
    // The sample rate at C-5
    view.setUint32(sample + 0x3c, 16_744, true);
    view.setUint32(sample + 0x48, sampleData, true);

    view.setUint16(pattern, packedPattern.length, true);
    view.setUint16(pattern + 2, 64, true);
    file.set(packedPattern, pattern + 8);
    file.set(wave, sampleData);
    return file;
}
