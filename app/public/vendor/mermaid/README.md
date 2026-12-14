# Mermaid (vendored)

Mermaid 12.4.1, MIT (see LICENSE), from the npm package `mermaid@12.4.1`: `dist/mermaid.min.js` copied unchanged.
Only `diagram.html` loads it, and only when a page has a ```mermaid block, so other pages never fetch it.
`test/diagram.test.mjs` checks the file against the SHA-256 below.

To update: `npm pack mermaid@<version>`, copy `package/dist/mermaid.min.js` and `package/LICENSE` here, and change the version
and the hash in this file and in the test.

sha256 9b5293fd4b93ee841010d1089147c585d2a29a7f9605070d2a0d8d3c32f90820
