# Design

How the interface of Momotombo Record is organised and the rules its styles follow. Read it before changing a screen in `apps/desktop/src/renderer`.

## The user's job

One founder records their own products and turns each take into a vertical reel or a demo, alone and often. The interface is in Spanish first, with English. They want to leave with a file, not to learn an editor.

So each screen answers one question:

| Screen          | Question                       | First thing in view                              |
| --------------- | ------------------------------ | ------------------------------------------------ |
| Projects (Home) | Record, or continue a project? | One row to start recording, then the projects    |
| New recording   | Is this ready to record?       | The source, and a start button that says why not |
| Editor          | What do I change, and where?   | The preview, the tools, and the lanes in use     |
| Export          | Can I save it now?             | Format, destination and the Export button        |

## Main path

This is a heuristic review of the running app, done by walking the path and counting clicks. It is not user research.

| Task                                        | Before                            | After                                                         |
| ------------------------------------------- | --------------------------------- | ------------------------------------------------------------- |
| Start a screen recording from Home          | 2 clicks                          | 2 clicks, and a disabled button says what is missing          |
| Just recorded → exported reel, defaults     | 3 clicks: 9:16, Export, Export    | 3 clicks: 9:16, Export, Export                                |
| Choices in view in the export window        | 6 groups                          | 1 group; the other 5 are summed up in one line under Advanced |
| Edit a zoom, then change the background     | 3 steps: Close, Style tab, scroll | 2 clicks: Project settings, Style                             |
| Places that offer the same editing tool     | 2, with different results         | 1                                                             |
| See the camera and audio lanes at 1600×1000 | Scroll the timeline               | In view                                                       |

The number of clicks to a reel was already low. The work went into what competes with those clicks.

## Rules

### Layout

- **One home per action.** A tool, a setting or a format appears in one place on a screen.
- **Tools work one way.** Pick a tool, then press the preview or a lane. "Add at the playhead" does the same from the keyboard.
- **The inspector shows one thing.** With something selected, it shows that item. Otherwise it shows the project settings. "Project settings" goes back.
- **A lane in use never hides.** Empty lanes stay as thin rows you can still draw on. They grow when their tool is on.
- **Advanced choices wait behind one section,** with their current values summed up in one line.
- **Every control has a visible label.** An `aria-label` alone is for icon buttons and for groups whose options name themselves, such as the format picker.

### Type

System font. `--fs-11` timeline and captions · `--fs-12` labels and secondary text · `--fs-13` body · `--fs-15` section titles and large buttons · `--fs-18` page titles · `--fs-24` recording status. Sentence case. No uppercase labels.

### Spacing

`--s-1` 4 · `--s-2` 8 · `--s-3` 12 · `--s-4` 16 · `--s-5` 24 · `--s-6` 32 · `--s-7` 48. Two exceptions: 1 to 3 px for optical alignment, and room kept for something of a fixed size (the window buttons, the arrow of a select, half of a handle). 8 inside a group, 16 between groups, 24 or more between sections.

### Radii

`--r-xs` 4 what sits inside a control, and small tags · `--r-sm` 6 controls and clips · `--r-md` 10 cards and panels · `--r-lg` 14 windows over the app · `--r-full` switches, dots and tags.

### Elevation

Surfaces are flat: a step in grey and a hairline separate them. `--shadow-pop` is only for what floats over the app: menus, dialogs, popovers and toasts. No glass and no glow. A gradient needs a meaning: a zoom that ramps in, a level meter, or a background the user picks.

### Text

- A label is enough. Do not explain what a control does, how the app works, or what the user can see.
- A sentence earns its place when it says why something is blocked, what will be lost, or what to do about a problem. One line, no second sentence unless it is the way out.
- A tool's hint says the one gesture it needs. The select tool has none.
- Privacy warnings and licence texts stay. Licences open on request.

### Colour

- **Accent `#E84E0F`:** the one main action of a screen, the playhead, and a control that is on (switch, slider, picked source). Selected tabs and tools use a lighter grey and white text.
- **Text on the accent is `--accent-ink`** (5.4:1). White on the accent is 3.8:1 and fails.
- **Accent text and links use `--accent-text` `#FF6A2B`,** which passes 4.5:1 on every surface. `#E84E0F` as text does not.
- **Red is only for recording.** Errors and destructive actions use an icon, words and `--warning`.
- Lane colours identify a type of item, always next to its name.

### States

- **Focus:** a visible ring of at least 3:1 on everything the keyboard reaches.
- **Disabled:** a main action that is disabled says why, next to it.
- **Empty:** says why it is empty and offers the action that fills it.
- **Loading:** says what is loading.
- **Error:** says what failed and what to do.
- **Reduced motion:** no transition and no loop. State never depends on motion.

## Where the next features go

Not built yet. This keeps their place clear.

| Feature     | Place                                                                |
| ----------- | -------------------------------------------------------------------- |
| Music       | A lane under the microphone, and the Audio tab                       |
| Captions    | A lane next to Text; their look in the panel of the selected caption |
| Clip speed  | The panel of the selected clip                                       |
| Transitions | The join between two clips, edited in the panel of the selected clip |
| Colour      | The Style tab                                                        |

## Styles

`apps/desktop/src/renderer/styles`: `tokens.css` (values), `base.css` (elements), `components.css` (shared controls), then one file per screen. Colours, sizes, radii and spacing come from tokens. A class used by one screen lives in that screen's file.
