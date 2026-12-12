# C5 native interaction corrections

Owner feedback on the December 11 TestFlight preview, reported on an iPhone
Pro Max. These are open acceptance failures. Prior automated passes do not
close them. Authentication is being delivered first; the following work is
ordered by its dependencies.

| Order | Correction | Acceptance |
| --- | --- | --- |
| 1 | Restore the navigation hierarchy | Projects opens the project's files and folders before a document. Back and interactive back return document → project contents → Projects, preserving each list's position. |
| 1 | Correct the Projects root | Title is Projects. Categories use a compact native selector instead of a row of pills. Search starts from a magnifying-glass action and expands in place with native search behavior. |
| 1 | Use a native root action menu | The root ellipsis presents the platform's contextual menu with appropriate actions, dismissal and accessibility. |
| 2 | Separate scrolling content from controls | Bottom actions remain attached to the viewport in documents, projects and canvas. Test long content, rotation, keyboard transitions and a Pro Max layout. |
| 2 | Correct document top clearance | The title can settle fully below the navigation bar and hardware occlusion in normal and full-screen modes. Content may scroll underneath; its resting and reachable positions remain readable. |
| 2 | Preserve scroll intent | A finger drag scrolls without selecting text, moving the caret or opening the keyboard. A deliberate tap still edits. Exercise rendered and source modes repeatedly. |
| 2 | Use the available landscape width | Bottom actions use the device's control layout and safe areas, independently of the document's reading-width constraint. |
| 2 | Correct canvas toolbar placement | Normal canvas tools sit at the appropriate device edge without an unexplained second bottom gap. Full screen still leaves only the exit control in its matching position. |
| 3 | Use native navigation material and motion | Use UIKit bar and scroll-edge behavior, with an appropriate fading material edge and animated hide/reveal. Remove competing web chrome where native navigation owns it. Honor Reduce Motion and Reduce Transparency. |
| 4 | Audit implementation boundaries | Identify who owns routes, native presentations, content scrolling, gestures, keyboard and geometry. Replace overlapping ownership and ad hoc synchronization in the affected paths; retain shared editing and data rules. |
| 4 | Verify engineering standards | Review against AGENTS.md and the React Native engineering profile: strict types, typed lint, explicit async failure/cleanup ownership, small feature boundaries, meaningful regression tests and native acceptance. Passing lint alone does not establish sound architecture. |

Each correction needs an implementation reference and an observed result on
the relevant native screen. Desktop browser tests, simulator checks and the
owner's physical-device acceptance must remain distinguishable. Release notes
must state which items a build fixes and which remain open.
