# Planning checks of 2 December 2026

Raw results behind two statements of `docs/09-phase-2-plan.md` (sections 2.2 and 4.3). They were made while the plan of phase 2 was revised, before any code of the local engine existed. They are not results of the engine.

## 1. What browsers report about the device

Computer: Intel Core i5-12500H, 12 cores, 16 logical processors, 31.7 GB of memory, Windows 11 (10.0.26340), Node 22.14.

Method: a one-line HTML page was served from the computer and opened in each installed Chromium browser, headless, driven by puppeteer-core; once as `http://localhost:<port>/` (a secure context) and once through the computer's network address over plain HTTP (not a secure context). The values were read with `page.evaluate`.

| Browser | Opened as | Secure context | `deviceMemory` | `hardwareConcurrency` | `crypto.subtle` | `navigator.storage.estimate` | JS heap limit |
| --- | --- | --- | ---: | ---: | --- | --- | ---: |
| Chrome 139.0.7258.139 | localhost | yes | 8 | 16 | yes | yes | 4096 MB |
| Chrome 139.0.7258.139 | network address, HTTP | no | not reported | 16 | no | no | 4096 MB |
| Edge 159.0.4402.13 | localhost | yes | 32 | 16 | yes | yes | 4192 MB |
| Edge 159.0.4402.13 | network address, HTTP | no | not reported | 16 | no | no | 4192 MB |
| Brave 158.1.100.59 (Chromium 158.0.8127.92) | localhost | yes | 32 | 8 | yes | yes | 4192 MB |
| Brave 158.1.100.59 (Chromium 158.0.8127.92) | network address, HTTP | no | not reported | 16 | no | no | 4192 MB |

In every case `crossOriginIsolated` was false and `SharedArrayBuffer` was not available, as expected without the isolation headers.

What follows from it:

- `navigator.deviceMemory` is clamped differently by different browser versions: the same 31.7 GB computer is 8 in one and 32 in the other two.
- `navigator.hardwareConcurrency` is not reliable either: Brave reported 8 of 16 on one address and 16 on the other.
- A page reached over plain HTTP by a network address has neither `deviceMemory` nor the browser's own cryptography. A phone test over such an address would not test what a visitor of the HTTPS site gets.

Not covered: Firefox, Safari, and every phone.

## 2. Existing engine tests that use only the 16 tools of phase 2

Method: the test files in `engine/tests` were parsed, and the tool names called by each test function were collected; the 331 collected test cases (`pytest --collect-only`) were then classified, a parametrised case by the tool in its name.

| Group | Test cases |
| --- | ---: |
| Use only tools of phase 2 | 127 |
| Use a tool of phase 2 together with a tool of a later phase | 42 |
| Name no tool (protocol and helpers) | 5 |
| Use only tools of later phases | 157 |
| Total | 331 |

The 127 by file: `test_organize.py` 41, `test_cli_and_robustness.py` 55, `test_security.py` 15, `test_batches.py` 8, `test_to_pdf.py` 6, `test_optimize.py` 2. One of them, the automatic crop test, belongs to phase 3, which leaves 126 for phase 2.

This is a static count. A test that reaches a tool through a helper could be classified wrongly, so the list is pinned with a marker in the test suite when step 2b of phase 2 starts.
