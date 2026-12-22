---
name: debug-step-by-step
description: Find the real cause of a bug or failing test before changing any code.
---

1. Run the failing thing and save the exact error text.
2. Make the smallest case that still fails.
3. Write down one guess about the cause and what you would see if it were true.
4. Check that guess with a print, a log or a small test. If it is wrong, go back to step 3.
5. Fix the cause, not the symptom. Change as little as possible.
6. Run the small case and the full tests again.
7. Report the cause, the fix, and the command that proves it works.

Never say a bug is fixed if you did not run it again.
