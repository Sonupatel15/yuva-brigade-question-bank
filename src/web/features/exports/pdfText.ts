// Shared pdfmake text helper: splits regional scripts into runs and registers the Noto font each run needs.
import type { ContentText, TFontDictionary } from "pdfmake/interfaces";
import kannadaRegular from "@fontsource/noto-sans-kannada/files/noto-sans-kannada-kannada-400-normal.woff?url";
import kannadaBold from "@fontsource/noto-sans-kannada/files/noto-sans-kannada-kannada-700-normal.woff?url";
import devanagariRegular from "@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff?url";
import devanagariBold from "@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-700-normal.woff?url";
import tamilRegular from "@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-400-normal.woff?url";
import tamilBold from "@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-700-normal.woff?url";
import teluguRegular from "@fontsource/noto-sans-telugu/files/noto-sans-telugu-telugu-400-normal.woff?url";
import teluguBold from "@fontsource/noto-sans-telugu/files/noto-sans-telugu-telugu-700-normal.woff?url";
import malayalamRegular from "@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-400-normal.woff?url";
import malayalamBold from "@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-700-normal.woff?url";
import bengaliRegular from "@fontsource/noto-sans-bengali/files/noto-sans-bengali-bengali-400-normal.woff?url";
import bengaliBold from "@fontsource/noto-sans-bengali/files/noto-sans-bengali-bengali-700-normal.woff?url";
import arabicRegular from "@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-400-normal.woff?url";
import arabicBold from "@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-700-normal.woff?url";
import { scriptRuns, type RegionalScript } from "../../lib/languages";

const fontUrls: Record<RegionalScript, readonly [string, string]> = {
  Kannada: [kannadaRegular, kannadaBold],
  Devanagari: [devanagariRegular, devanagariBold],
  Tamil: [tamilRegular, tamilBold],
  Telugu: [teluguRegular, teluguBold],
  Malayalam: [malayalamRegular, malayalamBold],
  Bengali: [bengaliRegular, bengaliBold],
  Arabic: [arabicRegular, arabicBold],
};

/** Returns a text builder that adds any regional font it uses to `fonts`. Pass the same dictionary to pdfMake.setFonts. */
export function scriptText(fonts: TFontDictionary): (value: string, style?: Omit<ContentText, "text">) => ContentText {
  return (value, style = {}) => ({
    ...style,
    text: scriptRuns(value).map(({ text, script }) => {
      if (!script) return text;
      if (!fonts[script]) {
        const [normal, bold] = fontUrls[script].map((url) => new URL(url, window.location.origin).href);
        fonts[script] = { normal, bold, italics: normal, bolditalics: bold };
      }
      return { text, font: script };
    }),
  });
}
