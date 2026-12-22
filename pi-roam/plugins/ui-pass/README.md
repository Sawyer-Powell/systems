# UI Pass

A visual polish pass for Pi Roam's chat, applied as unlayered CSS overrides on stable DOM hooks (Elanor tokens where they exist).

**First pass**
- Transcript and user bubbles read at 14/20 instead of 16/24.
- User bubbles sit on the surface tone with a hairline border and a 26rem max width.
- Answer code blocks are outlined on the canvas instead of filled slabs.
- Footer model and thinking pickers read at 12/16 in secondary text, and the footer stays on one line.
- The composer prompt is 14/20 with tighter padding.
- The scroll-to-end button moves into the column's right gutter instead of sitting over the last message.
- Window title, breadcrumb and pane tab labels shrink.

**Second pass (air out the transcript)**
- Prose line-height goes to 1.6 and text blocks cap at 50ch (~465px at 14px).
- Answer headings drop to 18 / 16 / 15 / 14px.
- Window title drops to 14px, breadcrumb and pane tab labels to 12px.
