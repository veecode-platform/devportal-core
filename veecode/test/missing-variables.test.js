const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'missing-variables.js');
const { findMissing, message } = require(SCRIPT);

const gitlab = config => ({
  package: 'oci://registry.test/veecode/catalog-gitlab@sha256:abc!catalog-gitlab',
  origin: 'values',
  pluginConfig: { catalog: { providers: { gitlab: { default: config } } } },
});
const portal = (over = {}) => ({ env: {}, before: [], after: [], ...over });
const names = (plugin, p) =>
  findMissing([plugin], p).flatMap(f =>
    f.missing.map(m => `${m.name}@${m.path.join('.')}`),
  );
const HOST = 'catalog.providers.gitlab.default.host';

describe('findMissing', () => {
  it('names the variable and the key', () => {
    assert.deepEqual(names(gitlab({ host: '${GITLAB_HOST}' }), portal()), [
      `GITLAB_HOST@${HOST}`,
    ]);
  });

  it('accepts a set variable, an empty one, a fallback and an escaped text', () => {
    const plugin = gitlab({ a: '${A}', b: '${B}', c: '${C:-x}', d: '$${D}' });
    assert.deepEqual(names(plugin, portal({ env: { A: true, B: false } })), []);
  });

  it('reports ${NAME:-} when the variable is empty', () => {
    assert.deepEqual(
      names(gitlab({ host: '${H:-}' }), portal({ env: { H: false } })),
      [`H@${HOST}`],
    );
  });

  it('reads $env, and does not report $file or $include', () => {
    const plugin = gitlab({
      host: { $env: 'H' },
      token: { $file: '/run/t' },
      x: { $include: 'x.yaml#a' },
    });
    assert.deepEqual(names(plugin, portal()), [`H@${HOST}`]);
  });

  it('accepts a key that a later file gives, itself or through its parent', () => {
    for (const given of [HOST, 'catalog.providers.gitlab', `${HOST}.x`]) {
      const p = portal({ after: [given.split('.')] });
      assert.deepEqual(names(gitlab({ host: '${H}' }), p), [], given);
    }
  });

  it('accepts a key of an earlier file, but not inside a list', () => {
    const list = { package: 'x', pluginConfig: { a: [{ t: '${T}' }] } };
    const earlier = portal({ before: [HOST.split('.')] });
    assert.deepEqual(names(gitlab({ host: '${H}' }), earlier), []);
    assert.deepEqual(names(list, portal({ before: [['a']] })), ['T@a.0.t']);
  });

  it('accepts a key given by an APP_CONFIG_ variable', () => {
    const p = portal({
      env: { APP_CONFIG_catalog_providers_gitlab_default_host: true },
    });
    assert.deepEqual(names(gitlab({ host: '${H}' }), p), []);
  });

  it('ignores a plugin without configuration', () => {
    assert.deepEqual(names({ package: 'x' }, portal()), []);
  });
});

describe('message', () => {
  it('has the plugin, the variable, the key and the entry that turns it off', () => {
    const text = message(
      findMissing([gitlab({ list: [{ host: '${H}' }] })], portal()),
    );
    assert.match(text, /Plugin: catalog-gitlab\n/);
    assert.match(
      text,
      /Variable H is not set, so the key catalog\.providers\.gitlab\.default\.list\[0\]\.host/,
    );
    assert.match(
      text,
      /- package: 'oci:\/\/registry\.test\/veecode\/catalog-gitlab@sha256:abc!catalog-gitlab'\n\s+disabled: true/,
    );
    assert.doesNotMatch(text, /ERROR|FATAL/);
  });
});

describe('record', () => {
  const run = (files, env, args) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-variables-test-'));
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), text);
    }
    const result = spawnSync(process.execPath, [SCRIPT, 'record', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        NODE_PATH: process.env.NODE_PATH,
        DEVPORTAL_RECORD_DIR: dir,
        ...env,
      },
    });
    const out = path.join(dir, 'portal-environment.json');
    return {
      ...result,
      text: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null,
    };
  };
  const base = {
    'app-config.yaml': 'a: {b: 1}',
    'app-config.example.yaml': '',
    'app-config.example.production.yaml': '{}',
  };
  const args = [
    '--config',
    'x/app-config.dynamic-plugins.yaml',
    '--config',
    'mine.yaml',
  ];

  it('writes names and keys on each side of the plugin file, and no value', () => {
    const mine =
      'c: {d: "${SET}", e: "${UNSET}", f: [1], g: {$file: /run/secret-path}}';
    const r = run({ ...base, 'mine.yaml': mine }, { SET: 's3cret', EMPTY: '' }, args);
    assert.equal(r.status, 0);
    const got = JSON.parse(r.text);
    assert.deepEqual(
      [got.env.SET, got.env.EMPTY, got.env.UNSET],
      [true, false, undefined],
    );
    assert.deepEqual(got.before, [['a', 'b']]);
    assert.deepEqual(got.after, [['c', 'd'], ['c', 'f'], ['c', 'g']]);
    assert.doesNotMatch(r.text + r.stdout, /s3cret|secret-path/);
  });

  it('ends with 0 and a warning when a file is missing', () => {
    const r = run(base, {}, args);
    assert.equal(r.status, 0);
    assert.equal(r.text, null);
    assert.match(r.stderr, /WARNING/);
  });
});
