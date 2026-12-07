# Phase 4, step 4b - Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF on the device, and the three tools that left

Written on 7 December 2026. It follows `docs/17-phase-4-plan.md`, section 6, and the word of 6 December 2026 to go on with steps 4b and 4c (`docs/08-local-processing-plan.md`, section 10). After this step **42 of the 43 tools work on the visitor's device**; the one that still sends its file to a server is EPUB to PDF, which is step 4c. PDF to Word, PDF to Excel and PDF to PDF/A are no longer part of the application.

**Read sections 2 and 8 first.** Section 2 lists where the step departs from the plan, and why. Section 8 is a fault of Repair PDF - older than this step - that the judges of the signatures found, and its correction, which changes two results of earlier phases by five bytes each.

## 1. What is verified, and what is not

| | State |
| --- | --- |
| The four tools work in the application, on the device | Verified: 647 tests in Node, and every tool used like a visitor in five desktop browsers (section 11) |
| Nothing is transmitted: no file, no name, no text - and no certificate, no password of one, no name out of one | Verified in five browsers with 110 markers, three records of every request, and a control that shows the records see an upload (section 11) |
| What Linearize PDF writes is a sound file arranged for fast web view, protected as it was | Verified by qpdf itself and by MuPDF (section 4) |
| A presentation of PDF to PowerPoint opens, and its slides show the pages | Verified by python-pptx, LibreOffice and Microsoft PowerPoint 16 (section 5) |
| A digital signature of Sign PDF is sound, covers the whole file, names the certificate, and is broken by one changed byte | Verified for 36 kinds of job by pyHanko, OpenSSL, qpdf and MuPDF (section 7) |
| A signature added to a signed file leaves the earlier signature valid | Verified by pyHanko, for files signed by pyHanko (section 7) |
| HTML to PDF shows a document without fetching anything it names and without running its scripts, and hands it to the browser's print with the paper that was chosen | Verified in five browsers; the guard behind it - the frame's own policy - in five browsers as well (section 6) |
| What the print engine of a browser makes of that document | Verified for Chromium (Chrome, Edge, Brave) and Firefox, asked through the driver; **not for the WebKit build**, whose driver cannot ask |
| What the print **dialog** of a browser shows and writes when a person uses it | **Not verified.** No test can press it, and no window was opened on the owner's computer while it was in use (section 6) |
| What Adobe Acrobat says of a signature | **Not verified**: there is no Acrobat on the development computer |
| Phones, Safari, a live host | Deferred, as decided |

## 2. Where the step departs from the plan

1. **Linearize PDF fetches qpdf and no module of the engine** (the plan: the core answers whether a file opens, then qpdf arranges it). The page has opened every file when it was chosen and asked for its password there; the same questions are answered again by what qpdf does with the file, in the words of the other tools. The core would have added its own copy of the file to the three and a half times qpdf takes.
2. **A damaged file is not linearized; it is sent to Repair PDF.** qpdf as it is built for a browser does not read around a fault in the structure of a file, where the qpdf of the server did (section 4). The answer says so and names the tool that writes a copy qpdf can arrange.
3. **HTML to PDF needed a change to the policy of the site.** A frame takes over the policy of the page around it, and that policy forbade the styles written into a document. The response header now allows them, and fonts written into a document; every page but the one of this tool forbids them again in the policy it carries itself; and the document in the frame begins with a policy of its own that allows nothing from anywhere (section 6).
4. **The print dialog was not looked at by a person in each browser**, as the plan had it. Instead the print engines of Chromium and Firefox are asked for a PDF through the driver, in every run of the verification.
5. **Sign PDF signs in two ways**, where the plan spoke of one and the server knew one. With a certificate and nothing placed on the pages, the signature is added to the file **as it came**: nothing in it changes, and a signature it already carries stays valid - the server wrote every file anew and broke earlier signatures. With something placed on the pages the file is written anew, as Add signatures writes it, and then signed. From this follow three refusals that protect an earlier signature (section 7).
6. **A fourth judge**: OpenSSL checks every signature beside pyHanko, qpdf and MuPDF - a second implementation of the cryptography, and of another author than both the engine's and pyHanko's.
7. **Criterion 3 of the plan - "every earlier result is the file it was" - holds for all but two cases**: the two results made of a file that is cut short are five bytes shorter, because of the correction of section 8.
8. **Microsoft PowerPoint was at hand** on the development computer, which the plan had not counted on: it opened every presentation without a repair.

