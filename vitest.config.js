import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["tests/{midi,soundbank,synth,utils,sound}/**/*_test.ts"],
        // Rendering is heavy, this keeps a laptop usable
        maxWorkers: process.env.CI ? undefined : 3,
        silent: "passed-only",
        testTimeout: 60_000
    }
});
