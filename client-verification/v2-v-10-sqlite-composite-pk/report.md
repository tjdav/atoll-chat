# SQLite composite primary key migration (v2-v-10-sqlite-composite-pk)

**Status:** DEFERRED

**Question:** SQLite composite primary key migration

**Method / evidence:** Old migrations exist in `packages/app/src/db/migrations` but the app is being rebuilt; V2-10 owns all migrations 0001–0011.

**Answer:** No definitive answer yet.

**Recommendation:** Apply migrations 0001–0011 to a fresh OPFS database and assert idempotence and FK cascade.

**Implications:** If composite PK migration fails, adjust V2-10 before any store task.
