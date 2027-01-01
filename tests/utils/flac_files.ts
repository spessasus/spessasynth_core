/**
 * Small FLAC streams with the points 0, 0.5, -1 and 0.25, made with flac 1.5.0.
 */
const fromBase64 = (text: string) =>
    new Uint8Array(Buffer.from(text, "base64"));

export const flac16 = fromBase64(
    "ZkxhQwAAACIQABAAAAAOAAAOBWIg8AAAAATcOG31tzLPrnGeDYLxM6TXhAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GYIAAPGAwAIUIBI0Q=="
);
export const flac24 = fromBase64(
    "ZkxhQwAAACIQABAAAAAPAAAPBWIhcAAAAAQx34xLxP/P2bbGm8af4YzBhAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GYMAANtAwAACFCAtro="
);

/**
 * The same points in both channels, with 16 bits.
 */
export const stereoFLAC = fromBase64(
    "ZkxhQwAAACIQABAAAAASAAASBWIi8AAAAASjLN+4m/hySjuCd265/qw9hAAAKCAAAAByZWZlcmVuY2UgbGliRkxBQyAxLjUuMCAyMDI1MDIxMQAAAAD/+GYYAANkAwAIUIGABChA7+8="
);
