# Third-Party Notices

Atoll Chat is licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`); see [LICENSE](LICENSE). This file lists third-party components and assets distributed with Atoll Chat that require attribution or notice reproduction. The generated inventory of production npm dependencies is in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Solar Icons Set — 480 Design (CC BY 4.0)

- **Work:** Solar Icons Set
- **Creator:** 480 Design
- **Source:** <https://www.figma.com/community/file/1166831539721848736>
- **License:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)
- **Distribution package:** `@solar-icons/static` 2.3.2 (MIT, see below)
- **Modifications for Atoll Chat:** only the icon variants used by the app are bundled; fixed `width`/`height` attributes are stripped at render time and glyphs are sized and recolored with CSS.
- No endorsement by 480 Design is implied.

### @solar-icons/static — MIT License

The `@solar-icons/static` package (which packages the Solar Icons Set) is distributed under the MIT License:

```text
MIT License

Copyright (c) 2024 Hakim Saoudi

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

The Software may include icons that are licensed under the Creative Commons Attribution 4.0 International License (CC BY 4.0). Commercial use is allowed, but attribution is required for the use of these icons. See LICENSE-THIRD-PARTY for more details.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## GigaEdge Enhance Web SDK 1.0.0 — MIT License

- **Work:** GigaEdge Enhance Web SDK
- **Source:** <https://github.com/salute-developers/giga-edge-enhance>
- **Release:** `v1.0.0` (`gigaedge-enhance-web-sdk-v1.0.0.zip`; release zip SHA-256 `400986ee0681f2bcf794f05cdda8af463a8224e8fc445b7cd8bf6c18f11c9e45`, tarball SHA-256 `2dd58c2926c994c4d80f65f842f90b10fdd73af7913cb5ca3f7227887f88eca0`)
- **License:** [MIT License](https://github.com/salute-developers/giga-edge-enhance/blob/master/LICENSE)
- **Distribution for Atoll Chat:** staged by `packages/app/scripts/sync-gigaedge-assets.mjs` into `packages/app/public/vendor/gigaedge/v1.0.0/` with only the `quality48` and `fast8` models. The staged SDK includes the upstream `LICENSE`, README, and `dist/third-party-notices/` texts for its bundled components (including RNNoise, SpeexDSP, ONNX Runtime, Eigen, Emscripten, protobuf, spdlog, soxr, yaml-cpp, and others).

```text
MIT License

Copyright (c) 2026 Giga

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## GigaEdge Enhance Android SDK 1.0.0 — MIT License

- **Work:** GigaEdge Enhance Android SDK (SDK and quality48 model AARs)
- **Source:** <https://github.com/salute-developers/giga-edge-enhance>
- **Release:** `v1.0.0` (`gigaedge-enhance-android-v1.0.0.zip`, SHA-256 `4a47d62193731b300549772b701145abe1978cc73a5d0ae6a3138b73fe7ecf35`; SDK AAR SHA-256 `4a16b94e361a90d095476208afd026791aec747bfcc9324461d98168160e8a72`; quality48 model AAR SHA-256 `338198190c7c3c7ae92557b3f78e2e7099063d16a83b22cb1c8fa2b83dd9231c`)
- **License:** [MIT License](https://github.com/salute-developers/giga-edge-enhance/blob/master/LICENSE)
- **Distribution for Atoll Chat:** staged by `packages/app/scripts/sync-gigaedge-native.mjs` into a local Maven repository under `packages/capacitor-call-audio/android/libs/m2/` during `cap sync`. The AARs bundle TensorFlow Lite, RNNoise/SpeexDSP and other native components; their upstream notices ship in the release archive.

```text
MIT License

Copyright (c) 2026 Giga

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Emoji data — emoji-picker-element-data and emojibase-data

`packages/app/public/assets/emoji-data.json` is a copy of emoji data from **emoji-picker-element-data** 1.9.0 by Nolan Lawson, licensed under the Apache License 2.0 (<https://github.com/nolanlawson/emoji-picker-element-data>), which is built from **emojibase-data** 18.0.0 by Miles Johnson, licensed under the MIT License (<https://github.com/milesj/emojibase>).

### emojibase-data — MIT License

```text
MIT License

Copyright (c) 2017-2019 Miles Johnson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### emoji-picker-element-data — Apache License 2.0

```text
Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright 2020 Nolan Lawson

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

## TinyASR — Apache License 2.0

The speech-to-text engine on Android, iOS and web/desktop builds [TinyASR](https://github.com/dkaraush/tinyasr) (Apache License 2.0, Copyright Telegram / tinyasr contributors) from the vendored Rust source in `packages/capacitor-whisper/third_party/tinyasr`; the license text is reproduced there in `LICENSE`.

TinyASR language packs (`.tzf`), `tinylid.bin` and `tinypar.tpar` are downloaded on demand and are also licensed under the Apache License 2.0 (<https://huggingface.co/TelegramMessenger/TinyASR>). TinyASR models were trained primarily on YODAS v3 (ESPnet, CC BY 3.0, <https://huggingface.co/datasets/espnet/yodas3>); see the dataset card for per-source attribution. Voice activity detection uses Silero VAD (MIT, <https://github.com/snakers4/silero-vad>).

## Wire CoreCrypto 10.5.2 (Rust crate) — GPL-3.0-only

- **Work:** Wire CoreCrypto (`core-crypto` and `core-crypto-keystore` Rust crates)
- **Source:** <https://github.com/wireapp/core-crypto> (tag `v10.5.2`, commit `648d1e566c9a0fb6de0ae9c35f94f239d2484012`)
- **License:** GNU General Public License v3.0 only (`GPL-3.0-only`); license text in [`server/vendor/core-crypto-LICENSE`](server/vendor/core-crypto-LICENSE)
- **Use in Atoll Chat:** Linked by the hosted bot runtime (`server/crates/bot-runtime`) for CoreCrypto MLS state and message decryption. Atoll Chat is licensed under AGPL-3.0-only; distribution of the combined work is compatible under GPLv3/AGPLv3 section 13.

## rusqlite (vendored compatibility patch) — MIT License

- **Work:** rusqlite 0.32.1 compatibility copy exposed as 0.38.0 for Wire CoreCrypto's keystore
- **Source:** <https://github.com/rusqlite/rusqlite>
- **Location:** [`server/vendor/rusqlite`](server/vendor/rusqlite) (MIT license text in [`server/vendor/rusqlite/LICENSE`](server/vendor/rusqlite/LICENSE))
- **Modifications:** version/feature compatibility and `Statement::query_one` / `Error::QueryReturnedMoreThanOneRow` additions documented in `server/vendor/README.md`.

## Runtime-downloaded speech models

Speech-to-text (TinyASR) and text-to-speech (Kokoro) models, including Kokoro voice files, are **not bundled** with this repository or app. They are downloaded on demand from the model manifest served by the server operator (`STT_MODELS_PATH`, `TTS_MODELS_PATH`). Upstream projects and their licenses include:

- **TinyASR** — Apache License 2.0 (<https://github.com/dkaraush/tinyasr>)
- **Silero VAD** — MIT (<https://github.com/snakers4/silero-vad>)
- **Kokoro** — Apache License 2.0 (<https://github.com/hexgrad/kokoro>)
- **eSpeak NG** phonemizer data — GPL-3.0-or-later (<https://github.com/espeak-ng/espeak-ng>), used through the `espeak-phonemizer` npm package listed in the dependency inventory

Operators redistributing model files are responsible for complying with the upstream model licenses.

## Other bundled assets

App logos, stickers and default wallpapers under `packages/app/public/` are original Atoll Chat assets, except where noted above. Fonts are rendered with the operating system's local fonts; no web fonts are bundled.

## Production npm dependencies

[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) is generated from `pnpm licenses list --prod --json` by `pnpm run licenses:report` and contains package metadata plus the license texts shipped with each package. Packages that did not ship a license file are listed there with their SPDX identifier, homepage and a link to the canonical SPDX license text.

## Updating this file

Re-run `pnpm run licenses:report` when production dependencies change. Keep the Solar Icons Set attribution, the `@solar-icons/static` MIT notice and the emoji data notices in sync across `THIRD_PARTY_NOTICES.md`, `packages/app/public/licenses.html`, the in-app About section (`packages/app/src/extensions/settings/components/settings-section-about.html` and its locale strings) and `README.md`; `packages/app/tests/third-party-notices.test.js` checks the required markers.
