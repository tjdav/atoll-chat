# Server coordination — client position

Consolidated record of server-facing decisions. Supersedes all earlier proposal rounds.

## Closed — attachment sizing (v3.0.6)

| Item | Decision |
|---|---|
| Buckets | `[65536, 524288, 4194304, 16777216, 33554432, 67108864, 134217728]` |
| Effective file-size limit | `157286400` (150 MiB) |
| Tolerance | 256 bytes, configurable |
| Startup invariant | `limit >= top_bucket + c2sp_overhead(top_bucket)` |
| Validation rule 1 | `plaintext_size` is in `attachment_bucket_sizes` |
| Rule 2 | `encrypted_size == data.len()` |
| Rule 3 | `plaintext_size <= encrypted_size` |
| Rule 4 | `encrypted_size <= plaintext_size + 56 + 16·ceil(plaintext_size/16384) + tolerance` |
| Rule 5 | `data.len() <= effective_file_size_limit` |
| Rule 6 | `SHA-256(data) == claimed_id` |
| Rule 7 | `chunk_size == 16384`, `chunk_count > 0`, 7-byte `nonce_prefix`, bounded `base_counter`/`content_type` |
| `next_bucket_above` | Not introduced |
| `original_size` manifest field | Not introduced |
| Intermediate buckets | Adopted at the top end; ladder ratios are ×8, ×8, ×4, ×2, ×2, ×2 |
| Capabilities | `attachment_bucket_sizes` already required in deployed `CapabilitiesResponse`; only the default value changes |
| Spec | v3.0.6 §8.1 and §5.13 to publish bucket semantics |
| Client padding | Unchanged: pad plaintext to smallest bucket ≥ file size, encrypt with C2SP |
| v3.0.5 fallback | Ciphertext-side padding still valid and passes rule 4; remove from code when v3.0.6 ships |

Arithmetic: at the 128 MiB top bucket, `P = 134217728`, chunks `8192`, overhead `56 + 16·8192 = 131128`, `max_encrypted_size = 134349112`, limit `157286400`, margin `22937288` bytes.

## Client-side decision not requiring server change

The startup invariant validates global defaults only, but `RoomWithRole.effective_max_file_size_bytes` is per-room. The client therefore derives usable buckets per room:

```
usableBuckets = capabilities.attachment_bucket_sizes.filter(
  (B) => B + 56 + 16 * Math.ceil(B / 16384) <= room.effective_max_file_size_bytes
)
```

A file above the largest usable bucket routes to P2P (V2-87). With defaults the ceiling is 128 MiB, not 150 MiB.

## Corrections already sent

- The Q2 rationale ("unbounded permits a 1-byte file padded to 256 MiB") is incomplete: rule 4 bounds overhead, not bucket choice. Conclusion (finite ceiling) still accepted.
- Ladder ratio documentation corrected to ×8 below 4 MiB, ×4 for 4→16 MiB, ×2 above 16 MiB.
- The invariant arithmetic distinguishes `134349112` (with tolerance) from `134348856` (without).

## Still open on the server

- Publish v3.0.5 spec changes and v3.0.6 contract.
- Publish 42 annotated paths for internal-domain endpoints.
- Contract tests for the attachment validation rules.
- `Transfer ownership` is single-step `POST /api/v1/rooms/{id}/transfer` in code, diverging from the spec's three-step flow.
- Session signal: server does not verify the Ed25519 envelope signature; clients verify against KT-verified `identity_pubkey`.

## Client tasks gated on server

- V2-80 / V2-81 / V2-82: authored against v3.0.6; integration testing marked `blocked-on-server-v3.0.6`.
- Phase J integration testing blocked until v3.0.6 deploys.
- V2-36 / V2-36b: re-verify nested `websocket` capabilities shape against deployed OpenAPI before execution.
