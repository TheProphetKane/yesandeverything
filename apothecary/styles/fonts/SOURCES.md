# Font sources

The three label faces ship with the site, so a visit sends nothing to a font host. Each file is the Google Fonts web subset of the face, downloaded 2026-12-21 and stored unchanged. All three are under the SIL Open Font License 1.1, which allows bundling and redistribution with the licence kept beside the files. The licence texts are the copies in the Google Fonts repository (github.com/google/fonts, `ofl/<family>/OFL.txt`).

| File | Face | Weights | Characters | Licence |
|---|---|---|---|---|
| `cinzel-normal-latin.woff2` | Cinzel | 400 to 900, one variable file | Latin | `OFL-cinzel.txt`, Copyright 2020 The Cinzel Project Authors |
| `cinzel-normal-latin-ext.woff2` | Cinzel | 400 to 900, one variable file | Latin extended | `OFL-cinzel.txt` |
| `cinzel-decorative-400-latin.woff2` | Cinzel Decorative | 400 | Latin | `OFL-cinzeldecorative.txt`, Copyright (c) 2012 Natanael Gama, Reserved Font Name Cinzel |
| `cinzel-decorative-400-latin-ext.woff2` | Cinzel Decorative | 400 | Latin extended | `OFL-cinzeldecorative.txt` |
| `cinzel-decorative-700-latin.woff2` | Cinzel Decorative | 700 | Latin | `OFL-cinzeldecorative.txt` |
| `cinzel-decorative-700-latin-ext.woff2` | Cinzel Decorative | 700 | Latin extended | `OFL-cinzeldecorative.txt` |
| `cinzel-decorative-900-latin.woff2` | Cinzel Decorative | 900 | Latin | `OFL-cinzeldecorative.txt` |
| `cinzel-decorative-900-latin-ext.woff2` | Cinzel Decorative | 900 | Latin extended | `OFL-cinzeldecorative.txt` |
| `im-fell-english-italic-400-latin.woff2` | IM Fell English | 400 italic | Latin | `OFL-imfellenglish.txt`, Copyright (c) 2010 Igino Marini |

The `@font-face` rules that load them sit at the top of `styles/base.css`, with the same character ranges the subsets were cut to. A new face or weight goes in here and there together, under a licence that allows redistribution.
