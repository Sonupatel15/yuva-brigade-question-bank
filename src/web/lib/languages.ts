export const languageOptions = [
  { value: "en", label: "English" },
  { value: "kn", label: "Kannada" },
  { value: "hi", label: "Hindi" },
  { value: "ta", label: "Tamil" },
  { value: "te", label: "Telugu" },
  { value: "ml", label: "Malayalam" },
  { value: "mr", label: "Marathi" },
  { value: "bn", label: "Bengali" },
  { value: "ur", label: "Urdu" },
  { value: "und", label: "Unspecified" },
];

const scripts = [
  { name: "Kannada", chars: "\\u0C80-\\u0CFF" },
  { name: "Devanagari", chars: "\\u0900-\\u097F\\uA8E0-\\uA8FF" },
  { name: "Tamil", chars: "\\u0B80-\\u0BFF" },
  { name: "Telugu", chars: "\\u0C00-\\u0C7F" },
  { name: "Malayalam", chars: "\\u0D00-\\u0D7F" },
  { name: "Bengali", chars: "\\u0980-\\u09FF" },
  { name: "Arabic", chars: "\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF" },
] as const;

export type RegionalScript = typeof scripts[number]["name"];
const scriptRun = new RegExp(scripts.map(({ chars }) => `[${chars}][${chars}\\u200C\\u200D]*`).join("|"), "gu");
const scriptTests = scripts.map(({ name, chars }) => ({ name, test: new RegExp(`[${chars}]`, "u") }));

export function scriptRuns(value: string): { text: string; script?: RegionalScript }[] {
  const runs: { text: string; script?: RegionalScript }[] = [];
  let end = 0;
  for (const match of value.matchAll(scriptRun)) {
    if (match.index > end) runs.push({ text: value.slice(end, match.index) });
    runs.push({ text: match[0], script: scriptTests.find(({ test }) => test.test(match[0]))?.name });
    end = match.index + match[0].length;
  }
  if (end < value.length || runs.length === 0) runs.push({ text: value.slice(end) });
  return runs;
}
