// Embedded offline banking-grade fonts for PDF & in-app preview rendering:
// - IBM Plex Sans Arabic (Arabic glyphs: 400, 600, 700)
// - IBM Plex Sans (Latin, Turkish Ş Ğ İ Ç Ö Ü, tabular numerals, and ₺: 400, 600, 700)
// Inlined as base64 data URIs via Vite ?inline so headless Edge PDF export works 100% offline.

import ar400 from "@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2?inline";
import ar600 from "@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-600-normal.woff2?inline";
import ar700 from "@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-700-normal.woff2?inline";

import lat400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?inline";
import lat600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2?inline";
import lat700 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-normal.woff2?inline";

import latExt400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-400-normal.woff2?inline";
import latExt600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-600-normal.woff2?inline";
import latExt700 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-700-normal.woff2?inline";

const ARABIC_RANGE =
  "U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF";
const LATIN_RANGE =
  "U+0020-007E, U+00A0-00FF, U+0131, U+0152-0153, U+2013-2014, U+2018-201E, U+2022, U+2026, U+20AC, U+2212";
const LATIN_EXT_RANGE =
  "U+0100-024F, U+1E00-1EFF, U+20A0-20CF";

export const EMBEDDED_PDF_FONTS_CSS = `
@font-face {
  font-family: 'IBM Plex Sans Arabic';
  font-style: normal;
  font-weight: 400;
  font-display: block;
  src: url('${ar400}') format('woff2');
  unicode-range: ${ARABIC_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans Arabic';
  font-style: normal;
  font-weight: 600;
  font-display: block;
  src: url('${ar600}') format('woff2');
  unicode-range: ${ARABIC_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans Arabic';
  font-style: normal;
  font-weight: 700;
  font-display: block;
  src: url('${ar700}') format('woff2');
  unicode-range: ${ARABIC_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans';
  font-style: normal;
  font-weight: 400;
  font-display: block;
  src: url('${lat400}') format('woff2');
  unicode-range: ${LATIN_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans';
  font-style: normal;
  font-weight: 600;
  font-display: block;
  src: url('${lat600}') format('woff2');
  unicode-range: ${LATIN_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans';
  font-style: normal;
  font-weight: 700;
  font-display: block;
  src: url('${lat700}') format('woff2');
  unicode-range: ${LATIN_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans';
  font-style: normal;
  font-weight: 400;
  font-display: block;
  src: url('${latExt400}') format('woff2');
  unicode-range: ${LATIN_EXT_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans';
  font-style: normal;
  font-weight: 600;
  font-display: block;
  src: url('${latExt600}') format('woff2');
  unicode-range: ${LATIN_EXT_RANGE};
}
@font-face {
  font-family: 'IBM Plex Sans';
  font-style: normal;
  font-weight: 700;
  font-display: block;
  src: url('${latExt700}') format('woff2');
  unicode-range: ${LATIN_EXT_RANGE};
}
`;
