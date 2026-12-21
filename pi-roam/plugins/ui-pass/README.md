# UI Pass

A single-pass visual polish for Pi Roam's chat, applied as unlayered CSS overrides on stable DOM hooks (Elanor tokens where they exist):

- **Transcript type**: answer prose and user bubbles read at 14/20 rather than 16/24; prose blocks are capped at 68ch.
- **Surfaces**: user bubbles sit on the surface tone with a hairline border and a 26rem max width; answer code blocks are outlined on the canvas instead of filled slabs.
- **Footer**: model and thinking pickers read at 12/16 in secondary text, and the footer stays on one line in a narrow window instead of wrapping the figures onto a second row.
- **Composer**: 14/20 prompt with tighter prompt padding, so an empty composer is shorter.
- **Dock**: the transcript's scroll-to-end button moves into the column's right gutter instead of sitting over the last message.
- **Chrome**: the window title and breadcrumb drop to 16px and 13px; pane tab labels drop to 13px.