Nothing else was changed against the plan. The mode with editable text of PDF to PowerPoint, the web address of HTML to PDF with "screen width" and "one long page", and the time stamp of a signature leave as planned.

## 3. The tools that left

PDF to Word, PDF to Excel and PDF to PDF/A are removed from the registry (`REMOVED_TOOLS`, `src/lib/tools/registry.ts`), from the pages, from the routes and from the engine of the server (`engine/pdfengine/from_pdf.py` is 537 lines shorter), with their tests and their texts. Their addresses answer "not found", an upload or a task for them is turned away as for a tool that never was (`tests/api/limits.test.ts`), no page links to them or names them, and the static build is checked to hold none of them. The result panel lost the two cards only they filled.

Of the Python packages, `pdf2docx` is the one nothing uses any more. It stays in `engine/requirements.txt` until phase 5, when the server and its engine leave together. Ghostscript had one more use besides PDF/A and keeps it until then: the last attempt of the server's Repair PDF on a file nothing else could read.

## 4. Linearize PDF

**How.** `src/engine/web-view.ts`: each file goes through qpdf as it came - `--linearize`, with its password where it has one - and comes out with everything it had, its protection included, arranged so that a reader can show the first page before the rest has arrived. The result is named `<name>-web.pdf`. What it says of itself is read from its first object: that it is arranged, and for how many pages; a result that does not say so is not offered. A file that was arranged already is arranged again, and the result says so. Up to twenty files in a task, one after the other.

**qpdf as it is built for a browser** is version 12.2.0 (`@neslinesli93/qpdf-wasm` 0.3.1, the helper Optimize PDF has brought since step 3c; 1.33 MB, 0.36 MB compressed). Measured on files damaged for the purpose:

| File | qpdf in the browser |
| --- | --- |
| a table of objects that is off by some bytes; a wrong pointer to it; a file cut short; a stream longer than it says | **not read** (exit code 2) |
| a missing `endobj`, and faults of that kind | read and written, with a remark - the result says that small faults were put right |
| objects packed with Brotli (PDF 2.0, rare) | not read |
| a protected file, asked for with `--requires-password` | answers "invalid password" with exit code 2, not the code its manual names - so the answer is read from its words |

So a file whose structure cannot be read is answered with: "cannot be linearized as it is: its structure could not be read. Repair PDF writes a clean copy of it, which can be linearized." What Repair PDF writes of the three kinds of damaged file in the samples, qpdf arranges (`tests/engine/web-view.test.ts`). A protected file without its password, or with a wrong one, is asked for it in the words of every other tool.

**A protected result is not the same bytes twice**: qpdf draws new random numbers for it each time. The reference therefore records such a result by what it is - arranged, of so many pages, opening with the password it had and with the permissions it had -, not by its checksum.

**Judged by** qpdf's own check of the tables an arranged file begins with (`check_linearization`, through pikepdf on the test computer - not the copy in the browser), and by MuPDF: in every browser of the verification a report and a file protected with AES-256 are arranged, the text and the details of the first are as they were, and the second opens with the password it had and not without, with the permissions it had (`tests/ui/local-tools.mjs`).

**Memory.** Three and a half times the largest file and 24 MB, as measured for the fast web view of Optimize PDF in step 3c; a file is judged before qpdf is fetched.

## 5. PDF to PowerPoint

**How.** `src/engine/slides.ts`: the module that draws pages makes a picture of every page at 200 dots per inch, on white, as a reader shows it; the worker puts the pictures into a presentation - an archive with one small description for every slide and the few parts every presentation has (`buildPackage`, `src/engine/zip.ts`). The slides have the size of the first page; a page of another size is fitted into the slide and centred. The same pages give the same presentation, byte for byte.

**PNG or JPEG** was to be measured. At 200 dots per inch a picture took, in bytes for every pixel:

