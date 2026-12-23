/**
 * Loaded into the plugin installer with `node --require` by
 * install-dynamic-plugins.sh. It keeps the plugin list that the installer
 * builds (catalog index, values and Marketplace already merged) and, after a
 * successful install, prints the message of missing-variables.js. The exit
 * code of the installer never changes.
 *
 * The hook is mergePlugin of the installer's merger module: the only place
 * that has each plugin next to its pluginConfig, since the file that the
 * installer writes no longer says which plugin a key came from.
 * `assertHook()` runs in the image build and fails it if a new version of
 * the installer moves that function.
 */
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');
const { RECORD_BASENAME, findMissing, message } = require('./missing-variables.js');

const DIST = path.join(
  __dirname,
  'node_modules/@red-hat-developer-hub/cli-module-install-dynamic-plugins/dist',
);

function assertHook(dist = DIST) {
  const merger = require(path.join(dist, 'merger.cjs.js'));
  const installer = fs.readFileSync(path.join(dist, 'installer.cjs.js'), 'utf8');
  if (typeof merger.mergePlugin !== 'function' || !/\bmerger\.mergePlugin\(\s*plugin,\s*allPlugins,/.test(installer)) {
    throw new Error('the plugin installer no longer calls merger.mergePlugin(plugin, allPlugins, ...)');
  }
  return merger;
}

function marketplacePackages(dir) {
  try {
    const doc = YAML.parse(fs.readFileSync(path.join(dir, 'extensions-install.yaml'), 'utf8'));
    return (doc?.plugins ?? []).map(p => p.package);
  } catch {
    return [];
  }
}

function report(allPlugins, dir) {
  const file = path.join(dir, RECORD_BASENAME);
  if (!fs.existsSync(file)) {
    return 'VEECODE check: no record of the portal environment; missing variables not checked';
  }
  const portal = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { samePlugin } = require('./regenerate-extensions-install.js');
  const { isPluginDisabled } = require(path.join(DIST, 'types.cjs.js'));
  const fromMarketplace = marketplacePackages(dir);
  const operator = operatorPackages();
  const enabled = Object.values(allPlugins)
    .filter(p => !isPluginDisabled(p))
    .map(p => {
      const listed = refs => refs.some(ref => samePlugin(ref, p.package));
      let origin = 'values';
      if (p.last_modified_level === 0) origin = 'index';
      else if (listed(fromMarketplace) && !listed(operator)) origin = 'marketplace';
      return { package: p.package, pluginConfig: p.pluginConfig, origin };
    });
  const found = findMissing(enabled, portal);
  return found.length > 0
    ? `\n${message(found)}`
    : 'VEECODE check: the enabled plugins have every environment variable they read';
}

function operatorPackages() {
  try {
    const doc = YAML.parse(fs.readFileSync(process.env.DEVPORTAL_OPERATOR_CONFIG, 'utf8'));
    return (doc?.plugins ?? []).map(p => p.package);
  } catch {
    return [];
  }
}

function install() {
  const merger = assertHook();
  const { mergePlugin } = merger;
  let plugins;
  merger.mergePlugin = (plugin, allPlugins, ...rest) => {
    plugins = allPlugins;
    return mergePlugin(plugin, allPlugins, ...rest);
  };
  process.on('exit', code => {
    if (code !== 0 || !plugins) return;
    try {
      fs.writeSync(1, `${report(plugins, process.env.DEVPORTAL_DB_PATH ?? '')}\n`);
    } catch (e) {
      fs.writeSync(2, `VEECODE check: WARNING — missing variables not checked (${e.message})\n`);
    }
  });
}

if (process.argv[2] === 'install') {
  try {
    install();
  } catch (e) {
    fs.writeSync(2, `VEECODE check: WARNING — missing variables not checked (${e.message})\n`);
  }
}

module.exports = { assertHook };
