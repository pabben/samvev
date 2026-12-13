# Issue #22 browser evidence

The before and after captures use the same frozen synthetic household and the production FamilyHub component and styles. The baseline is `a5bbf51`. Chromium rendered the comparison in isolation. The paired display proof separately exercised the running app, pairing, permission boundaries and the administrator preview.

| View | Before light | After light | Before dark | After dark |
| --- | --- | --- | --- | --- |
| Paired landscape 1920 × 1080 | [Before light](before-paired-landscape-light.png) | [After light](after-paired-landscape-light.png) | [Before dark](before-paired-landscape-dark.png) | [After dark](after-paired-landscape-dark.png) |
| Paired portrait 800 × 1280 | [Before light](before-paired-portrait-light.png) | [After light](after-paired-portrait-light.png) | [Before dark](before-paired-portrait-dark.png) | [After dark](after-paired-portrait-dark.png) |
| Member home desktop 1440 × 900 | [Before light](before-member-desktop-light.png) | [After light](after-member-desktop-light.png) | [Before dark](before-member-desktop-dark.png) | [After dark](after-member-desktop-dark.png) |
| Member home mobile 390 × 844 | [Before light](before-member-mobile-light.png) | [After light](after-member-mobile-light.png) | [Before dark](before-member-mobile-dark.png) | [After dark](after-member-mobile-dark.png) |
| Sparse paired landscape 1920 × 1080 | [Before light](before-paired-sparse-light.png) | [After light](after-paired-sparse-light.png) | [Before dark](before-paired-sparse-dark.png) | [After dark](after-paired-sparse-dark.png) |

The landscape message occupies 60% of the combined message and photo width. Body text is 46 px, up from 40 px. The family row ends 16 px from the bottom. The sparse layout omits absent weather and smart home content. The mobile bottom menu keeps 44 px targets and displays a label below each icon.

Measurements are recorded in [before.json](before.json) and [after.json](after.json). The fixtures contain synthetic content only. Physical fridge and wall display hardware remain unverified.