| Page | PNG | JPEG, quality 88 |
| --- | --- | --- |
| text | 0.013 to 0.014 | 0.025 |
| shapes and drawings | 0.026 | 0.045 |
| columns and a table | 0.064 | 0.092 |
| a letter with one photograph | 0.084 | 0.043 |
| pages as scanners store them | 0.13 | 0.075 |
| a photograph | 0.42 to 0.43 | 0.07 to 0.10 |

A page stays a PNG file - every pixel as it was drawn, which is what text wants - up to 0.2 bytes for every pixel, and is drawn once more as a JPEG file above that, which only photographs and noisy scans reach. A sheet of A4 is 1654 by 2339 pixels and at most 0.8 MB; a page of text takes about 50 kB.

**Judged by three programs that had no part in it**, on eight presentations made of the sample files:

- **python-pptx** reads each: as many slides as pages, the slide of the size of the first page, one picture on every slide and nothing else, lying where the page lies; the picture differs from what MuPDF draws of the page at 200 dots per inch by at most 2.2 of 255 on average.
- **LibreOffice** converts each back to a PDF: the same number of pages of the same size, and its pages differ from the pages that went in by at most 3.3 of 255 on average at 100 dots per inch.
- **Microsoft PowerPoint 16.0** (build 17932) opened all eight without offering a repair and saved them as PDF: the same pages, differing by at most 2.4 of 255. Its pages are 595.56 by 842.04 points for a sheet of A4 of 595.28 by 841.89: a slide is a whole number of pixels at 200 dots per inch, which is at most a sixth of a point more than the page.

In every browser of the verification a report and a file of photographs become two presentations; python-pptx reads them, the pages of the report are PNG files and the photographs JPEG files, and each picture is compared with MuPDF's picture of its page.

**What a slide is not**: text that can be changed. The page says so, and why: a PDF says where every letter stands, not which words form a paragraph. Known today, and said by the result where it happens: Chinese, Japanese or Korean text in a font that is not stored in the PDF is not drawn.

## 6. HTML to PDF

**What it does.** An `.html` file or pasted code is shown in a frame and printed by the browser itself: the button opens the print dialog for the frame, where the visitor chooses "Save as PDF". There is no task, no result panel and no file the page could offer again, and the page says so before and after. A web address cannot be given. The paper (A4, US Letter, A3, A5, US Legal), its orientation, the margins (none, 10 mm, 20 mm) and whether backgrounds are printed are rules the tool adds to the document - after the document's own, so that the paper chosen here is the paper that is used.

**Three things keep a document to itself** (`src/lib/html-print.ts`, `src/components/tool/html-source.tsx`):

1. **What is taken out before it is shown**: scripts, frames, plug-ins, film and sound, links to style sheets, a base for addresses, a jump elsewhere, the handlers of events, where a form sends, and every address of a picture, a font or a file that is not written into the document itself - in its elements and in its styles. The page counts what it took out and says it: "Not shown: 2 pictures, 2 style sheets and one picture or font named in the styles that are not part of this file but lie behind an address. Nothing is fetched from anywhere." A web page saved as one file, with its pictures and styles inside it, loses nothing.
2. **A policy of its own, first thing in the document**: `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`.
3. **The frame**: without the right to run scripts, to send forms, to open windows or to leave, and inert - nothing in it can be clicked or reached with the keyboard.

The first is tidiness: what is not there is not asked for. The other two are the guard, and the guard is tested by itself: in every browser of the verification a picture of this site - which the page around the frame may show, and does show - and a picture and a style sheet of another origin are put into the frame's document from outside. None is shown, nothing arrives at the site and nothing at the other origin.

**Event handlers are taken out twice.** The handlers written on the elements of a document (`onclick="..."`) are removed after the document was read, with everything else that would run - which keeps them from running, since a document that is only read runs nothing. The verification showed that this is not enough to keep a browser quiet: **Brave** (1.100.62, Chromium 158) judges such an attribute by the policy of the page in the moment it reads it, and writes an error into its console for each, twice - Chrome 139 and Edge 159 say nothing, and nothing ran in any of them, with or without a policy. A page saved from the web has hundreds of handlers. So they are taken out of the text before a browser reads it (`withoutHandlers`, `src/lib/html-print.ts`): the text is gone through as a browser goes through it, as far as that takes to know where a start tag is, and only attributes of start tags are ever removed; remarks, scripts, styles and text fields are passed over, and what is left for any reason is removed after the reading as before. A test in Node holds what is removed and what is not touched, letter for letter.

