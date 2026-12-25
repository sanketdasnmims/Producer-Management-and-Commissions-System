# ADR-008: Photos and scans are read inside the server

**Decision.** The words in a photo or a scan are read by Tesseract (`tesseract.js`), and those in a PDF by PDF.js (`pdfjs-dist`), inside the API. The letters Tesseract needs come from an npm package, so nothing is downloaded while the app runs. PDF.js replaces the PDF reader written for this project.

**Why.** W-9s and voided checks hold tax and bank numbers. Reading them here means no file leaves the carrier's server and no account is needed, in the demo or live. A language model can still be connected. It then looks at the photo itself, and the same rules check its answer.

A photo is made upright, its shadows are evened out and the ruled lines of the form are removed before it is read. Each picture is read twice. A value that both readings agree on is offered as read. Any other is marked for a second look. A person confirms every value either way.

**Cost.** About 130 MB of packages, up to about 200 MB of memory for a minute after a photo, and one to five seconds for each page. One picture is read at a time. Handwriting, languages other than English and the special digits at the foot of a real check are not proven. A routing number that does not add up is never offered.
