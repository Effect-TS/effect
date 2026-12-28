// A module two fixture files import: how many times a worker evaluated it
const global = globalThis as { viteSharedEvaluations?: number }
global.viteSharedEvaluations = (global.viteSharedEvaluations ?? 0) + 1
export const evaluations = global.viteSharedEvaluations
