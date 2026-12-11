// Register only the actual HTTP handler with workerd; auth.ts also exports
// constants/helpers for unit tests, which are not Worker entrypoints.
export { default } from "../worker/auth.js";
