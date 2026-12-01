# Phase 1 - Reference analysis and feature inventory

Source: public pages of `https://www.ilovepdf.com/` fetched on 2026-11-30 (homepage, 28 tool
pages, pricing, features, FAQ, security, login, register, and the main stylesheet). Only
structure, behaviour and design *patterns* were studied. No source code, text, logos, icons
or other assets were copied; Paperloom has its own name, mark, palette, typography, copy and
implementation.

## 1. Site structure

| Area | What the reference does | Paperloom equivalent |
| --- | --- | --- |
| Header | Logo, quick links (Merge, Split, Compress), "Convert PDF" dropdown, "All PDF tools" mega menu in 7 columns, Login / Sign up, burger menu with product, pricing, security, help and a 25-language switcher | Logo, quick links, "Convert" dropdown, "All tools" mega menu in 6 columns, Pricing, Log in / Sign up or account menu, mobile drawer |
| Homepage | H1 + subtitle, category filter tabs over a single tool grid (31 cards: icon, title, one-line description, "New!" badges), workflows promo, three "work your way" cards (desktop, mobile, business), premium banner, sister-product banner, trust statement, footer | Hero with an upload box that routes a dropped file to a tool, popular tools, filterable categorised grid of all 46 tools, features, how it works, FAQ, call to action, footer |
| Footer | 5 columns: Product, Resources, Solutions, Legal, Company, plus language and copyright | Columns: tool categories, product, account, legal |
| Tool page | H1 + description, large "Select PDF files" button, "or drop PDFs here", Google Drive / Dropbox import, then a workspace: file or page thumbnails on the left, options sidebar on the right, one large action button | Same flow (cloud import is out of scope, see limitations) |
| Processing | Upload panel with file n of m, percent, speed and time left; then a "Merging PDFs..." style processing screen | Per-file upload progress bar, then job progress with a stage message |
| Result page | "PDFs have been merged!" heading, Download button, delete-now, share link, save to cloud, "continue to" other tools | Result panel: download (single file or ZIP), per-file list, statistics, delete now, process another, continue with another tool |
| Accounts | Email + password, social login, SSO, forgot password; dashboard with profile, security, team, last tasks, plans, invoices | Email + password, forgot/reset password, dashboard with profile, usage, history, security, plan, API keys, team |
| Pricing | Basic (free), Premium (monthly / yearly toggle, 1-25 users), Business (contact sales); comparison table by tool and limit | Free, Pro, Business from one configuration file; comparison table generated from the same config |

## 2. Interface patterns observed

- **Palette** (tallied from the stylesheet): one saturated brand colour (`#e5322d`) used for
  primary buttons and links, near-black text (`#161616`, `#33333b`), mid greys (`#47474f`,
  `#707078`), very light page backgrounds (`#f5f5fa`, `#ebebf4`), and a pastel tint per tool
  family (blue, red, green, orange, yellow, violet).
- **Typography**: a single geometric sans (Graphik) in weights 400-700; scale
  12 / 14 / 16 / 18 / 20 / 24 / 28 / 42 / 60 px.
- **Shape**: 8 px radius on most controls, 12-24 px on cards and panels, pill shapes for chips.
- **Breakpoints**: about 360, 640, 768, 860, 992, 1140, 1366 and 1536 px. The options sidebar
  becomes a slide-up panel on phones and the action button stays pinned to the bottom.
- **Cards**: white tool cards with icon, title and description; hover lifts the card.
- **Upload**: the whole page is a drop target; a full-screen overlay appears while dragging.
- **Feedback**: inline error banners with a specific reason (invalid extension, file too
  large, too many files, damaged file, password required), a password prompt for encrypted
  PDFs, and limit messages that name the current and the next plan.

Paperloom keeps these *patterns* (they are general web conventions) and expresses them with its
own design system: an indigo/violet brand colour, Inter, its own icon treatment (Lucide
icons in tinted tiles) and its own layout proportions.

## 3. Functional inventory of the reference tools

