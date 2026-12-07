# Contributing to bright-byte

Thank you for helping. Bug reports, ideas, drawings, translations, fonts and code are all welcome.

## About the project

bright-byte was initiated and conceived by Jonas Bohatsch and is developed at the Coding Lab of the
Universität für angewandte Kunst Wien.

## Licenses of contributions

bright-byte is free and open source software under the AGPL-3.0-or-later (`LICENSE`).

By opening a pull request or sending a contribution in another way, you agree that:

1. the contribution is your own work, or you have the right to submit it, and you name in the pull request any part
   that comes from someone else, together with its license;
2. it is licensed under the AGPL-3.0-or-later, like the rest of bright-byte;
3. you keep the copyright in your contribution.

There is no separate contributor agreement to sign. If your employer or school holds the rights in your work, check
with them first.

Optional: sign your commits off (`git commit -s`) as a short way of saying you agree to the above
([Developer Certificate of Origin](https://developercertificate.org)).

## Third-party material

Code, fonts or images by others only go in under a license that can be combined with the AGPL-3.0: for example MIT,
BSD, Apache 2.0, LGPL, GPL-3.0, AGPL-3.0, CC0 or public domain. Fonts may also be under the SIL Open Font License; they
stay separate data with their own license note. Add the license text and an entry in
THIRD_PARTY_LICENSES.

Not allowed: GPL-2.0-only code, CC BY-SA or CC NC material for code, and anything without a clear license.

## AI-generated code

Welcome, but say in the pull request when larger parts were generated, and check them as carefully as your own code.

## How to send something

1. Open an issue first for larger changes, so we can talk about the idea.
2. Fork, make a branch, keep the change focused.
3. If you changed anything in `web/`, run `python3 tools/build_web_page.py` and commit `web_page.h` too.
4. Translations: `web/lang/<lang>.js`.
5. Open a pull request and describe what it does and how you tested it (board, panels).
