/**
 * Tests the FLAC decoder. The streams were made from the points below with flac 1.5.0, in frames of 128 points:
 * `flac -8 -b 128 --no-padding`, with `--disable-fixed-subframes` too for the 16-bit one.
 */
import { describe, expect, test } from "vitest";
import {
    decodeFLAC,
    getFLACLength,
    readFLACHeader
} from "../../src/utils/audio_files/flac";

const LENGTH = 562;
const FRAME = 128;

// Each frame is stored in another way: every point, one value, a prediction, a prediction without the lowest 3 bits,
// And the shorter last one has a single loud point, which needs a very long code
const getPoints = (bits: number) => {
    const level = 2 ** (bits - 1);
    let noise = 1;
    return Float32Array.from({ length: LENGTH }, (_, i) => {
        noise = (noise * 75) % 65_537;
        const random = Math.floor((noise / 65_536) * 2 * level) - level;
        const wave = Math.round(
            level * 0.7 * Math.sin(i / 5) * Math.cos(i / 37)
        );
        const spike = i === 530 ? level / 2 : i % 2;
        const frames = [random, 0, wave, Math.round(wave / 8) * 8, spike];
        // Integers have no -0, and adding 0 turns it into 0
        return frames[Math.floor(i / FRAME)] / level + 0;
    });
};

const fromBase64 = (text: string) =>
    new Uint8Array(Buffer.from(text, "base64"));

