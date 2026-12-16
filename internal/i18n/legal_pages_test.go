package i18n

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// legalPages are the Terms, Privacy, Data deletion and Affiliate disclosure
// pages. Their text lives only in the locale files, so a missing key shows the
// raw key to visitors in that language.
var legalPages = []string{
	"privacy-policy.html",
	"terms-of-service.html",
	"data-deletion.html",
	"affiliate-disclosure.html",
}

var templateKey = regexp.MustCompile(`\.I18n\.TH? "([^"]+)"`)

func readPage(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "templates", "pages", name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	return string(data)
}

func TestLegalPageKeysExistInEveryLanguage(t *testing.T) {
	bundle := Load()
	for _, page := range legalPages {
		for _, m := range templateKey.FindAllStringSubmatch(readPage(t, page), -1) {
			key := m[1]
			for _, lang := range Supported() {
				if _, ok := bundle.locales[lang][key]; !ok {
					t.Errorf("%s uses %q, missing from %s.json", page, key, lang)
				}
			}
		}
	}
}

// Each section of the privacy policy must show its own text: the Data
// Retention section once printed the Data Security text instead.
func TestPrivacyPolicySectionsShowTheirOwnText(t *testing.T) {
	page := readPage(t, "privacy-policy.html")
	seen := map[string]int{}
	for _, m := range templateKey.FindAllStringSubmatch(page, -1) {
		seen[m[1]]++
	}
	for key, n := range seen {
		if key == "policy.lastUpdated" || key == "policy.privacyTitle" {
			continue
		}
		if n > 1 {
			t.Errorf("privacy policy prints %q %d times; each section needs its own text", key, n)
		}
	}
	retention := regexp.MustCompile(`(?s)"policy\.retention"\}\}</h2>\s*<p>\{\{\.I18n\.TH? "([^"]+)"`).FindStringSubmatch(page)
	if retention == nil || retention[1] != "policy.retentionDesc" {
		t.Errorf("Data Retention section must print policy.retentionDesc, got %v", retention)
	}
}

// Section numbers on the legal pages must not repeat (the privacy policy
// once had two sections numbered 2.6).
func TestLegalPageSectionNumbersAreUnique(t *testing.T) {
	heading := regexp.MustCompile(`<h[23]>(\d+(?:\.\d+)?)\.? `)
	for _, page := range []string{"privacy-policy.html", "terms-of-service.html"} {
		seen := map[string]bool{}
		for _, m := range heading.FindAllStringSubmatch(readPage(t, page), -1) {
			if seen[m[1]] {
				t.Errorf("%s has more than one section numbered %s", page, m[1])
			}
			seen[m[1]] = true
		}
	}
}
