# Mediabunny 1.66.5

Unmodified browser module and standalone worker from the published npm archive.

- Source commit: [52ca015](https://github.com/Vanilagy/mediabunny/tree/52ca0157194bad6ae3f2a4238cf7cffaa7b8449a).
- Archive: [mediabunny-1.66.5.tgz](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.5.tgz).
- npm integrity: `sha512-g2H+TdA0cKszM4ZKae9JszxWKLUpmte1Je/F9TY5Et0uO9a6k82V7HGrI3X9RT6ILFOK3Vi2nB9SjifWn5yyPw==`.
- Archive paths: `package/dist/bundles/mediabunny.min.mjs`, `package/dist/bundles/mediabunny.worker.js`, and `package/LICENSE` (installed as `MEDIABUNNY-LICENSE.txt`).
- License: Mozilla Public License 2.0, reproduced in this directory.

# spider-crawler

`spider-engine.js` adapts the spider animation from Lucas Moreau’s [spider-crawler](https://github.com/lulu38m/spider-crawler). The bundled [MIT license](SPIDER-CRAWLER-LICENSE.txt) reproduces the [upstream notice](https://github.com/lulu38m/spider-crawler/blob/6db03ee0b679964d1d6312efa85e41578c3e4e8a/LICENSE).

# Mandarin pronunciations

The 20,902 readings in `pinyin-data.js` can be reproduced with ICU 78.3. Apply the `Han-Latin` transliterator to each code point from U+4E00 to U+9FA5 independently, normalize the output to NFD, and keep the lowercase ASCII letters. See the [Unicode license](UNICODE-LICENSE.txt) and the [ICU source](https://github.com/unicode-org/icu/tree/release-78.3).
