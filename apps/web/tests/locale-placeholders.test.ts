import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en } from '../src/locales/en';
import { nb } from '../src/locales/nb';

const placeholders = (translation: string): string[] =>
  [...new Set(Array.from(translation.matchAll(/\{([^{}]+)\}/g), (match) => match[1]))].sort();

test('English and Norwegian translations are non-empty and use matching placeholders', () => {
  const placeholderMismatches: string[] = [];
  const emptyTranslations: string[] = [];

  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    const english = en[key];
    const norwegian = nb[key];

    if (!english.trim() || !norwegian.trim()) {
      emptyTranslations.push(key);
    }

    const englishPlaceholders = placeholders(english);
    const norwegianPlaceholders = placeholders(norwegian);
    if (JSON.stringify(englishPlaceholders) !== JSON.stringify(norwegianPlaceholders)) {
      placeholderMismatches.push(
        `${key}: en=${JSON.stringify(englishPlaceholders)}, nb=${JSON.stringify(norwegianPlaceholders)}`,
      );
    }
  }

  assert.deepEqual(emptyTranslations, [], `Translations must not be empty or whitespace-only: ${emptyTranslations.join(', ')}`);
  assert.deepEqual(placeholderMismatches, [], `Placeholder mismatches:\n${placeholderMismatches.join('\n')}`);
});
