const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');

const { start } = require('./helpers.cjs');

const devices = ['sensor', 'valve', 'other valve', 'floor/1.sensor', 'lamp'];

// A rule that copies the sensor temperature to the valve, with optional trigger lines and payload
function rule({ trigger = '', payload = "{ temperature: '{{ trigger.temperature }}' }", extra = '' } = {}) {
  return `
copy:
  trigger:
    entity: sensor
    attribute: temperature
${trigger}
  action:
    entity: valve
    payload: ${payload}
${extra}
`;
}

test('sends the value of the trigger and keeps its type', async (t) => {
  const z2m = await start(t, { devices, automations: rule() });
  z2m.report('sensor', { temperature: 21.5 });
  z2m.report('sensor', { temperature: -3 });
  assert.deepEqual(z2m.sent, [
    ['valve', { temperature: 21.5 }],
    ['valve', { temperature: -3 }],
  ]);
});

test('reads trigger values from the whole state, not only from the last message', async (t) => {
  const z2m = await start(t, { devices, automations: rule({ payload: "{ humidity: '{{ trigger.humidity }}' }" }) });
  z2m.report('sensor', { humidity: 40 });
  z2m.report('sensor', { temperature: 20 });
  assert.deepEqual(z2m.sent, [['valve', { humidity: 40 }]]);
});

test('reads another device, whose name may contain spaces, dots and slashes', async (t) => {
  const payload = "{ a: '{{ other valve.position }}', b: '{{ floor/1.sensor.temperature }}' }";
  const z2m = await start(t, { devices, automations: rule({ payload }) });
  z2m.report('other valve', { position: 30 });
  z2m.report('floor/1.sensor', { temperature: 18 });
  z2m.report('sensor', { temperature: 20 });
  assert.deepEqual(z2m.sent, [['valve', { a: 30, b: 18 }]]);
});

test('substitutes nested values and leaves other values alone', async (t) => {
  const payload = "{ color: { x: '{{ trigger.temperature }}', y: 0.3 }, state: 'ON', text: 'a {{ b }}' }";
  const z2m = await start(t, { devices, automations: rule({ payload }) });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('sensor', { temperature: 21 });
  assert.deepEqual(z2m.sent, [
    ['valve', { color: { x: 20, y: 0.3 }, state: 'ON', text: 'a {{ b }}' }],
    ['valve', { color: { x: 21, y: 0.3 }, state: 'ON', text: 'a {{ b }}' }],
  ]);
});

test('sends text containing quotes as valid JSON', async (t) => {
  const z2m = await start(t, { devices, automations: rule({ payload: "{ text: '{{ trigger.name }}' }" }) });
  z2m.report('sensor', { temperature: 20, name: 'the "big" \\ room' });
  assert.deepEqual(z2m.sent, [['valve', { text: 'the "big" \\ room' }]]);
});

test('skips only the action whose value is missing or null', async (t) => {
  const automations = `
copy:
  trigger: { entity: sensor, attribute: temperature }
  action:
    - { entity: valve, payload: { value: '{{ lamp.brightness }}' } }
    - { entity: other valve, payload: { value: '{{ trigger.temperature }}' } }
`;
  const z2m = await start(t, { devices, automations });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('lamp', { brightness: null });
  z2m.report('sensor', { temperature: 21 });
  assert.deepEqual(z2m.sent, [
    ['other valve', { value: 20 }],
    ['other valve', { value: 21 }],
  ]);
  assert.equal(z2m.logs.filter((line) => line.startsWith('warning:') && line.includes('no value')).length, 2);
});

test('does not read inherited properties', async (t) => {
  const z2m = await start(t, { devices, automations: rule({ payload: "{ value: '{{ trigger.constructor }}' }" }) });
  z2m.report('sensor', { temperature: 20 });
  assert.deepEqual(z2m.sent, []);
});

for (const [title, template] of [
  ['an unclosed template', '{{ trigger.temperature'],
  ['two templates in one value', '{{ trigger.temperature }} {{ trigger.temperature }}'],
  ['a template without attribute', '{{ sensor }}'],
  ['an unknown device', '{{ nothing.temperature }}'],
]) {
  test(`does not register an automation with ${title}`, async (t) => {
    const z2m = await start(t, { devices, automations: rule({ payload: `{ value: '${template}' }` }) });
    z2m.report('sensor', { temperature: 20 });
    assert.deepEqual(z2m.sent, []);
    assert.ok(z2m.logs.some((line) => line.startsWith('error:') && line.includes('Config validation error')));
  });
}

test('rejects trigger templates in a time automation', async (t) => {
  const automations = `
at_noon:
  trigger: { time: '12:00:00' }
  action: { entity: valve, payload: { value: '{{ trigger.temperature }}' } }
`;
  const z2m = await start(t, { devices, automations });
  assert.ok(z2m.logs.some((line) => line.includes('needs an entity trigger')));
});

