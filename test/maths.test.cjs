const assert = require('node:assert/strict');
const { test } = require('node:test');

const { start } = require('./helpers.cjs');

const devices = ['sensor', 'valve', 'room-temp', 'floor/1', 'My Room (north)', 'lamp'];

const rule = (template) => `
copy:
  trigger: { entity: sensor, attribute: temperature }
  action: { entity: valve, payload: { value: '${template}' } }
`;

// Sends one report with the other devices known and returns what the valve got
async function evaluate(t, template) {
  const z2m = await start(t, { devices, automations: rule(template) });
  z2m.report('room-temp', { temperature: 18, mode: 'auto' });
  z2m.report('floor/1', { temperature: 24 });
  z2m.report('My Room (north)', { temperature: 17 });
  z2m.report('sensor', { temperature: 21.25 });
  return z2m;
}

for (const [template, expected] of [
  ['{{ trigger.temperature + 0.5 }}', 21.75],
  ['{{ trigger.temperature - -1 }}', 22.25],
  ['{{ 2 + 3 * 4 }}', 14],
  ['{{ (2 + 3) * 4 }}', 20],
  ['{{ 20 - 4 - 1 }}', 15],
  ['{{ 100 / 5 / 2 }}', 10],
  ['{{ room-temp.temperature - 0.5 }}', 17.5],
  ['{{ floor/1.temperature / 2 }}', 12],
  ['{{ avg(room-temp.temperature, floor/1.temperature) }}', 21],
  ['{{ min(trigger.temperature, floor/1.temperature, 30) }}', 21.25],
  ['{{ max( trigger.temperature , floor/1.temperature ) }}', 24],
  ['{{ round(trigger.temperature) }}', 21],
  ['{{ round(avg(trigger.temperature, room-temp.temperature), 1) + 1 }}', 20.6],
  ['{{ My Room (north).temperature }}', 17],
  ['{{ -5 }}', -5],
]) {
  test(`${template} is ${expected}`, async (t) => {
    const z2m = await evaluate(t, template);
    assert.deepEqual(z2m.sent, [['valve', { value: expected }]]);
  });
}

for (const template of ['{{ lamp.brightness + 1 }}', '{{ room-temp.mode + 1 }}', '{{ trigger.temperature / 0 }}', '{{ round(trigger.temperature, 400) }}']) {
  test(`${template} skips the action`, async (t) => {
    const z2m = await evaluate(t, template);
    assert.deepEqual(z2m.sent, []);
    assert.ok(z2m.logs.some((line) => line.startsWith('warning:') && line.includes('skipped')));
  });
}

for (const template of [
  '{{ 1 + }}',
  '{{ + 1 }}',
  '{{ (1 + 2 }}',
  '{{ 1 2 }}',
  '{{ avg() }}',
  '{{ sum(1, 2) }}',
  '{{ constructor(1) }}',
  '{{ round(1, 2, 3) }}',
  '{{ process.exit(1) }}',
  '{{ trigger.temperature+0.5 + 1 }}',
  '{{ unknown.temperature + 1 }}',
]) {
  test(`${template} is a configuration error`, async (t) => {
    const z2m = await evaluate(t, template);
    assert.deepEqual(z2m.sent, []);
    assert.ok(z2m.logs.some((line) => line.startsWith('error:') && line.includes('Config validation error')));
  });
}
