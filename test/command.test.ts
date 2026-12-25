import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCommand, stripName } from '../src/command.js';

test('takes the request after the name, however speech recognition spells it', () => {
  for (const spoken of ['Hey Cora, bir task aç.', 'hey kora bir task aç.', 'Hey, Kora! Bir task aç.', 'Kora, bir task aç.', 'Hey Jora bir task aç.']) {
    const { named, command } = findCommand(spoken);
    assert.equal(named, true, spoken);
    assert.equal(command.toLowerCase(), 'bir task aç.', spoken);
  }
});

test('ignores the end of the previous sentence', () => {
  assert.deepEqual(findCommand('...o zaman öyle yapalım. Hey Kora, login hatası için task aç.'), {
    named: true,
    command: 'login hatası için task aç.',
  });
});

test('understands Turkish endings on the name', () => {
  assert.equal(findCommand("Kora'ya söyleyelim task açsın").command, 'söyleyelim task açsın');
  assert.equal(findCommand('Kora’dan bir şey isteyelim').named, true);
});

test('does not mistake other words for the name', () => {
  for (const spoken of ["Koray'a sor bunu", 'Hey Koray, nasılsın?', 'korada bir şey var', 'dekora bak', 'Bu kararı verdik', 'Hey korna çaldı']) {
    assert.equal(findCommand(spoken).named, false, spoken);
  }
});

test('keeps a colleague called Koray in the request', () => {
  assert.equal(findCommand("Hey Kora, Koray'a bir task aç").command, "Koray'a bir task aç");
});

test('only the name means there is no request yet', () => {
  assert.deepEqual(findCommand('Hey Cora.'), { named: true, command: '' });
  assert.equal(stripName('Hey Kora'), '');
});

test('the name is optional after pressing Enter, and only removed from the start', () => {
  assert.equal(stripName('Bir task aç'), 'Bir task aç');
  assert.equal(stripName('Hey Cora, open a task'), 'open a task');
  assert.equal(stripName('Bir task aç, başlığı Cora testi olsun'), 'Bir task aç, başlığı Cora testi olsun');
});
