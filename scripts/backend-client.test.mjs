import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeSnapshot, fetchBackendSnapshot } from '../src/backendClient.ts';
import { inventoryFilters, matchesInventory } from '../src/modelInventory.ts';

const good = {
  state: 'connected',
  data: {
    system: { os: 'Windows', os_version: 'test', architecture: 'AMD64', python: '3.12' },
    hardware: { cpu: null, physical_cores: null, logical_cores: 4, ram_total_bytes: 100,
      ram_available_bytes: 50, gpus: [], nvidia_driver: null, runtimes: { ffmpeg_on_path: false } },
    storage: { root: 'test', locations: Object.fromEntries(
      ['settings', 'projects', 'logs', 'processing', 'models', 'runtimes', 'cache'].map(key => [key, key])),
      total_bytes: 200, free_bytes: 60 },
    categories: ['llm', 'translation'], engines: [], models: [],
  },
};

test('accepts a complete connectivity and diagnostics snapshot', async () => {
  assert.deepEqual(await fetchBackendSnapshot(async command => {
    assert.equal(command, 'backend_snapshot');
    return good;
  }), good);
});

test('takes capability IDs from the backend independently of the inventory', () => {
  const updated = { ...good, data: { ...good.data, categories: ['llm', 'future_capability'] } };
  assert.deepEqual(decodeSnapshot(updated), updated);
  for (const categories of [[], ['llm', 'llm'], ['INVALID CATEGORY']]) {
    assert.equal(decodeSnapshot({ ...good, data: { ...good.data, categories } }).state, 'error');
  }
});

test('rejects malformed data and invalid registry records', () => {
  assert.equal(decodeSnapshot({ state: 'connected', data: {} }).detail, 'invalid_response');
  const model = { id: 'unknown', name: 'Unknown', installed: false, ready: false, capabilities: ['llm'],
    connection_status: 'unverified', engine_id: 'test', revision: '1', source: 'byom', licenses: [] };
  const withModel = record => decodeSnapshot({ ...good, data: { ...good.data, models: [record] } }).state;
  assert.equal(withModel(model), 'connected');
  assert.equal(withModel({ ...model, ready: true }), 'error');
  assert.equal(withModel({ ...model, installed: true, ready: true }), 'connected');
  assert.equal(withModel({ ...model, source: 'unverified' }), 'error');
  assert.equal(withModel({ ...model, capabilities: ['not_in_taxonomy'] }), 'error');
});

test('inventory filters keep installation, acquisition and execution separate', () => {
  const filtersFor = (source, installed, execution) => inventoryFilters.filter(filter => matchesInventory({ source, installed }, execution, filter));
  assert.deepEqual(filtersFor('byom', false, 'local_managed'), ['all', 'registered', 'byom', 'local']);
  assert.deepEqual(filtersFor('byom', false, 'local_external'), ['all', 'registered', 'byom', 'local']);
  assert.deepEqual(filtersFor('byom', false, 'cloud_api'), ['all', 'registered', 'byom', 'cloud']);
  assert.deepEqual(filtersFor('byom', false, 'custom_endpoint'), ['all', 'registered', 'byom', 'custom']);
  assert.deepEqual(filtersFor('catalog', true, 'local_managed'), ['all', 'registered', 'installed', 'catalog', 'local']);
  assert.deepEqual(filtersFor('byom', false, undefined), ['all', 'registered', 'byom']);
});

test('distinguishes browser, starting, failure and disconnected states', async () => {
  assert.equal((await fetchBackendSnapshot()).state, 'browser');
  assert.equal((await fetchBackendSnapshot(async () => { throw Error('private'); })).state, 'disconnected');
  for (const state of ['starting', 'error', 'disconnected']) {
    assert.equal(decodeSnapshot({ state, data: null }).state, state);
  }
});