| Tool | Inputs | Options seen | Output |
| --- | --- | --- | --- |
| Merge PDF | up to 25 PDFs (free), 100 MB | drag to reorder, sort by name, rotate / remove a file | 1 PDF |
| Split PDF | 1 PDF | by range (custom ranges, fixed size, merge ranges), by pages (all or selected, merge), by size (KB / MB), AI "smart" split | PDFs or ZIP |
| Remove pages | 1 PDF | click thumbnails (Shift for ranges) or type ranges | 1 PDF |
| Extract pages | 1 PDF | select pages, merge or separate | PDF or ZIP |
| Organize PDF | up to 5 PDFs | drag thumbnails, rotate, delete, insert blank page, add files | 1 PDF |
| Rotate PDF | up to 20 PDFs | rotate left / right per file or page, filter portrait / landscape, reset | PDF or ZIP |
| Page numbers | PDFs | single / facing pages, cover page, 3x3 position, margin, first number, page range, text template `{n}` `{p}`, font, size, colour, style | PDF |
| Watermark | PDFs | text or image, font, size, colour, style, 3x3 position, mosaic, transparency, rotation, page range, over / below content | PDF |
| Crop PDF | 1 PDF | drag a crop box, all pages or current page | PDF |
| Repair PDF | 1 PDF | none | PDF (best effort) |
| Compress PDF | PDFs | extreme / recommended / low compression | PDF + saved percentage |
| OCR PDF | 1 PDF | languages, deskew, output colour | searchable PDF |
| JPG to PDF | up to 20 images | orientation, page size (fit, A4, Letter), margin, merge into one file | PDF |
| Word / Excel / PowerPoint to PDF | office files, 15 MB | none | PDF |
| HTML to PDF | URL, HTML files, pasted HTML | screen width, page size, one long page, orientation, margin, block ads / popups | PDF |
| PDF to JPG | PDFs | page to JPG or extract embedded images, quality | JPGs or ZIP |
| PDF to Word / Excel / PowerPoint | 1 PDF | OCR or no OCR; Excel: one sheet or many | DOCX / XLSX / PPTX |
| PDF to PDF/A | 1 PDF | conformance level (1b, 1a, 2b, 2u, 2a, 3b, 3u, 3a) | PDF/A |
| Edit PDF | 1 PDF | text, images, shapes, freehand, highlight, comments; layer order; edit existing text | PDF |
| PDF Forms | 1 PDF | fill existing fields; detect or add fields | PDF |
| Sign PDF | up to 3 PDFs | draw, type or upload a signature, initials, date, text; request signatures; digital signature | signed PDF |
| Protect PDF | PDFs | password + confirmation with strength hints; advanced: owner password and seven permission switches | encrypted PDF |
| Unlock PDF | PDFs | password prompt when needed | PDF without security |
| Redact PDF | 1 PDF | draw boxes, search text, detect cards / phones / emails, AI "smart redact", review list | redacted PDF |
| Compare PDF | 2 PDFs | semantic text diff or content overlay, scroll sync, change report | on-screen comparison |

### Limits published in the reference page configuration (free tier)

Merge 100 MB / 25 files, split 100 MB / 1, compress 200 MB / 2, office conversions 15 MB / 1,
PDF to JPG 25 MB / 2, images to PDF 40 MB / 20, rotate 100 MB / 20, protect / unlock /
watermark / page numbers 100 MB / 2, organize 100 MB / 5, redact and compare 400 MB.
Premium raises most limits to 4 GB and 10-500 files. Files are deleted after two hours.
Paperloom uses the same *model* (per-plan size, file-count and daily limits, configurable) with
its own defaults.

### Error handling observed

Invalid extension, empty file, file too large, too many files, damaged / corrupted file,
password required (prompt, "same password for all files"), wrong password, upload interrupted,
task limit reached (names the plan that lifts the limit), and a generic retry message for
connection problems.

## 4. Paperloom feature inventory (46 tools)

Every tool has a dedicated page at `/<slug>`, its own upload rules, options, real processing and
a downloadable result.

