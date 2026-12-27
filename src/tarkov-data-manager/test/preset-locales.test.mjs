import assert from 'node:assert/strict';
import test from 'node:test';

import { presetLocales } from '../modules/preset-locales.mjs';
import TranslationHelper from '../modules/translation-helper.mjs';

test('creating a preset keeps component display names out of the saved translations', async () => {
    const helper = new TranslationHelper({
        locales: {
            en: { 'base Name': 'Rifle', 'part Name': 'Grip' },
            de: { 'base Name': 'Gewehr', 'part Name': 'Griff' },
        },
    });
    // processGamePreset resolves these for containsItems before saving its locale.
    helper.getTranslation('base Name');
    helper.getTranslation('part Name');
    helper.addTranslation('preset Name', lang => lang['base Name'] + ' Custom');
    helper.addTranslation('preset ShortName', () => 'Custom');

    const locale = await helper.fillTranslations();
    assert.equal(locale.en['part Name'], 'Grip');
    assert.deepEqual(presetLocales(locale, ['preset']), {
        en: { 'preset Name': 'Rifle Custom', 'preset ShortName': 'Custom' },
        de: { 'preset Name': 'Gewehr Custom' },
    });
});

test('legacy preset rows cannot shadow registered item translations before fill', async () => {
    const locales = {
        en: { 'part Name': 'Vertical grip', 'part ShortName': 'VG' },
        de: { 'part Name': 'Vertikaler Griff', 'part ShortName': 'VG' },
    };
    const helper = new TranslationHelper({ locales });
    helper.addTranslation('part Name');
    helper.addTranslation('part ShortName');
    const stored = {
        en: { 'part Name': 'Grip', 'part ShortName': 'G', 'preset Name': 'Custom rifle' },
        de: { 'part Name': 'Griff', 'preset Name': 'Eigenes Gewehr' },
    };
    helper.mergeTranslations(presetLocales(stored, ['preset']));
    const result = await helper.fillTranslations();
    assert.equal(result.en['part Name'], 'Vertical grip');
    assert.equal(result.en['part ShortName'], 'VG');
    assert.equal(result.de['part Name'], 'Vertikaler Griff');
    assert.equal(result.en['preset Name'], 'Custom rifle');
    assert.equal(result.de['preset Name'], 'Eigenes Gewehr');
});

test('bulk refresh keeps only active preset keys and skips empty locale inserts', () => {
    const locales = {
        en: {
            'custom Name': 'Custom',
            'custom Description': 'Not a preset label',
            'custom2 Name': 'Disabled',
            'default ShortName': 'Standard',
        },
        de: { 'custom Name': '', 'custom2 Name': 'Deaktiviert' },
    };
    assert.deepEqual(presetLocales(locales, ['custom', 'default']), {
        en: { 'custom Name': 'Custom', 'default ShortName': 'Standard' },
    });
    assert.deepEqual(presetLocales(locales, []), {});
});
