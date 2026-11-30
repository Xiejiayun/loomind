# PDF fonts

Noto Sans SC Regular (400) and Bold (700) are static TrueType instances of
[Noto Sans SC VF](https://github.com/googlefonts/noto-cjk/blob/main/Sans/Variable/TTF/Subset/NotoSansSC-VF.ttf),
licensed under the SIL Open Font License 1.1 (see `OFL.txt`). Copyright
2014–2021 Adobe, with Reserved Font Name “Source”.

The static faces retain the upstream character coverage. jsPDF requires TrueType
outlines rather than the CFF outlines in the Noto CJK OTF distribution.
Generate each face with FontTools `fontTools.varLib.instancer.instantiateVariableFont`
using `{"wght": 400}` or `{"wght": 700}` with `updateFontNames=True` and save as TTF.

The editor build copies this directory to `dist/fonts`. Consumer bundlers resolve
the relative `new URL` references in `canvas/pdf-fonts.js`; no external font CDN
or host font configuration is required. Faces are fetched on demand for PDF
exports containing Unicode text and jsPDF embeds only the glyphs used.