| # | Category | Tool | Slug | Input | Output |
| --- | --- | --- | --- | --- | --- |
| 1 | Organize | Merge PDF | `merge-pdf` | 2+ PDFs | PDF |
| 2 | Organize | Split PDF | `split-pdf` | PDF | PDFs / ZIP |
| 3 | Organize | Remove pages | `remove-pages` | PDF | PDF |
| 4 | Organize | Extract pages | `extract-pages` | PDF | PDF / PDFs |
| 5 | Organize | Organize pages | `organize-pdf` | 1+ PDFs | PDF |
| 6 | Organize | Rotate PDF | `rotate-pdf` | 1+ PDFs | PDF / ZIP |
| 7 | Organize | Add page numbers | `add-page-numbers` | 1+ PDFs | PDF / ZIP |
| 8 | Organize | Add watermark | `add-watermark` | 1+ PDFs (+ image) | PDF / ZIP |
| 9 | Organize | Crop PDF | `crop-pdf` | PDF | PDF |
| 10 | Organize | Repair PDF | `repair-pdf` | damaged PDF | PDF |
| 11 | Optimize | Compress PDF | `compress-pdf` | 1+ PDFs | PDF / ZIP |
| 12 | Optimize | Optimize PDF | `optimize-pdf` | PDF | PDF |
| 13 | Optimize | Flatten PDF | `flatten-pdf` | 1+ PDFs | PDF / ZIP |
| 14 | Optimize | Remove metadata | `remove-metadata` | 1+ PDFs | PDF / ZIP |
| 15 | Optimize | Linearize PDF | `linearize-pdf` | 1+ PDFs | PDF / ZIP |
| 16 | To PDF | JPG to PDF | `jpg-to-pdf` | images | PDF / PDFs |
| 17 | To PDF | PNG to PDF | `png-to-pdf` | images | PDF / PDFs |
| 18 | To PDF | Word to PDF | `word-to-pdf` | DOCX, DOC, ODT, RTF | PDF |
| 19 | To PDF | Excel to PDF | `excel-to-pdf` | XLSX, XLS, ODS, CSV | PDF |
| 20 | To PDF | PowerPoint to PDF | `powerpoint-to-pdf` | PPTX, PPT, ODP | PDF |
| 21 | To PDF | HTML to PDF | `html-to-pdf` | URL, HTML file, pasted HTML | PDF |
| 22 | To PDF | TXT to PDF | `txt-to-pdf` | TXT | PDF |
| 23 | To PDF | EPUB to PDF | `epub-to-pdf` | EPUB | PDF |
| 24 | From PDF | PDF to JPG | `pdf-to-jpg` | PDF | JPGs / ZIP |
| 25 | From PDF | PDF to PNG | `pdf-to-png` | PDF | PNGs / ZIP |
| 26 | From PDF | PDF to Word | `pdf-to-word` | PDF | DOCX |
| 27 | From PDF | PDF to Excel | `pdf-to-excel` | PDF | XLSX |
| 28 | From PDF | PDF to PowerPoint | `pdf-to-powerpoint` | PDF | PPTX |
| 29 | From PDF | PDF to PDF/A | `pdf-to-pdfa` | PDF | PDF/A-1b / 2b / 3b |
| 30 | From PDF | PDF to HTML | `pdf-to-html` | PDF | HTML |
| 31 | From PDF | PDF to TXT | `pdf-to-txt` | PDF | TXT |
| 32 | Edit | Edit PDF | `edit-pdf` | PDF | PDF |
| 33 | Edit | Add text | `add-text` | PDF | PDF |
| 34 | Edit | Add images | `add-images` | PDF + images | PDF |
| 35 | Edit | Add shapes | `add-shapes` | PDF | PDF |
| 36 | Edit | Add signatures | `add-signatures` | PDF | PDF |
| 37 | Edit | Highlight text | `highlight-text` | PDF | PDF |
| 38 | Edit | Draw on PDF | `draw-on-pdf` | PDF | PDF |
| 39 | Edit | Add annotations | `add-annotations` | PDF | PDF |
| 40 | Edit | Fill PDF forms | `fill-pdf-forms` | PDF with form fields | PDF |
| 41 | Security | Protect PDF | `protect-pdf` | 1+ PDFs | encrypted PDF |
| 42 | Security | Unlock PDF | `unlock-pdf` | 1+ PDFs (+ password) | PDF |
| 43 | Security | Sign PDF | `sign-pdf` | PDF (+ certificate) | signed PDF |
| 44 | Security | Redact PDF | `redact-pdf` | PDF | redacted PDF |
| 45 | Security | Compare PDFs | `compare-pdf` | 2 PDFs | report PDF + change list |
| 46 | Security | Change permissions | `change-permissions` | PDF | PDF with new permissions |

### Deliberately not cloned

AI summarise / translate, "smart" AI split and redact, scan-from-phone, team signature requests,
Google Drive / Dropbox import, native desktop and mobile apps, workflows, and the 25-language
interface. They are outside the requested tool list.
