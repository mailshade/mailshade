# Vendored Ajv schema compiler

`ajv2020.bundle.mjs` is a mechanically bundled ESM build of Ajv 8.17.1's
Draft 2020-12 entry point. It exists so the sealed self-test can strict-compile
and exercise every published schema without a network install. The source npm
tarball is identified by integrity
`sha512-B/gBuNg5SiMTrPkC+A2+cW0RszwxYmn6VYxB/inlBStS5nx6xHIt/ehKRhIMhqusl7a8LjQoZnjCs5vhwxOQ1g==`;
the bundle was produced with esbuild 0.25.10. Ajv's MIT license is retained in
`LICENSE`.
