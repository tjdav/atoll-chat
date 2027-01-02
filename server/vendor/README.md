# Vendored build compatibility

- `rusqlite/` is a patched copy of rusqlite 0.32.1 exposed as 0.38.0 with the small
  0.33+ API additions Wire CoreCrypto 10.5.2's keystore uses (`query_one`,
  `QueryReturnedMoreThanOneRow`, and an empty `fallible_uint` feature). It keeps
  the server's existing `sqlx`/`libsqlite3-sys` 0.30 encryption graph (SQLCipher
  via `bundled-sqlcipher-vendored-openssl`) instead of introducing a second
  `sqlite3` links graph. Licensed MIT (see `rusqlite/LICENSE`).
- `core-crypto-LICENSE` contains the GNU GPL v3 license text for the Wire
  CoreCrypto Rust dependency (`https://github.com/wireapp/core-crypto`, tag
  `v10.5.2`, commit `648d1e566c9a0fb6de0ae9c35f94f239d2484012`).
