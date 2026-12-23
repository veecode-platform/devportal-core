#!/usr/bin/env node
/**
 * Explains, in the log of the install-dynamic-plugins init container, which
 * enabled plugins read an environment variable that the portal does not have.
 * It never stops the start: the plugin decides that, as in 3.x (ADR-020).
 *
 * The init container that installs the plugins does not have the environment
 * of the portal container, so the check has two parts:
 *
 *   1. `node missing-variables.js record --config <file>...` runs in an init
 *      container with the same env, envFrom and configuration files as the
 *      portal. It writes ${DEVPORTAL_RECORD_DIR}/portal-environment.json with
 *      variable NAMES and configuration KEYS, never a value.
 *   2. missing-variables-preload.js, loaded into the installer, takes the
 *      final plugin list from it and prints the message built here.
 *
 * `${NAME}` follows @backstage/config-loader, as the Marketplace check does
 * (devportal-marketplace-backend, validation/environmentVariables.ts): a value
 * with an unset variable is left out of the configuration, `${NAME:-text}`
 * uses the text, `$${NAME}` is literal. A key that another configuration file
 * or an APP_CONFIG_ variable gives is not missing.
 */
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const RECORD_BASENAME = 'portal-environment.json';
const DYNAMIC_CONFIG_BASENAME = 'app-config.dynamic-plugins.yaml';
// The files that the image's ENTRYPOINT names before the arguments of the chart.
const IMAGE_CONFIG = [
  'app-config.yaml',
  'app-config.example.yaml',
  'app-config.example.production.yaml',
];
const SUBSTITUTION = /(\$?\$\{[^{}]*\})/;
const INCLUDE_KEYS = ['$file', '$env', '$include'];

const isObject = value =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// `env` maps each variable name to true, or to false when its value is empty.
const has = (env, name) => Object.prototype.hasOwnProperty.call(env, name);

function missingInString(text, env) {
  const parts = text.split(SUBSTITUTION);
  const missing = [];
  for (let i = 1; i < parts.length; i += 2) {
    const part = parts[i];
    if (part.startsWith('$$')) continue;
    const fallbackAt = part.indexOf(':-');
    if (fallbackAt > -1) {
      const name = part.slice(2, fallbackAt).trim();
      const fallback = part.slice(fallbackAt + 2, -1).trim();
      if (!(has(env, name) && env[name]) && !fallback) missing.push(name);
    } else {
      const name = part.slice(2, -1).trim();
      if (!has(env, name)) missing.push(name);
    }
  }
  return missing;
}

/** Every `{ name, path }` that a configuration reads and `env` does not have. */
function missingInConfig(value, env, at = []) {
  if (typeof value === 'string') {
    return missingInString(value, env).map(name => ({ name, path: at }));
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => missingInConfig(item, env, [...at, i]));
  }
  if (!isObject(value)) return [];
  if (typeof value.$env === 'string' && !has(env, value.$env)) {
    return [{ name: value.$env, path: at }];
  }
  return Object.entries(value).flatMap(([key, item]) =>
    missingInConfig(item, env, INCLUDE_KEYS.includes(key) ? at : [...at, key]),
  );
}

/** Paths to which a configuration gives a value. A list counts as one value. */
function pathsWithValue(value, env, at = []) {
  if (value === undefined) return [];
  if (typeof value === 'string') {
    return missingInString(value, env).length > 0 ? [] : [at];
  }
  if (isObject(value)) {
    if (typeof value.$env === 'string') return has(env, value.$env) ? [at] : [];
    if (INCLUDE_KEYS.some(key => key in value)) return [at];
    return Object.entries(value).flatMap(([key, item]) =>
      pathsWithValue(item, env, [...at, key]),
    );
  }
  return [at];
}

const isPrefix = (short, long) =>
  short.length <= long.length && short.every((key, i) => key === long[i]);

function givenElsewhere(at, portal) {
  if (has(portal.env, `APP_CONFIG_${at.join('_')}`)) return true;
  if (portal.after.some(p => isPrefix(p, at) || isPrefix(at, p))) return true;
  // An earlier file fills a missing key, but not an item of a later list.
  return (
    at.every(key => typeof key === 'string') &&
    portal.before.some(p => isPrefix(p, at))
  );
}

