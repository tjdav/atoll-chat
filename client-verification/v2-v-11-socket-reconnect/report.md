# Socket reconnect listener semantics (v2-v-11-socket-reconnect)

**Status:** DEFERRED

**Question:** Socket reconnect listener semantics

**Method / evidence:** No socket plugin or live server in this environment.

**Answer:** No definitive answer yet.

**Recommendation:** Verify `onReconnect` fires once per reconnect and honours `signal`.

**Implications:** If listeners leak, use `signal` in every socket consumer.
