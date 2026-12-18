# Plan: the interface made over

The owner's brief of 18 December 2026: a complete redesign of the interface - clean, minimal,
professional; original rather than a copy; less text, less clutter, no confusing navigation;
usable without instructions; fewer clicks; fast and light, also on weak devices and slow
connections; every privacy statement true to what the site does. The engine, the 43 tools and
the privacy architecture stay as they are: this is work on `src/app`, `src/components` and the
style sheet, and on the tests that describe the pages.

The brief reached this project cut off in its section 5 ("Tool-specific …"), twice. What is
below is built on sections 1 to 5 as far as they go, and on three decisions that were asked and
not answered, taken here as assumptions that can be reversed:

| Decision | Taken as | Why |
| --- | --- | --- |
| The name and the identity | Paperloom, the mark and the violet accent stay; everything else is redrawn | The name is in the configuration, the documents and the tests; the identity is original already, and the brief asks for an original one, not a new one. The violet becomes one accent among neutrals instead of the colour of everything |
| Light and dark | Light only in this round | Dark doubles the drawing and the checking of every screen; the brief asks for minimal and fast first. The tokens are kept in one place so that a dark scheme can follow |
| The texts on the pages | Cut hard. What stays: one sentence per tool, the notes a tool has to make (what it reads, what it leaves out), the questions whose answers the tests hold, the privacy statements | The brief asks for less text; the tests hold the statements that have to be true |

## 1. What is wrong with the interface as it is

Measured on the build of 18 December (`docs/05-testing.md`, section 22, for how), looked at in
the screenshots the browser test keeps (`docs/screenshots/`):

- **Too much on the homepage.** 6,567 pixels tall at 1440 wide: a hero, a row of popular tools,
  the same 43 tools again in a grid with tabs, six feature cards, a dark band of three steps,
  seven questions, a call-to-action band, and a footer with every tool once more. The page says
  the same things three times.
- **Too much colour.** Six category hues on every tool tile, a lavender page background, violet
  gradients, shadows under every card. Nothing stands out because everything does.
- **Too much text on a tool page.** Under the tool: a box of notes, three steps, four or more
  questions, four related tools - 64 kB of HTML for Merge PDF. The tool itself is the first
  thing on the page, which is right; the rest reads like a manual.
- **The header carries a mega menu of 43 entries with no search**, and a drawer on phones that
  needs two taps per tool.
- **Every page loads the whole registry of tools** (titles, questions, notes, options of all
  43: 90 kB of script, 25 kB compressed) because the header, the footer and the homepage read
  it in the browser; and **every tool page loads the editor** (the module of Edit PDF with its
  overlay, 198 kB raw, 62 kB compressed) because the workspace imports all its views at once.
  Scripts of a tool page: 938 kB raw, 290 kB compressed; of the homepage 740 kB and 228 kB.

## 2. The design

**One idea: the file first.** A visitor comes with a file and a verb. Every page puts the box
for the file in the first screen, says in one line what will happen, and keeps everything else
out of the way until it is needed.

- **Surfaces.** A white page. Panels and cards are drawn with a one-pixel neutral border, no
  shadow; a shadow only under things that float (menus, dialogs). Corners of 12 pixels on cards
  and 8 on controls. One typeface (Inter, as before), headings at weight 600 instead of 800,
  text at 15 and 14 pixels, captions at 12.
- **Colour.** Neutrals for everything that is not an action. The violet for the one action of a
  screen - the button that runs the tool, the "Select files" button -, for links and for the
  focus ring. The six category colours stay as small dots next to category names and leave the
  tool tiles, which become one neutral style.
- **Motion.** Colour and border transitions of 150 ms; a fade of 200 ms for menus and dialogs;
  nothing moves on hover; reduced motion respected as before.
- **Words.** Short. Buttons say the verb ("Merge PDF", "Select files"). The one privacy line
  that is on every page is the one the tests hold.

## 3. Page by page