/** `plugins`: [{ package, pluginConfig, origin }], only the enabled ones. */
function findMissing(plugins, portal) {
  return plugins
    .map(plugin => ({
      ...plugin,
      missing: missingInConfig(plugin.pluginConfig, portal.env).filter(
        item => !givenElsewhere(item.path, portal),
      ),
    }))
    .filter(plugin => plugin.missing.length > 0);
}

const showPath = at =>
  at.reduce(
    (text, key) =>
      typeof key === 'number' ? `${text}[${key}]` : `${text}${text ? '.' : ''}${key}`,
    '',
  );

const pluginName = ref =>
  ref.split('!')[0].replace(/@sha\d+:.*$/, '').split('/').pop().replace(/:[^:]*$/, '');

const ORIGIN = {
  index: 'the plugin catalog index',
  values: 'dynamicPlugins.plugins in the chart values',
  marketplace: 'the Marketplace (stored in the database)',
};

function message(found) {
  const names = [...new Set(found.flatMap(p => p.missing.map(m => m.name)))];
  const lines = [
    `======= NOTICE: enabled plugins read environment variables that the portal container does not have: ${names.join(', ')}`,
    'The plugins were installed and the portal starts now. This notice does not stop it.',
  ];
  for (const plugin of found) {
    lines.push('', `Plugin: ${pluginName(plugin.package)}`);
    lines.push(`  Enabled by: ${ORIGIN[plugin.origin]}`);
    for (const { name, path: at } of plugin.missing) {
      lines.push(`  Variable ${name} is not set, so the key ${showPath(at)} is left out of the configuration`);
    }
    lines.push('  To turn this plugin off, use this entry in dynamicPlugins.plugins:');
    lines.push(`    - package: '${plugin.package}'`, '      disabled: true');
  }
  lines.push(
    '',
    'How to know if you must act:',
    '  - The portal becomes ready: the missing keys are optional. Act only if you need what they configure.',
    '  - The portal does not become ready (/.backstage/health/v1/readiness answers 503): a plugin requires its key.',
    '    The log of the backstage-backend container names the plugin and, in most cases, the key.',
    'How to fix it, one of the two:',
    '  - Set the variable: add it to a Secret that extraEnvFrom of the chart values names, or to extraEnv, and restart the pod.',
    '    A password or a token goes in the Secret.',
    '  - Turn the plugin off with the entry above. For a plugin of the Marketplace, the entry in the values wins over the database.',
    '  A list in your values replaces the list of the chart: keep the entries that are already there.',
    '=======',
  );
  return lines.join('\n');
}

function configFiles(args) {
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config' && args[i + 1]) files.push(args[++i]);
    else if (args[i].startsWith('--config=')) files.push(args[i].slice(9));
  }
  return files;
}

function record(args) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    env[name] = value.trim() !== '';
  }
  const portal = { env, before: [], after: [] };
  let side = 'before';
  for (const file of [...IMAGE_CONFIG, ...configFiles(args)]) {
    if (path.basename(file) === DYNAMIC_CONFIG_BASENAME) {
      side = 'after';
      continue;
    }
    portal[side].push(...pathsWithValue(YAML.parse(fs.readFileSync(file, 'utf8')) ?? {}, env));
  }
  const out = path.join(process.env.DEVPORTAL_RECORD_DIR, RECORD_BASENAME);
  fs.writeFileSync(out, JSON.stringify(portal));
  process.stdout.write(
    `VEECODE check: recorded ${Object.keys(env).length} variable names of the portal container in ${out} (no values)\n`,
  );
}

if (require.main === module) {
  // This check only informs: whatever goes wrong here, the pod goes on.
  try {
    if (process.argv[2] !== 'record') throw new Error('usage: missing-variables.js record --config <file>...');
    record(process.argv.slice(3));
  } catch (e) {
    process.stderr.write(`VEECODE check: WARNING — portal environment not recorded (${e.message}); the start goes on without the check\n`);
  }
}

module.exports = { RECORD_BASENAME, findMissing, message, missingInConfig, pathsWithValue, configFiles };
