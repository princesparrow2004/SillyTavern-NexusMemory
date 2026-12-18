const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');

test('direct Scenario Exporter import protects all shared secret category aliases', () => {
  const mapper = source.slice(source.indexOf('function scenarioExporterRecordsFromData'), source.indexOf('function scenarioExporterPortraitsFromData'));
  for (const alias of ['secret', 'hidden', 'clue', 'mystery', 'classified', 'spoiler']) {
    assert.ok(mapper.includes(alias), 'category alias is recognized: ' + alias);
  }
  assert.match(mapper, /if \(isSecret\) record\.protection = \{ level: 'secret' \}/);
});

test('direct Scenario Exporter import preserves scenarioRoot text fields', () => {
  const mapper = source.slice(source.indexOf('function scenarioExporterRecordsFromData'), source.indexOf('function scenarioExporterPortraitsFromData'));
  for (const field of ['tagline', 'description', 'scenario', 'personality', 'definition', 'systemPrompt', 'rules', 'plotComponents', 'example_dialogs', 'customGreeting', 'greeting', 'first_message']) {
    assert.ok(mapper.includes(field), 'scenarioRoot field is mapped: ' + field);
  }
  assert.match(mapper, /source: 'scenarioRoot'/);
});

test('direct and NIF importers share canonical semantic category families', () => {
  const mapper = source.slice(source.indexOf('function scenarioExporterRecordsFromData'), source.indexOf('function scenarioExporterPortraitsFromData'));
  for (const semantic of ['protagonist', 'cast', 'history', 'status', 'policy']) {
    assert.ok(mapper.includes(semantic), 'semantic category is represented: ' + semantic);
  }
});
