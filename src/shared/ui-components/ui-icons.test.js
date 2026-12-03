import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveToastIconHtml,
  resolveToastTone,
  getEmptyStateIconSvg,
  getPullIndicatorIconSvg
} from './ui-icons.js';

describe('ui-icons SVG registry', () => {
  it('maps semantic keys and legacy emojis to uniform 1.75px SVG icons with theme contrast', () => {
    for (const token of ['info', '⚠️', '❌', '✅', '🗑️', '☁️', '⚙️', '✏️', '🖐️']) {
      const html = resolveToastIconHtml(token);
      assert.ok(html.includes('<svg '), `expected <svg> for ${token}`);
      assert.ok(html.includes('stroke-width="1.75"'));
    }

    assert.match(resolveToastIconHtml('info'), /text-sky-600\s+dark:text-sky-400/);
    assert.match(resolveToastIconHtml('⚠️'), /text-amber-600\s+dark:text-amber-400/);
    assert.match(resolveToastIconHtml('❌'), /text-rose-600\s+dark:text-rose-400/);
    assert.match(resolveToastIconHtml('💾'), /text-emerald-600\s+dark:text-emerald-400/);
  });

  it('preserves mathematical and Greek symbol glyphs cleanly', () => {
    const math = resolveToastIconHtml('∑');
    assert.ok(math.includes('∑'));
    assert.ok(math.includes('text-indigo-600 dark:text-indigo-400'));
    assert.ok(!math.includes('<svg'));

    const greek = resolveToastIconHtml('α');
    assert.ok(greek.includes('α'));
  });

  it('classifies semantic toast tones predictably', () => {
    assert.equal(resolveToastTone('❌'), 'error');
    assert.equal(resolveToastTone('⚠️'), 'warning');
    assert.equal(resolveToastTone('🔒'), 'warning');
    assert.equal(resolveToastTone('✅'), 'success');
    assert.equal(resolveToastTone('💾'), 'success');
    assert.equal(resolveToastTone('info'), 'info');
    assert.equal(resolveToastTone('☁️'), 'info');
    assert.equal(resolveToastTone('📋'), 'neutral');
    assert.equal(resolveToastTone('∑'), 'neutral');
  });

  it('provides SVG icons for library empty states and pull indicator', () => {
    for (const kind of ['search', 'star', 'folder', 'warning', 'notebook']) {
      const svg = getEmptyStateIconSvg(kind);
      assert.ok(svg.includes('<svg '));
    }
    assert.ok(getPullIndicatorIconSvg(false).includes('<svg '));
    assert.ok(getPullIndicatorIconSvg(true).includes('<svg '));
  });
});