**The policy of the site.** A frame is held to the policy of its page and may only narrow it, and the pages of this site allowed no styles written into a document. Now the response header - one for every file, as hosts want it - allows styles written into a document and fonts written into one as `data:`, and each page but `/html-to-pdf` forbids both again in the policy it carries itself; what holds on a page is what both allow (`scripts/harden-static.ts`). Measured in three browsers before it was built: without the change a document comes out without its styles.

**A frame for every document.** The paper, the margins and the backgrounds are rules in the document, so every choice makes another document. Each gets a frame of its own, known by the length and a checksum of its text (`documentKey`); the frame says when it shows its document, and until then the button that opens the print dialog waits ("Preparing the preview…"). As first built, the page handed every new document to the same frame - and the WebKit build was seen to keep showing the one before the last (section 11).

**What a test can show, and what was shown.** In every browser of the verification: the frame holds the document with the rules that were chosen; nothing the document names is asked for - of a saved web page with a style sheet, pictures, a frame and a script behind addresses of another origin, files beside it, a base, a jump and a paper size of its own, the three records hold not one request -; no script of it ran; and the print of the frame, and of nothing else of the page, is asked for once.

**The print dialog cannot be pressed by a test.** With the settings that are meant to print without asking - `--kiosk-printing` in Chrome 139, `print.always_print_silent` in Firefox 161 - a browser without a window returns from `print()` at once and writes nothing. A window was not opened: the owner was working at the computer. So the engine behind the dialog is asked through the driver, with the document the tool hands to the dialog, for US Legal paper on purpose:

| | Chromium (Chrome 139; Edge 159 and Brave 158 the same) | Firefox 161.0.1 |
| --- | --- | --- |
| A4, small margins | 595 x 841.9 points, 3 pages | 596 x 842 points, 3 pages |
| US Letter, turned, wide margins | 792 x 612 points, 4 pages | 792 x 612 points, 4 pages |
| The paper of the tool wins over the paper asked of the engine and over the document's own (A5) | yes | yes |
| Backgrounds, with the engine told to leave them out | printed when the tool says so, left out when it does not | printed when the tool says so, left out when it does not |
| The picture written into the document | printed | printed |
| Where a picture lay behind an address | the words that stand for it, with Chromium's small mark for a missing picture | the words that stand for it, and no picture but the one written into the document - or at most a mark of the browser's own |
| What a script would have written | absent | absent |

**Not verified**: what the dialog of each browser offers a person and what it then writes - its own choice of paper and margins, its "Headers and footers", which print the date and an address on every page unless they are switched off (the page says where). And the WebKit build for Windows has no way to ask its print engine at all.

## 7. Sign PDF

**The visible signature** is what Add signatures does. Without a certificate a task of Sign PDF is that work, in that module, and its result says: "This is an electronic signature (a visible mark). Add a certificate to also apply a cryptographic digital signature."

**The digital signature** is made by a module of its own (`local-engine/crates/sign`, built as `sign`, 1.51 MB, 0.46 MB compressed), fetched instead of the others by a task that brings a certificate. It holds the core, the tools that put something on pages, and the signing.

*The certificate file.* A PKCS#12 file (`.p12`, `.pfx`) is read on the device (`pkcs12.rs`, `protection.rs`, `der.rs`): protected the current way (AES-128, -192 or -256 with PBKDF2) or the older ways (Triple DES with three or two keys, RC2 with 40 or 128 bits), with a checksum by SHA-1 to SHA-512 or the newest kind (PBMAC1), under a password in any alphabet, an empty one or none, written with fixed lengths or with open ones as some programs write. The key: RSA of 2048 to 8192 bits, or an elliptic-curve key on P-256 or P-384. Every other case is an answer in words: not such a file, a wrong password, a password that is needed, a protection that is not read, no key in the file, no certificate for the key, and a key of another kind - Ed25519, Ed448, P-521, secp256k1, DSA - named as what it is.

