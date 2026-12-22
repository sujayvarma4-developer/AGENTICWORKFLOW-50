---
name: code-review-list
description: Review code for real bugs, security problems and missing tests.
---

Read the code that calls the changed part, not only the change. Then check:

1. Empty, missing, very large and wrong input.
2. What happens when a file, network call or command fails.
3. Input from outside used in a command, query, path or web page.
4. Passwords or keys written in the code.
5. Two things running at the same time and changing the same data.
6. A test that would fail if this code were wrong.

For each problem give the file and line, an input that breaks it, and the fix.
Leave out matters of taste. If you found nothing, say what you checked.
