/**
 * Indexed_array.ts
 * purpose: extends Uint8Array with a currentIndex property.
 */

/**
 * This class extends a generic `Uint8Array` with a current index for sequential reading.
 *
 * @group Utilities
 */
export class IndexedByteArray extends Uint8Array {
    /**
     * The current index of the array.
     */
    public currentIndex = 0;

    /**
     * Returns a section of an array.
     * @param start The beginning of the specified portion of the array.
     * @param end The end of the specified portion of the array. This is exclusive of the element at the index 'end'.
     */
    public slice(start?: number, end?: number): IndexedByteArray {
        const a = super.slice(start, end) as IndexedByteArray;
        a.currentIndex = 0;
        return a;
    }

    /**
     * Gets a new IndexedByteArray view of the ArrayBuffer store for this array, referencing the elements
     * at begin, inclusive, up to end, exclusive.
     * @param begin The index of the beginning of the array.
     * @param end The index of the end of the array.
     * @privateRemarks
     * JSDoc copied from es5 type declarations
     */
    public subarray(begin?: number, end?: number) {
        return super.subarray(begin, end) as IndexedByteArray;
    }
}