*The signature.* A detached CMS signature over the whole file but the room kept for the signature itself, with SHA-256 (`cms.rs`): the content type, the digest, the time of the device, the algorithms, and the certificate that signed, bound into what is signed; the signer's certificate and those of its issuers that the file brings travel with it. It stands in a field of its own that shows nothing (`Signature1`, `Signature2`, ...), with the name, the reason and the place that were typed. "Certify: forbid any further changes" makes it the signature that certifies the document and allows no change after it.

*Two ways of writing it* (`lib.rs`, `update.rs`, `untouched.rs`):

| The task brings | What is written |
| --- | --- |
| a certificate, and nothing placed on the pages | **the file as it came, and the signature behind it**: an addition of a few kilobytes that leaves every byte before it as it was |
| a certificate, and something placed on the pages | the file written anew with what was placed, as Add signatures writes it; then read again, and the signature added behind it |
| a file the engine had to repair to read | written anew, then signed; the result says that it was repaired |

*Refused, each with its reason*, because the signature of somebody else is at stake:

- placing something on the pages of a file that is signed already: it would be written anew, and the earlier signature would be invalid. The answer says how to add a signature beside it - with the certificate alone;
- a file whose signer certified it and allowed no change;
- "Certify" on a file that is signed already: only the first signature of a document can certify it;
- a signed file that is protected in a way the engine can only read through a changed copy (below), where more than one place was changed.

*A file protected by MuPDF* carries its protection inside its trailer, where the library the engine reads with does not look; the engine reads such a file through a copy in which that trailer is changed. A signature added to that copy would not be an addition to the file that came. So the trailer gets its words back before the signature is added, and that is checked by preparing the restored file once more and comparing (`untouched.rs`). pyHanko itself cannot sign such a file.

*In a protected file* the words of the signature - name, reason, place - are encrypted as the file encrypts its strings, and the signature itself is not, as readers expect. The result opens with the password it had.

