package excel

import (
	"strings"
	"unicode"
)

const (
	unknownLanguage = "Language could not be determined; check the Language field."
	mixedLanguage   = "Mixed scripts; check the Language field."
)

func DetectLanguage(q Question) (code, review string) {
	if strings.ContainsFunc(q.Stem, unicode.IsLetter) {
		return detectTextLanguage(q.Stem)
	}
	if q.ModelAnswer != "" {
		return detectTextLanguage(q.ModelAnswer)
	}
	var candidate string
	matches := 0
	for _, option := range q.Options {
		if !strings.ContainsFunc(option.Text, unicode.IsLetter) {
			continue
		}
		code, review := detectTextLanguage(option.Text)
		if review != "" {
			return code, review
		}
		if candidate != "" && candidate != code {
			return "und", mixedLanguage
		}
		candidate = code
		matches++
	}
	if matches >= 2 {
		return candidate, ""
	}
	return "und", unknownLanguage
}

func detectTextLanguage(stem string) (code, review string) {
	regional := ""
	latin := false
	for _, r := range stem {
		if !unicode.IsLetter(r) {
			continue
		}
		var next string
		switch {
		case unicode.Is(unicode.Latin, r):
			latin = true
			continue
		case unicode.Is(unicode.Kannada, r):
			next = "kn"
		case unicode.Is(unicode.Tamil, r):
			next = "ta"
		case unicode.Is(unicode.Telugu, r):
			next = "te"
		case unicode.Is(unicode.Malayalam, r):
			next = "ml"
		case unicode.Is(unicode.Bengali, r):
			next = "bengali"
		case unicode.Is(unicode.Devanagari, r):
			next = "devanagari"
		case unicode.Is(unicode.Arabic, r):
			next = "arabic"
		default:
			next = "unsupported"
		}
		if regional != "" && regional != next {
			return "und", mixedLanguage
		}
		regional = next
	}
	words := strings.FieldsFunc(stem, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsMark(r) })
	if latin && regional != "" {
		for _, word := range words {
			if strings.ContainsFunc(word, func(r rune) bool { return unicode.Is(unicode.Latin, r) }) && !isAcronym(word) {
				return "und", mixedLanguage
			}
		}
	}
	switch regional {
	case "kn", "ta", "te", "ml":
		return regional, ""
	case "bengali":
		if !strings.ContainsAny(stem, "\u09f0\u09f1") {
			for _, word := range words {
				switch word {
				case "কী", "কোন", "কোথায়", "কেন", "কীভাবে", "করো", "হয়", "লিখুন", "বলুন":
					return "bn", ""
				}
			}
		}
	case "devanagari":
		hindi, marathi := false, false
		for _, word := range words {
			switch word {
			case "क्या", "कौन", "कहाँ", "कहां", "क्यों", "कैसे", "किसने", "किसका", "है", "हैं", "बताइए", "लिखिए", "कीजिए":
				hindi = true
			case "काय", "कोण", "कोठे", "कुठे", "कसे", "कसा", "कशी", "आहे", "आहेत", "सांगा", "लिहा", "कोणत्या", "म्हणजे":
				marathi = true
			}
		}
		if hindi && !marathi {
			return "hi", ""
		}
		if marathi && !hindi {
			return "mr", ""
		}
	case "arabic":
		for _, word := range words {
			switch word {
			case "کیا", "کون", "کہاں", "کیوں", "کیسے", "ہیں", "بتائیں", "لکھیں", "کیجیے", "ہے":
				return "ur", ""
			}
		}
	case "":
		if latin && len(words) >= 2 {
			switch strings.ToLower(words[0]) {
			case "what", "which", "who", "where", "when", "why", "how", "explain", "describe", "name", "identify", "define",
				"calculate", "compare", "choose", "list", "state", "write", "show", "solve", "evaluate", "find":
				return "en", ""
			}
			matches := map[string]bool{}
			for _, word := range words {
				word = strings.ToLower(word)
				switch word {
				case "the", "is", "are", "was", "were", "does", "of", "from", "between", "with", "and", "given", "following":
					matches[word] = true
				}
			}
			if len(matches) >= 2 {
				return "en", ""
			}
		}
	}
	return "und", unknownLanguage
}

func isAcronym(word string) bool {
	switch word {
	case "IT", "IS", "ARE", "OF", "THE", "WHAT", "WHEN", "WHICH", "WHO", "WHERE", "WHY", "HOW", "IN", "AND":
		return false
	}
	if len(word) < 2 || len(word) > 6 {
		return false
	}
	for _, r := range word {
		if r < 'A' || r > 'Z' {
			return false
		}
	}
	return true
}