const streams = {
    8: fromBase64(
        "ZkxhQwAAACIAgACAAAALAACKBWIgcAAAAjJK1IMwXeJaY8e5p3l76N7VhAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GYCAH8yAoCV70rEsLOkMZMqcBgORAMceC6GSabZqz93El7Bk0auEOsbMX4o1sY2A+Eh3eTpZhDd/TWQPL8VXq5BK69gLpdacnmNa2F8Vjbdz7vsKnxbq0s+TiSZ6Cj0nT5om6KplG0uptAukYxD4OZxI33BoOELQToPrHtRAr6/9kVXfaKc06P/+GYCAX8nAAA+/v/4ZgICfxgWOkBDCAiHOHKdMZEvjiMXLLy9NTWmXKWLGLWTTI009dyWolksCbI2qR0LMnChEIBsov/4ZgIDfw0VOtABPp36afKWX3/nPKd7d/mclMuld0uU5lJeRN6Icv/4ZgIEMYsQBKaaaaaaaaYAAAAAmmmgGZmZmZmZkFR9"
    ),
    16: fromBase64(
        "ZkxhQwAAACIAgACAAAAMAAEKBWIg8AAAAjIvw62yJkC6MtHRGq4bURWvhAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GYIAH+1AoBLlfnv7UpPxOqwerOwpIExwZNXKnhw9xgXDpFEUgPNHOl4Fi4qhhtJ6Ka92VSrgj8Kd7cSVV69wR6Tt0aYrk4QzevlG/gxe37WKGjWR8a0NqgDA+G7Ia3dgORl6XpmoBCd3dX9TDUgkCs8lb9wFb5ef670QW8rTa9dYDIuZZdkWkZyQ3lbjWBrHWE7fAhWDzYn3TjPTbt47BcqnnwZWwqrrkvuPn9O/iQumUropyjP9HSd2j7WaHubxaKvqTuUPW3aLpmmoNDVLlCRPYzaQ9vg8OY0cR8jz312wUigBeFuCx5Bojo+D/SsUnv6UfUCir5Ivwb2sEVuVwF9DaKFnO3aOP/4ZggBf6AAAAAYG//4ZggCf59GOf1ABEMyQ4FhnLRj0CwbQpjmeymn17igRDAfhMFARjwXCEtbqVnuorra1r639yy7WpQWHBqcGRK6VrPNnfzOexNFMRxBLb2k19CwWnZz4JwujCLgsCIcCe6pKt/V+RJYnOfYgxBnCYZDsX7qar6ZRFGQdwiBMCKPYyiWaiMtpHdVrlJcxzTOE1y9J1zrnrt4zOQysbzufQAP3f/4ZggDf4pHOZzOLou1msM5aMegTOQyr9JKT0kpXdSyiuIYpGRK/eW8st631HOEGBwoMBAwKHEO6WliQ0NQ2dNnXy6KsaaaIFhA8MCR44YYY1O6rJU2XETpc2273dLKLPFnjzxZ5xD2rw6j1lVFnIAMf//4ZggEMQxAAABnhAagFACAUAIBQAgFACAUAIBQAgFACAUAIBAAAAAEAIAwAgFACAUAAMzMzMzMzIAVDg=="
    ),
    24: fromBase64(
        "ZkxhQwAAACIAgACAAAANAAELBWIhcAAAAjIvFIMaUPlukN6UvSg3zpmohAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GYMAH8eAwGAS5X57+1KT8TqsHqzsKSBMcGTVyp4cPcYFw6RRFIDzRzpeBYuKoYbSeimvdlUq4I/Cne3ElVevcEek7dGmK5OEM3r5Rv4MXt+1iho1kfGtDaoAwPhuyGt3YDkZel6ZqAQnd3V/Uw1IJArPJW/cBW+Xn+u9EFvK02vXWAyLmWXZFpGckN5W41gax1hO3wIVg82J904z027eOwXKp58GVsKq65L7j5/Tv4kLplK6Kcoz/R0ndo+1mh7m8Wir6k7lD1t2i6ZpqDQ1S5QkT2M2kPb4PDmNHEfI899dsFIoAXhbgseQaI6Pg/0rFJ7+lH1Aoq+SL8G9rBFblcBfQ2ihZztEXv/+GYMAX8LAAAAAOsD//hmDAJ/NEo5/LxAA+9DMgdDgVRBDXA8EOPEmbr0KEq02c87nAUnwoQmgih5TUViouTLvru/6KM6ZKbKU6EPcc31bg3SLLneEcFKFmlzlnlNEau1Y2mpJvCveUtVx2g3A3HW4WU1ZUOdl01j5h74ymDODsT+BDIgE740sq5+LGUcKz8fTDYpc/IGkZyNpAl0dilM3lddYpYg9wpozA6A+U/c9g48xQoV4rCEXKV69QLUxYDaFa7aFYZU/RH4Ta2KtFspd0ReT6VgVgUsSc+5tq4khpR3V2qAdoP/+GYMA38hRzmcQc4pVouAtZq5iTp9cU0B5qBlUrD2quFcy3tn6600+rj8yzNl38KkaM8YiQlgmQkR+zil3I+3CnJLyP81atTe2RWTOTCSG+9vq50Z8DUcPXN0iQlrM0cY6R0zimfLiTl8GpV9EksPtVVtX/JOUEoJLSGuuzKvoT08PT4nEppXLJesJkMtpthxut9kITBQFgW5dF2WRSEW62KmVDz6SsW/JXzUnnENELP2cEuL6rzz5PjlKI6s//hmDAQxpxBGUAACAAFAAAgABQAAIAAUAACAAFAAAgABQAAIAAUAACAAFAAAgABQAAIAAQAAAABAAAgABQAAIAAUAACAAFAAAAZmZmZmZmRi0Q=="
    )
};
const flac16 = streams[16];
const points16 = getPoints(16);

const stereo = fromBase64(
    "ZkxhQwAAACIAgACAAAAhAAAhBWIi8AAAABBuh9kBypOaqszmnLiwXzdhhAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GaIAA/pGDn9QARDMkOBAUkfMmnHFFevK1aAAAAAbxM="
);

// Where the frames of the 16-bit stream start, and its end
const FRAME_STARTS = [86, 352, 364, 526, 640, 700];

/**
 * The points of the first frames of the 16-bit stream.
 */
const firstFrames = (count: number) =>
    count === 0 ? undefined : [points16.subarray(0, count * FRAME)];

