// Sets explicit AUTH_MODE=DISABLED for legacy unit tests that do not test auth enforcement.
// auth.test.mjs explicitly overrides/deletes AUTH_MODE to verify fail-closed behavior.
process.env.AUTH_MODE = "DISABLED";
