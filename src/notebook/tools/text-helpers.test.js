import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BOX_WIDTH,
  MIN_BOX_WIDTH,
  generateTextBoxId,
  normalizeTextBox,
  normalizeTextBoxes
} from './text-helpers.js';

test('generateTextBoxId generates unique prefixed IDs', () => {
  const a = generateTextBoxId();
  const b = generateTextBoxId();
  assert.ok(a.startsWith('tb_'));
  assert.ok(b.startsWith('tb_'));
  assert.notEqual(a, b);
});

test('normalizeTextBox returns null for invalid inputs', () => {
  assert.equal(normalizeTextBox(null), null);
  assert.equal(normalizeTextBox(undefined), null);
  assert.equal(normalizeTextBox('bad'), null);
});

test('normalizeTextBox applies defaults and clamps fields cleanly', () => {
  const box = normalizeTextBox({
    id: 'tb_custom',
    x: 100,
    y: 120,
    width: 10,
    height: 4,
    fontSize: 200,
    fontFamily: 'unknown',
    align: 'justify',
    bold: 1,
    italic: 0,
    color: '',
    text: 'Ciao'
  });

  assert.equal(box.id, 'tb_custom');
  assert.equal(box.x, 100);
  assert.equal(box.y, 120);
  assert.equal(box.width, MIN_BOX_WIDTH);
  assert.equal(box.height, 24);
  assert.equal(box.fontSize, 72);
  assert.equal(box.fontFamily, 'sans');
  assert.equal(box.align, 'left');
  assert.equal(box.bold, true);
  assert.equal(box.italic, false);
  assert.equal(box.color, '#000000');
  assert.equal(box.text, 'Ciao');

  const defaults = normalizeTextBox({});
  assert.ok(defaults.id.startsWith('tb_'));
  assert.equal(defaults.width, DEFAULT_BOX_WIDTH);
  assert.equal(defaults.fontSize, 18);
  assert.equal(defaults.x, 40);
  assert.equal(defaults.y, 60);
});

test('normalizeTextBoxes filters invalid entries and preserves valid font/alignment', () => {
  const result = normalizeTextBoxes([
    null,
    { id: 't1', text: 'Note', fontFamily: 'mono', align: 'center', fontSize: 16, color: '#ef4444' },
    'invalid'
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 't1');
  assert.equal(result[0].fontFamily, 'mono');
  assert.equal(result[0].align, 'center');
  assert.equal(result[0].color, '#ef4444');
  assert.equal(result[0].angle, 0);
  assert.deepEqual(normalizeTextBoxes(null), []);
});

test('normalizeTextBox normalizes finite rotation angles and ignores invalid values', () => {
  const rot = normalizeTextBox({ id: 'r1', angle: Math.PI / 2 });
  assert.ok(Math.abs(rot.angle - Math.PI / 2) < 1e-6);

  const wrapped = normalizeTextBox({ id: 'r2', angle: Math.PI * 2 });
  assert.equal(wrapped.angle, 0);

  const invalid = normalizeTextBox({ id: 'r3', angle: 'bad' });
  assert.equal(invalid.angle, 0);
});
