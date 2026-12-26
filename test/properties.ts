// SPDX-License-Identifier: AGPL-3.0-only
export { default as fc } from "fast-check";
export const cases = (numRuns = 60) => ({
  seed: Number(process.env.FC_SEED ?? 0xec405),
  numRuns: Number(process.env.FC_RUNS ?? numRuns),
  ...(process.env.FC_PATH ? { path: process.env.FC_PATH } : {})
});
