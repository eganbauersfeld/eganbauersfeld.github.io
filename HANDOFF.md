# Handoff: resume + Claude projects page

Context for picking this work up in a local Claude Code session. Branch: `claude/cool-babbage-5igc7k` (pushed, not merged to the default branch, so none of it is live yet).

## Done on this branch

| Commit | What |
| --- | --- |
| `ded4df9` | One-page resume rebuilt from an editable HTML source; added CU Engineering Leadership Program research entry with the CIEE Cape Town panel |
| `5b71d8b` | Claude projects page redesigned (featured Tiny-Me card, equal-height app grid, platform tags, jump links, "More details" toggles) |
| `32cbd83` | New Tiny-Me screenshot: Melee knight with a sword, no gun, no HUD |

Also done outside the repo: the newer master resume doc's CIEE entry now reads "CIEE 79th Annual Study Abroad Conference", Panel Speaker, with a bullet naming the session "High-Impact Experiential Learning for the Future of Work".

## Still open

1. **Find the PNG resume.** Egan made a one-page resume as a PNG in the same claude.ai chat that built the master resume (around Wed Dec 2 / Fri Dec 4, 2026). It is a file in that chat, not in the Docs, Drive, Gmail or Canva (all searched). Download it from that chat and put it in `resume/` (it's gitignored only if you add it; the repo is public, so decide before committing).
2. **Rebuild the one-pager** (`resume/resume.html`) to match that PNG. If the PNG can't be found, build it from the master resume instead.
   - Wording rule Egan asked about: keep his **original wording** (the August 2026 one-pager, see `git show 6e33493:public/docs/Egan-Bauersfeld-Resume.pdf`) wherever an entry already existed; use the master's wording only for new entries (Drill-Powered Vehicle, Gear Loop, Thermo Course Assistant, WindAid, MUAS exchange, Cape Town).
   - Must stay one letter-size page.
3. **Fix NSIE dates**: the one-pager says "National Board Treasurer, July 2026 – Present"; the master says "National Board, June 2026 – November 2026".
4. Optional: screenshots for the Pickup Tracker and Glance cards (they have plain color headers now).
5. Merge the branch when Egan is happy with it.

## Sources

- Master resume (newer, use this): https://claude.ai/artifact/TnfDLtTHamx7pry4v3TKA5 ("Bauersfeld Egan Master Resume")
- Master resume (older copy, has a "which entries to lead with per role type" table): https://claude.ai/artifact/7PkJvw4Uk7EDsBrt9t3D2b
- The "EAKBauersfeld" resumes in Google Drive are Ellory's, not Egan's. Ignore them.

## How things work

```bash
npm ci
npx astro dev            # site at http://localhost:4321, Claude page at /projects/claude/
npx astro build          # check it compiles

node resume/build.cjs    # renders resume/resume.html -> public/docs/Egan-Bauersfeld-Resume.pdf
                         # needs playwright (npm i -D playwright, or a global install via NODE_PATH)
                         # uses the Caladea font; install it or the PDF falls back to a serif
pdfinfo public/docs/Egan-Bauersfeld-Resume.pdf | grep Pages   # must say 1
```

- Nav and About page link the resume at `/docs/Egan-Bauersfeld-Resume.pdf`.
- `public/Egan Bauersfeld Resume 01-16-2026.pdf` is an old unused copy.
- Claude projects page: `src/content/projects/claude.mdx`, card component `src/components/ClaudeProjectCard.astro`, grid styles at the end of `src/styles/project-body.css`.
- Tiny-Me card image: `src/assets/images/claude/tinyme-apartment.jpg` (1000x760). Egan does not want a gun in it. To recapture, serve `public/` and open `/tiny-me/`, pick the Melee character (7th card), hide `.hud, #reload, #touch`, and use third person. On a normal machine with a GPU you can just play it and screenshot.