| Page | Now | After |
| --- | --- | --- |
| Header | Logo, three tools, "Convert" menu, "All tools" mega menu, a badge, "Security and privacy" | Logo; Merge, Split, Compress; "All tools" - a menu with a search field first, then the six columns; "Privacy". 56 pixels tall. On phones the logo and a menu button |
| Menu on phones | A drawer with six accordions | The same drawer, with a search field at the top: type two letters and the tool is one tap away |
| Homepage | Nine sections (section 1) | Four: the headline with the box for files; the 43 tools, searched and filtered in place; three steps and three privacy facts in one quiet strip; five questions. The footer stays a map of the site, smaller |
| All tools (`/tools`) | Large cards in six sections | The same six sections with compact rows: icon, name, one line |
| A tool page | Category, icon, title, description, the workspace; then notes, three steps, questions, related tools | Title and one line; the workspace; then the notes the tool has to make (a quiet list), three one-line steps, the questions folded, related tools as a row of chips |
| The workspace (step 2) | Options in a card with a shadow, memory meter, hints | The same contents in the panel of the page's style; the memory meter one line; errors and warnings in one place, above the action |
| The result (step 2) | A card with a tick, the download, a table of what changed, the next tools | The same, lighter: download first, what changed as plain lines, next tools as chips |
| Previews and the editor (step 3) | Toolbar with coloured buttons, page cards with shadows | Neutral toolbar, page cards with a one-pixel border, the same tools |
| Security, privacy, terms, not found | Long-form pages | The same texts, on the same measure, with the new type |

What does not change: the addresses of the 43 tools, the registry of tools and their options,
every data-testid and label the tests use where the thing still exists, the texts the tests
hold (`src/lib/site-texts.ts`), the engine check page.

## 4. Speed

- **The registry leaves the browser.** The header, the footer, the homepage and the result
  screen get what they show - name, line, icon, category, what a tool takes - as a summary
  from the server component that renders them (`src/lib/tools/catalog.ts`), a few kilobytes
  written into the page; the registry with its texts and options is read only when the pages
  are built. The one tool a page is about reaches its workspace as it does now, as a property.
- **The views of the workspace load when they are needed.** The editor, the page grid, the
  crop frame, the form filler and the HTML source are fetched the moment a file is chosen for a
  tool that needs them - and fetched in advance, while the visitor looks for the file, so that
  nothing waits. A tool that only lists files loads none of them.
- **What is measured**: the scripts a page loads (raw and compressed), the HTML of the
  homepage and of a tool page, the time to the first paint and to interaction on a throttled
  profile (a slow 4G connection, a four-times slower processor) in headless Chrome, before and
  after. The targets: a tool page under 150 kB of compressed script before a file is chosen; the
  homepage under 120 kB; the HTML of the homepage under 60 kB. (Measured at step R2: React and
  the router of Next.js alone are 118 kB compressed on every page, and a polyfill script of
  39 kB is listed but fetched by old browsers only. The targets are read against that floor at
  step R4, where they are revised with the figures in hand.)
- Processing stays in the worker as before: the interface does not freeze because the engine
  never runs on the page's thread.

## 5. Steps, and what each one is checked with

| Step | What | Checked with |
| --- | --- | --- |
| R1 | The tokens, the header and its menus, the footer, the homepage, the list of tools, the frame of a tool page, the small pages; the registry out of the browser | Type check, lint, the tests in Node (one more: the summaries are the registry), the browser test with its checks of the pages rewritten for the new pages, screenshots at 390, 768 and 1440 pixels |
| R2 | The workspace: the box for files, the list of files, the options panel, progress, errors, the result; the views loaded when needed | The browser test entire (108 checks), the desktop verification in Chrome |
| R3 | The editor, the page grid, the crop frame, the form filler, the signature dialog, the viewer; phones | The browser test, the desktop verification in the five browsers, the pages on a phone at the owner's address |
| R4 | The measurements of section 4, before and after; the documents and the screenshots; what the brief asked for, checked line by line | `docs/05-testing.md`, a new section; `docs/06-features-and-limitations.md` |

Each step is committed on its own and leaves the site working: the tests of the step pass
before the next step starts.

## 6. What this plan does not do

No new tool, no change to what a tool does or to its options, no dark scheme, no new
dependency, no analytics, no server. The texts of the privacy policy, the terms and the
security page are not rewritten; they are set in the new type.

Left for a later round, named at step R4 with the figures in hand (`docs/05-testing.md`,
section 26): the icons of the 43 tools fetched with the menu instead of with every page
(19 kB compressed), the thumbnails' reader fetched with the first file (16 kB), and the
dark scheme.
