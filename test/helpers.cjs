// Runs the built extension against Zigbee2MQTT's real event bus, state cache and YAML loader.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automations-test-'));
process.env.ZIGBEE2MQTT_DATA = dataDir;
fs.writeFileSync(path.join(dataDir, 'configuration.yaml'), 'version: 4\n');

const z2m = path.dirname(require.resolve('zigbee2mqtt/package.json'));
// The extension loads Zigbee2MQTT's utilities relative to the main module
require.main.path = z2m;

const EventBus = require(path.join(z2m, 'dist', 'eventBus.js')).default;
const State = require(path.join(z2m, 'dist', 'state.js')).default;
const AutomationsExtension = require('../dist/automations.js');

async function start(t, { automations, scenes = '', devices }) {
  fs.writeFileSync(path.join(dataDir, 'automations.yaml'), automations);
  fs.writeFileSync(path.join(dataDir, 'scenes.yaml'), scenes);

  const entities = new Map(devices.map((name, index) => [name, { ID: `0x${index + 1}`, name, options: {} }]));
  const zigbee = { resolveEntity: (name) => entities.get(name) };
  const eventBus = new EventBus();
  const state = new State(eventBus, zigbee);

  const logs = [];
  const logger = {};
  for (const level of ['debug', 'info', 'warning', 'error']) logger[level] = (message) => logs.push(`${level}: ${message}`);

  const sent = [];
  const record = (topic, message) => {
    const match = /^zigbee2mqtt\/(.+)\/set$/.exec(topic);
    if (match) sent.push([match[1], JSON.parse(message)]);
  };
  eventBus.onMQTTMessage({ constructor: { name: 'Recorder' } }, ({ topic, message }) => record(topic, message));
  const mqtt = { subscribe: () => {}, onMessage: (topic, message) => record(topic, message.toString()) };
  const settings = { get: () => ({ mqtt: { base_topic: 'zigbee2mqtt' } }) };

  const extension = new AutomationsExtension(zigbee, mqtt, state, undefined, eventBus, undefined, undefined, undefined, settings, logger);
  await extension.start();
  t.after(() => extension.stop());

  return {
    sent,
    logs,
    report: (name, update, reason) => state.set(entities.get(name), update, reason),
    publish: (topic, message) => eventBus.emitMQTTMessage({ topic, message }),
  };
}

module.exports = { start };
