# Issue #29 avatar review

Synthetic Chromium captures from the FamilyHub component and production styles in the board shell. The before pairs use the board stylesheet from `847de55`. Each pair contains initials A, M, R and S plus a synthetic profile photo and a long name.

| Viewport | Theme | Before | After |
| --- | --- | --- | --- |
| 800 × 1280 portrait | Light | [Before](before-display-portrait-800x1280-light.png) | [After](after-display-portrait-800x1280-light.png) |
| 800 × 1280 portrait | Dark | [Before](before-display-portrait-800x1280-dark.png) | [After](after-display-portrait-800x1280-dark.png) |
| 1200 × 1920 portrait | Light | [Before](before-display-portrait-1200x1920-light.png) | [After](after-display-portrait-1200x1920-light.png) |
| 1920 × 1080 landscape | Dark | [Before](before-display-landscape-1920x1080-dark.png) | [After](after-display-landscape-1920x1080-dark.png) |

The browser regression covers both themes at all three board sizes, plus member Home at 1440 × 900 and 390 × 844. A separate end-to-end run exercised pairing and the live display route with a synthetic database. Physical fridge display verification remains open.
