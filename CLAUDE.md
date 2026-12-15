# Rules for this repository

## Tests: "fails until fixed" (mandatory)

Every test written here, by a person or an AI assistant, must assert the
**intended** behavior, never the current one.

- Write the expected value from the requirement, the platform's API docs or
  the design, not by running the code and copying what it returns.
- If the code is wrong, the new test must fail. A failing test that names a
  real bug is a correct result. Leave it failing and merge it anyway, even
  when the task it came from is finished. Do not change the test to match
  the bug.
- Do not skip, disable, `t.Skip`/`test.skip`, xfail or comment out a test
  to get a green run. The only allowed skip is "test database not
  configured" (`TAUCHO_TEST_DATABASE_URL`).
- A test must call the real code and assert something. No tests that only
  log, only test the standard library, or pass when the network or a
  dependency fails.
- No real network calls. Fake the platform's reply.
- When a test fails, report whether it is a real bug or a wrong test, with
  the reason. Fix a test only when the test itself is wrong.