/**
 * Changes the 36 bits of the header that have the length. The highest 4 are 0 in all streams here.
 */
const withLength = (length: number) => {
    const file = flac16.slice();
    const view = new DataView(file.buffer);
    view.setUint8(21, view.getUint8(21) | Math.floor(length / 2 ** 32));
    view.setUint32(22, length % 2 ** 32);
    return file;
};

describe("a whole stream", () => {
    for (const bits of [8, 16, 24] as const)
        test(`${bits} bits`, () => {
            const file = streams[bits];
            expect(readFLACHeader(file)).toEqual({
                channels: 1,
                sampleRate: 22_050,
                bits,
                length: LENGTH
            });
            expect(getFLACLength(file)).toBe(LENGTH);
            expect(decodeFLAC(file)).toEqual([getPoints(bits)]);
        });

    test("more than one channel is read from the header but not decoded", () => {
        expect(readFLACHeader(stereo)).toMatchObject({
            channels: 2,
            length: 16
        });
        expect(decodeFLAC(stereo)).toBeUndefined();
    });
});

describe("the length in the header", () => {
    test("0 means not known, so the points are counted", () => {
        const file = withLength(0);
        expect(readFLACHeader(file)?.length).toBe(0);
        expect(getFLACLength(file)).toBe(LENGTH);
        expect(decodeFLAC(file)).toEqual([points16]);
    });

    test("a length that is far too large isn't trusted, so the points are counted", () => {
        const file = withLength(2 ** 36 - 1);
        expect(getFLACLength(file)).toBe(LENGTH);
        expect(decodeFLAC(file)).toEqual([points16]);
    });
});

describe("damaged data", () => {
    test("the audio ends before a damaged frame", () => {
        for (let bit = FRAME_STARTS[0] * 8; bit < flac16.length * 8; bit++) {
            const file = flac16.slice();
            file[bit >> 3] ^= 0x80 >> (bit & 7);
            const whole = FRAME_STARTS.filter((s) => s * 8 <= bit).length - 1;
            expect(decodeFLAC(file)).toEqual(firstFrames(whole));
        }
        // The decoder checks the two factors of the checksum on their own. This change is a multiple of the larger one
        const file = flac16.slice();
        file[FRAME_STARTS[1] + 8] ^= 0x80;
        file[FRAME_STARTS[1] + 9] ^= 0x03;
        expect(decodeFLAC(file)).toEqual(firstFrames(1));
    });

    test("a damaged frame can't go on forever", () => {
        // The third frame says that its points have 127 low bits, which doesn't exist
        const rice = flac16.slice();
        rice.fill(0xff, 384, 388);
        expect(decodeFLAC(rice)).toEqual(firstFrames(2));
        // The second one drops more bits than a point has, so reading its points would go back to an earlier frame
        const wasted = flac16.slice();
        wasted.set([3, 0, 0, 0, 0], 359);
        expect(decodeFLAC(wasted)).toEqual(firstFrames(1));
    });

    test("a stream that is cut anywhere keeps its whole frames", () => {
        for (let size = 0; size < flac16.length; size++) {
            const whole = FRAME_STARTS.filter((s) => s <= size).length - 1;
            expect(decodeFLAC(flac16.subarray(0, size))).toEqual(
                firstFrames(Math.max(whole, 0))
            );
        }
    });

    test("data that isn't a FLAC stream", () => {
        const ogg = flac16.slice();
        ogg.set([0x4f, 0x67, 0x67, 0x53]);
        // The first block has to be streaminfo, this one is padding
        const noStreaminfo = flac16.slice();
        noStreaminfo[4] = 1;
        for (const file of [
            new Uint8Array(0),
            flac16.subarray(0, 4),
            flac16.subarray(0, 41),
            ogg,
            noStreaminfo
        ]) {
            expect(readFLACHeader(file)).toBeUndefined();
            expect(getFLACLength(file)).toBe(0);
            expect(decodeFLAC(file)).toBeUndefined();
        }
    });
});