test('resolves device templates, but not trigger ones, on MQTT execution', async (t) => {
  const automations = `
copy:
  trigger: { entity: sensor, attribute: temperature }
  action:
    - { entity: valve, payload: { value: '{{ lamp.brightness }}' } }
    - { entity: other valve, payload: { value: '{{ trigger.temperature }}' } }
`;
  const z2m = await start(t, { devices, automations });
  z2m.report('lamp', { brightness: 5 });
  z2m.publish('zigbee2mqtt-automations/copy', 'execute');
  assert.deepEqual(z2m.sent, [['valve', { value: 5 }]]);
});

test('passes the trigger on to scenes', async (t) => {
  const scenes = `
follow:
  - { entity: valve, payload: { value: '{{ trigger.temperature }}' } }
`;
  const automations = `
copy:
  trigger: { entity: sensor, attribute: temperature }
  action: { scene: follow }
`;
  const z2m = await start(t, { devices, scenes, automations });
  z2m.report('sensor', { temperature: 20 });
  assert.deepEqual(z2m.sent, [['valve', { value: 20 }]]);
});

test('with for:, uses the value that started the timer', async (t) => {
  const z2m = await start(t, { devices, automations: rule({ trigger: '    for: 0.05' }) });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('sensor', { temperature: 21 });
  await sleep(150);
  assert.deepEqual(z2m.sent, [['valve', { temperature: 20 }]]);
});

test('substitutes templates in payload_off', async (t) => {
  const extra = `    turn_off_after: 0.05
    payload_off: { temperature: '{{ lamp.brightness }}' }`;
  const z2m = await start(t, { devices, automations: rule({ extra }) });
  z2m.report('lamp', { brightness: 7 });
  z2m.report('sensor', { temperature: 20 });
  await sleep(150);
  assert.deepEqual(z2m.sent, [
    ['valve', { temperature: 20 }],
    ['valve', { temperature: 7 }],
  ]);
});

test('keeps an execute_once automation until it could send everything', async (t) => {
  const automations = `
once:
  execute_once: true
  trigger: { entity: sensor, attribute: temperature }
  action: { entity: valve, payload: { value: '{{ lamp.brightness }}' } }
`;
  const z2m = await start(t, { devices, automations });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('lamp', { brightness: 5 });
  z2m.report('sensor', { temperature: 21 });
  z2m.report('sensor', { temperature: 22 });
  assert.deepEqual(z2m.sent, [['valve', { value: 5 }]]);
});

test('without on_unchanged, a repeated value does not fire', async (t) => {
  const z2m = await start(t, { devices, automations: rule() });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('sensor', { temperature: 20 });
  assert.equal(z2m.sent.length, 1);
});

test('with on_unchanged, every report of the attribute fires', async (t) => {
  const z2m = await start(t, { devices, automations: rule({ trigger: '    on_unchanged: true' }) });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('sensor', { battery: 90 });
  assert.equal(z2m.sent.length, 2);
});

test('with on_unchanged, the cached state replayed at startup does not fire', async (t) => {
  const z2m = await start(t, { devices, automations: rule({ trigger: '    on_unchanged: true' }) });
  z2m.report('sensor', { temperature: 20 });
  z2m.report('sensor', { temperature: 20 }, 'publishCached');
  assert.equal(z2m.sent.length, 1);
});

for (const [condition, values, expected] of [
  ['above: 20', [19, 21, 21, 22, 19], [21, 21, 22]],
  ['below: 20', [21, 19, 19, 18, 21], [19, 19, 18]],
  ['equal: 20', [19, 20, 20, 21], [20, 20]],
  ['not_equal: 20', [20, 21, 21, 20], [21, 21]],
]) {
  test(`with on_unchanged and ${condition}, fires on every report that matches`, async (t) => {
    const z2m = await start(t, { devices, automations: rule({ trigger: `    on_unchanged: true\n    ${condition}` }) });
    for (const temperature of values) z2m.report('sensor', { temperature });
    assert.deepEqual(
      z2m.sent.map(([, payload]) => payload.temperature),
      expected,
    );
  });
}

test('supports on_unchanged on state triggers', async (t) => {
  const automations = `
follow:
  trigger: { entity: lamp, state: 'ON', on_unchanged: true }
  action: { entity: valve, payload: turn_on }
`;
  const z2m = await start(t, { devices, automations });
  z2m.report('lamp', { state: 'ON' });
  z2m.report('lamp', { state: 'ON' });
  z2m.report('lamp', { state: 'OFF' });
  assert.equal(z2m.sent.length, 2);
});

test('sends an object value that contains null, and the actions after it', async (t) => {
  const automations = `
copy:
  trigger: { entity: sensor, attribute: temperature }
  action:
    - { entity: valve, payload: { value: '{{ lamp.color }}' }, turn_off_after: 0.05, payload_off: { value: '{{ lamp.color }}' } }
    - { entity: other valve, payload: { value: 1 } }
`;
  const z2m = await start(t, { devices, automations });
  z2m.report('lamp', { color: { x: null } });
  z2m.report('sensor', { temperature: 20 });
  await sleep(150);
  assert.deepEqual(z2m.sent, [
    ['valve', { value: { x: null } }],
    ['other valve', { value: 1 }],
    ['valve', { value: { x: null } }],
  ]);
});
