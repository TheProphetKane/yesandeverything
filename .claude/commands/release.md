---
description: One-stop release for YesAndEverything (commit + push + Discord notify).
---

Release. $ARGUMENTS (optional: -Path <pathspec>, ... to scope the commit instead of
staging everything; -Message "<subject>" to say what the commit changes).

1. cd X:\YesAndEverything and run .\scripts\release.ps1 with any arguments given. It runs
   the checks and the self-tests, then push-to-github.ps1 and discord-notify.ps1, then
   checks the live site.
2. Pass -Message with one line a stranger can read, because the status page and the
   dashboard print it. Without it the commit usually says only how many files moved.
3. Pass -Path when shipping a targeted edit (e.g. -Path projects/gnosis/index.html); without
   it the push stages everything, which sweeps whatever another session left staged into
   this commit. Routines write status/data, dashboard/data and the queue continuously, so
   an unscoped release on this repo almost always carries someone else's work.
4. Confirm the commit landed and report what was pushed; GitHub Pages auto-deploys from
   main root within about 30 seconds.