**Judged by programs that had no part in it** (`scripts/experiments/judge-signatures.py`, with the engine's native program): 36 kinds of job - thirteen kinds of certificate file; a mark placed or not; certified or not; files signed or certified by pyHanko before; files protected by qpdf, MuPDF, Ghostscript and LibreOffice; arranged for fast web view; with forms; of 600 pages; damaged.

| Judge | What it says | Verdict |
| --- | --- | --- |
| **pyHanko** (its own reader of PDF, the Python cryptography library) | the right number of signatures; the last one intact, valid, leading to the certificate of the sample, covering the entire file; certifying exactly where that was asked | 36 of 36 |
| **OpenSSL 4.1.0** (`cms -verify` over the bytes the signature names, at the time the signature names) | "Verification successful" - and for the certificate that expired in 2021 a refusal, which is the right answer | 36 of 36 |
| **qpdf** (through pikepdf) | the whole file read, and nothing wrong with its structure | 35 of 35 (it does not read page content packed with Brotli, which one sample has) |
| **MuPDF** | the file opens, and its signature field is signed | 36 of 36 |
| One byte changed in the part that was signed | pyHanko reports the signature as broken | 36 of 36 |
| The result begins with the bytes of the file that came | where nothing was placed and nothing had to be repaired | 31 of 31; the other five are the ones written anew |
| **The earlier signature**, after ours was added | intact, valid, covering its revision; what came after it is what a signature may be followed by | 4 of 4 |

The first run of this script found one verdict against a result, and it was not the signature: section 8.

In every browser of the verification, with a certificate made for the run - a name, a password and a file name that occur nowhere else: a wrong password is refused in words and the right one signs; pyHanko finds the signature sound, over the whole file, under the name of that certificate, and the result begins with the bytes of the file that came; a drawn signature with a certificate on P-256 gives a picture on the page and a certifying signature that says what was typed; on a file pyHanko had signed, a mark is refused and the certificate alone adds a second signature, after which the first is still sound; and without a certificate the result is a visible mark and says so.

**What a signature of this tool is not, and the page says each:**

- **It carries no time stamp of a time-stamping service.** That would be a request to another computer with a digest of the document. The time in it is the time of the device.
- **A reader shows the signer as "not verified"** unless the certificate leads to an issuer the reader trusts. That is the reader's decision and the certificate's, not the tool's.
- **An empty signature field a form brings is not filled**: the signature gets a field of its own.
- With a key on P-384 the checksum is SHA-256, as with every other key.

**Not done**: the other tools that write a file anew do not yet warn when the file carried a signature; only Sign PDF does. Linearize PDF says so in its questions and answers.

## 8. A fault of Repair PDF that the judges found

The script of section 7 signs a file that is cut short. qpdf found fault with the result: "page 12: ... ignoring non-stream in an array of streams". The signature was not the cause. Since step 2b, a reference to an object that a damaged file has lost is replaced by "nothing" (`clear_dangling`, `local-engine/crates/core/src/pdf.rs`); where the lost object was a piece of a page's content, the list of pieces then held a "nothing" among its streams. Repair PDF wrote that, and so did every tool that read such a file. MuPDF, pyHanko and PDF.js read such a list without a word, and until now no test had asked qpdf for its list of faults - the tests opened a result with it, which succeeds.

**Corrected**: a piece of page content that is gone leaves the list. Other lists keep their places, with "nothing" in them, because their entries have places. A unit test holds both.

**What changed by it**: of the 481 cases of the reference, two have other bytes - Repair PDF and Merge PDF of the file that is cut short, each five bytes shorter. The modules changed with the core: 299,008 bytes compressed (it was 298,771, of 300,000), the others in section 10.

**So that it is seen next time**: the tests of the engine now ask qpdf for every fault in a result, not only whether it opens (`open_checked`, `engine/tests/conftest.py`) - 347 tests with the Rust engine pass with that.

## 9. Memory and speed

Measured in Node with the modules as they are published (`tests/engine/measure-job.ts`); "memory" is what the WebAssembly memory of the module had grown to, which never shrinks.

| Task | File | Time | Memory | Estimate of the page |
| --- | --- | --- | --- | --- |
| Sign, a certificate alone | 64 MB | 0.9 s | 130.3 MB | 168.1 MB |
| Sign, a certificate alone | 128 MB | 2.1 s | 258.3 MB | 312.1 MB |
| Sign, a text placed and a certificate | 64 MB | 1.1 s | 198.4 MB | 232.1 MB |
| Sign, a certificate alone | a report of 3 pages | 0.13 to 0.27 s | 1.3 MB | |
| PDF to PowerPoint | 600 pages of text | 63 s | 21.9 MB, and a presentation of 60.8 MB held by the worker | 660 MB |
| PDF to PowerPoint | 4 photographs | 3.7 s | 58.0 MB | 111.6 MB |
| Linearize PDF | 64 MB | 1.3 s | qpdf's own, three and a half times the file as measured in step 3c | 248 MB |

A signature takes twice the file and little more: the file is held as it came, and once more with the signature behind it - the room for the signature is kept from the start, so that the file does not move when it grows (before that change the same task took 194 MB). With something placed on the pages it is three times. The estimates are 2.25 and 3.25 times the file and 24 MB (`src/engine/limits.ts`), and a test holds each measured task within its estimate.

The time of a signature is the reading of the file: the certificate file with a key of 2048, 3072 bits or on a curve is opened and the signature made in a fraction of the 0.13 to 0.27 seconds a small file takes, most of which is starting the module.

For a presentation the page assumes pages that pack badly - a photograph on every page -, as it does where Flatten PDF turns pages into pictures: 600 pages of text are estimated at eight times what they take. A device with a small limit is asked or refused earlier than it had to be; the other way round would end the page.

## 10. The module that signs: packages, licences, known faults

| Module | Compressed (Brotli) | Target | Before this step |
| --- | --- | --- | --- |
| core | 299,008 | 300,000 | 298,771 |
| edit | 358,368 | 360,000 | 358,383 |
| render | 1,590,762 | 1,600,000 | 1,590,380 |
| **sign** | **456,814** | 460,000 | new |
| images, fonts, brotli, saslprep | unchanged | | |

The three older modules changed by the correction of section 8 only; before it they were the same bytes as in step 4a.

**27 packages** come with the signing, all of the RustCrypto project or needed by it: `rsa` 0.10.0, `p256` and `p384` 0.14.0, `ecdsa` 0.17.0, `elliptic-curve` 0.14.3, `crypto-bigint` 0.7.11, `crypto-primes` 0.7.2, `primefield`, `primeorder`, `ff`, `group`, `wnaf`, `rfc6979`, `signature` 3.0.0, `sha1` 0.11.0, `hmac` 0.13.0, `pbkdf2` 0.13.0, `des` 0.9.0, `rc2` 0.9.0, `der`, `spki`, `sec1`, `base16ct`, `cmov`, `ctutils`, `zeroize` and `subtle`. All are under MIT or Apache 2.0, `subtle` under BSD-3-Clause. The modules a browser fetches hold 140 packages now; their names, versions and texts are in `public/engine/THIRD-PARTY-LICENSES.txt`.

**A gap that was found and closed**: the list of modules the licence check goes through (`scripts/engine-packages.mjs`) did not name the new module, so its packages were counted as belonging to the native test program only and their texts were not in the file that travels with the build. The check passed all the same. The module is named now; the file was written anew.

**Known faults** (`npm run check:advisories`, against osv.dev): nothing against any of the 27 in the versions used. Asked directly as well: `rsa` 0.10.0 has no entry - the entry known as the "Marvin attack" (RUSTSEC-2023-0071) is against the line 0.9, whose arithmetic 0.10 replaced. The nine findings of step 4a stand as accepted; all are in the Office module.

**What these packages are used for, and what not**: reading a key, and signing with it once, on the device of the person the key belongs to, with a fresh random number hiding the key in every RSA signature (blinding) and numbers derived from key and message for a curve (RFC 6979). RC2, Triple DES and SHA-1 are in the module to **open** old certificate files, not to make anything.

## 11. Tests

| Suite | Result |
| --- | --- |
| Type check, lint | clean |
| Tests of the local engine in Node (`npm run test:local`) | 647 of 647: 481 cases of the reference - 58 of Sign PDF, 18 of which must fail -, each compared with what the native engine makes of it, and tests of fast web view, slides, signing, the document for the print dialog, the estimates |
| Rust tests (`cargo test --workspace`) | 263 passed, 37 of them in the signing |
| Tests of the engines (`npm run test:engine`) | with the server's engine 323 passed and 24 skipped - those that hold only for the way the device signs; with the Rust engine 347 passed, 442 jobs of 304 tests run by the Rust engine, 42 of them signing jobs - among them the signatures of thirteen kinds of certificate judged by pyHanko |
| HTTP tests of the server (`npm run test:api`) | 131 of 131, in 32 groups |
| Browser test in Chrome at three screen sizes (`npm run test:ui`) | 108 of 108 checks |
| Licences, known faults, the committed modules and helpers | pass (section 10) |
| A fresh clone of the commit (`1e946b0`), installed and built with nothing but Node - no Rust toolchain, no Python environment | type check and lint clean; 647 of 647 tests; the engine files, the Office module and the helpers as they are recorded; the static build is the one that went through the browsers - 381 of its 677 files byte for byte, the others equal once the name of the build, the checksums of the inline scripts and one date are set aside; its server starts, serves the module that signs at its full length and answers "not found" for the three tools that left |
| The development server (`npm run dev`), with a one-off script | 33 checks: the pages, the engine files with the bytes of the manifest, and eight runs on the device - the four tools of this step among them, each fetching what it should; no warning or error in its log |

**Five browsers on one computer** (Windows 11 Pro 10.0.26300, Intel Core i5-12500H with 16 logical processors, 31.7 GB of memory, Node.js 22.14.0), each with a profile of its own, on the static build with the headers a host would send. `docs/verification/phase-4b/` holds the report of each.

| Browser | Steps | Checks of the engine page | Tools walked |
| --- | --- | --- | --- |
| Google Chrome 139.0.7258.139 | 38 of 38 | 718 passed, none failed; 21 more are for information | 65 runs through all 42 tools, every one as expected; no marker in any request, nothing to another origin |
| Microsoft Edge 159.0.4402.43 | 38 of 38 | 718 passed, none failed; 21 more are for information | 65 runs through all 42 tools, every one as expected; no marker in any request, nothing to another origin |
| Brave (Chromium 158.0.8127.108) | 38 of 38 | 718 passed, none failed; 21 more are for information | 65 runs through all 42 tools, every one as expected; no marker in any request, nothing to another origin |
| Mozilla Firefox 161.0.1, the portable copy for tests | 38 of 38 | 718 passed, none failed; 21 more are for information | 65 runs through all 42 tools, every one as expected; no marker in any request, nothing to another origin |
| WebKit 27.2, the Playwright build for Windows - **not Safari** | 37 of 38, and one that cannot be run in it: the test has no way to end the process of this browser's page from outside | 718 passed, none failed; 21 more are for information | 65 runs through all 42 tools, every one as expected; no marker in any request, nothing to another origin |

These are the runs of 7 December on the last build of the step, the one that holds both corrections of section 6; a run took ten minutes, in the WebKit build twelve. The report of Firefox lists seven errors of the page, and those of the three Chromium browsers six messages of the console, in this step as in the steps before: they are the refusals of the policy that the run provokes on purpose - a picture and a script from another origin, a script written into the page, and code made from text.

What a run does, beyond the earlier steps: the walk has 65 runs now, among them Linearize PDF, PDF to PowerPoint, HTML to PDF and four of Sign PDF; a task has to fetch the right one of **four** modules - the signing one for a certificate and for nothing else; the frame of HTML to PDF is tested from outside (section 6); and the control that shows the records see an upload is made with EPUB to PDF, the one tool left that uploads, with a book whose title, author and one line are markers.

**What the runs of the verification found, and what was done.** Four things - two in the page of HTML to PDF, two in the verification itself:

1. *The walk broke its own rule.* The run of Linearize PDF opened its page a second time, for the damaged file - and a page that is opened again fetches itself, after the files of the run were chosen, which the walk forbids (a step of every run: after the files are chosen a page fetches engine files, scripts of the build and nothing else). The run presses "Process another file" now, as a visitor would.
2. *Brave reports event handlers while it reads them* (section 6): the step "the walk causes no error in a page and no violation of the policy" failed in Brave alone, for the saved web page of HTML to PDF. The handlers are now taken out of the text before it is read.
3. *A run that did not end.* Once, in Chrome, with the computer busy with other work of its owner, the last step - the processes of the browser's pages are ended from outside, and the next page has to notice the task that ended with them - waited for a tab that never came back, two minutes for every question it asked, a hundred and twenty questions long. The run was ended by hand after fourteen minutes. Every question of that step has a deadline of its own now, and when the old tab does not answer, what the next page of the site finds is read in a new tab; the report says which it was. The step passed in every run since, in the old tab each time.
4. *A frame that kept an earlier document.* In the WebKit build the run of HTML to PDF failed, twice: after four choices in quick succession - paper, orientation, margins, backgrounds - the frame still showed the document of the third, half a minute later. The page had handed every new document to the same frame, and a browser that is given several in quick succession is not certain to show the last; what is printed is what the frame shows. It was never seen in Chromium or Firefox, and in the WebKit build only inside the long walk - not when that run was made alone, three times, nor at the end of the sixty runs before it, once. **Corrected in the page** (`src/components/tool/html-source.tsx`): every document gets a frame of its own, the frame says when it shows its document, and the button that opens the print dialog waits for that. The static build was made again, and all five browsers were run again on it.

**The markers**: 110 strings that occur nowhere else - the names of the files, lines of their text, their details, the passwords, what is typed, and now the file name of a certificate, its password, the name in it, the name of the earlier signer, and what is typed as signer, reason and place. Each is looked for as it is, in small letters, as hexadecimal, as Base64 and as two-byte characters in every address, header and body of every request. None was found in any browser.

**The copy of Firefox** kept for tests wrote its folders into the profile of the user again in every run. They were deleted after each run, as on 6 December (`AppData\Roaming\Mozilla`, `AppData\Local\Mozilla`, the folder for updates under `C:\ProgramData`, the keys under `HKCU\Software\Mozilla`).

## 12. What is left

1. **Step 4c**: EPUB to PDF, by one of the two routes of the plan or held back. With it the control of the verification needs a new subject: no tool will upload any more.
2. **The print dialog of each browser, used by a person**; and Safari, phones and a real host, as before.
3. **Adobe Acrobat's verdict** on a signature, when there is one to ask.
4. **A warning in the other tools** when a file that is written anew carried a signature.
5. **Excel to PDF** prints the zeros a sheet hides; its page says so since this step (`docs/08-local-processing-plan.md`, section 10, O4).
6. The server, its engine and their packages - `pdf2docx` first - leave in phase 5.
