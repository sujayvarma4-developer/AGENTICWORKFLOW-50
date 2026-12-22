---
name: web-page-basics
description: Build a web page or frontend screen that works on phones, with a keyboard and without errors.
---

- Start with plain HTML that makes sense without CSS: one h1, real buttons, real links, a label for every input.
- Design for a 360 pixel wide screen first, then use the extra space on larger ones. Nothing may scroll sideways.
- Body text at least 16 pixels. Text contrast at least 4.5 to 1.
- Show a visible outline on the focused element.
- Give every screen its loading, empty and error state.
- Do not load fonts, scripts or images from other sites unless the task asks for it.
- Put text from users on the page with textContent, never innerHTML.
- Finish by checking that every file the page uses exists.
