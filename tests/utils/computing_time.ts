/**
 * Measures how long a function computes. Unlike the time on the clock,
 * it doesn't grow when other programs keep the computer busy.
 * @param run The function to measure.
 * @returns The time in milliseconds.
 */
export function computingTime(run: () => void) {
    const start = process.threadCpuUsage();
    run();
    const { user, system } = process.threadCpuUsage(start);
    return (user + system) / 1000;
}
