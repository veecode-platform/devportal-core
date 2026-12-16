#!/usr/bin/env node
/**
 * Level-1 config merge for the marketplace/extensions installer loop.
 * Sibling of regenerate-extensions-install.js (same M3 front 3 / OD1 lineage)
 * — runs in the init container AFTER that regen and BEFORE the npm installer
 * (@red-hat-developer-hub/cli-module-install-dynamic-plugins@0.4.0).
 *
 * Rationale: the marketplace write-through file (extensions-install.yaml)
 * used to be wired as an `includes:` entry — level 0, same level as the
 * catalog-index DPDY and the baked product face. Two level-0 sources that
 * both declare the same plugin key collide FATALLY in the installer
 * regardless of `disabled` state (install-dynamic-plugins.py:333-334; key =
 * registry:!path for OCI, package name for npm — the version is never part
 * of the key). The catalog-index DPDY is itself a level-0 include, so any
 * marketplace-installed override of a DPDY-provided plugin was one operator
 * click away from bricking the boot.
 *
 * The fix: this script materialises the level-1 config — the main
 * `plugins:` list of the fixed file the installer reads from its CWD
 * (/opt/app-root/src/dynamic-plugins.yaml; the installer hardcodes this
 * filename, see veecode/dynamic-plugins.yaml's own header comment) — as
 * operator.plugins ++ extensions.plugins, with the operator entry winning on
 * any key collision. A level-1 entry is documented upstream as a *user
 * install*: enable/version overrides of a lower-level (level-0) DPDY entry
 * are legal there, which is exactly the marketplace's use case (a user
 * enabling or re-versioning a catalog-index-provided plugin). This script is
 * therefore what turns "same plugin, two levels" into the sanctioned
 * override path instead of the fatal same-level collision.
 *
 * Two inputs:
 *   - DEVPORTAL_OPERATOR_CONFIG (env, no default): path to the operator's
 *     dynamic-plugins.yaml — the deploy's source of truth (chart-rendered
 *     ConfigMap, or an operator-mounted file). Missing, unreadable, or not
 *     valid YAML is FATAL (exit 1) — this file is what the operator asked
 *     for, so silently degrading it would boot a config nobody chose.
 *   - `${DEVPORTAL_DB_PATH}/extensions-install.yaml` (same derivation
 *     regenerate-extensions-install.js uses: DEVPORTAL_DB_PATH, else
 *     `<cwd>/data`) — the marketplace write-through, produced by that
 *     script. Missing, empty, or `plugins: []` is a normal state (fresh
 *     tenant / no marketplace installs yet) and is NOT fatal: proceed with
 *     the operator config alone.
 *
 * Output: ${DEVPORTAL_DB_PATH}/dynamic-plugins.yaml — the WRITABLE volume
 * the regen already writes to. The init container runs with
 * readOnlyRootFilesystem (upstream contract: the installer only ever WRITES
 * under the /dynamic-plugins-root volume, never the image fs — proven by
 * the beta.5 first boot dying EROFS on a rootfs write). The installer still
 * READS the fixed path /opt/app-root/src/dynamic-plugins.yaml from its CWD;
 * the Containerfile bakes that path as a symlink pointing at this output,
 * which is what bridges the fixed-filename contract onto the volume.
 * A deploy whose installer reads another path (charts/rhdh, whose subPath
 * mount turns the symlink target into a read-only ConfigMap) sets
 * DEVPORTAL_INSTALLER_CONFIG to the file the installer will read, i.e.
 * <installer CWD>/dynamic-plugins.yaml, and the check below follows it.
 * DEVPORTAL_DB_PATH missing = fatal, same posture as the operator config:
 * guessing a write target under a read-only root helps nobody.
 * The operator document is written back
 * VERBATIM (its `includes:` and every other top-level key are preserved)
 * except `plugins:`, which becomes operator.plugins followed by every
 * extensions.plugins entry that does not name the same plugin as an operator
 * entry. A dropped entry logs a loud warning naming the operator key —
 * "operator config wins for <key>" — so a silently-ignored marketplace
 * install is always visible in the boot logs.
 *
 * Plugin identity uses regenerate-extensions-install.js's samePlugin rule.
 * Here each marketplace row is compared directly with deploy entries, so a
 * selector-less deploy entry intentionally suppresses rows for every selector
 * in that repository: deploy configuration wins. The pre-step groups rows by
 * repository and selector because its selector-less marketplace row can be
 * ambiguous. Both functions come from the sibling script so identity stays
 * consistent across the two paths.
 */

const fs = require('fs');
const path = require('path');
const YAML = require('yaml');
const {
  normalizePluginKey,
  samePlugin,
} = require('./regenerate-extensions-install.js');

// Resolved in main() from DEVPORTAL_DB_PATH — see the header note on why the
// output must land on the writable volume, not the read-only image fs.
const OUT_BASENAME = 'dynamic-plugins.yaml';

const log = msg => process.stdout.write(`VEECODE merge: ${msg}\n`);
const warn = msg => process.stderr.write(`VEECODE merge: WARNING — ${msg}\n`);

// Fatal: the operator config is the deploy's source of truth. A missing,
// unreadable, or invalid file must stop the boot loudly rather than let the
// installer run against whatever was baked into the image.
function fatal(msg) {
  process.stderr.write(`VEECODE merge: FATAL — ${msg}\n`);
  process.exit(1);
}

function loadOperatorConfig() {
  const configPath = process.env.DEVPORTAL_OPERATOR_CONFIG;
  if (!configPath) {
    fatal('DEVPORTAL_OPERATOR_CONFIG is not set; refusing to guess the operator config path');
  }
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (e) {
    fatal(`could not read DEVPORTAL_OPERATOR_CONFIG (${configPath}): ${e.message}`);
  }
  let parsed;
  try {
    parsed = YAML.parse(raw);
  } catch (e) {
    fatal(`DEVPORTAL_OPERATOR_CONFIG (${configPath}) is not valid YAML: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fatal(`DEVPORTAL_OPERATOR_CONFIG (${configPath}) does not contain a YAML mapping`);
  }
  if (parsed.plugins !== undefined && !Array.isArray(parsed.plugins)) {
    fatal(`DEVPORTAL_OPERATOR_CONFIG (${configPath}): "plugins" is present but not a list`);
  }
  return { path: configPath, doc: parsed };
}

// Non-fatal by design: this is the marketplace write-through, produced by
// regenerate-extensions-install.js. A fresh tenant with no marketplace
// installs yet is a normal boot, not a degraded one.
function loadExtensionsPlugins() {
  const dbPath = process.env.DEVPORTAL_DB_PATH || path.join(process.cwd(), 'data');
  const extensionsFile = path.join(dbPath, 'extensions-install.yaml');

  let raw;
  try {
    raw = fs.readFileSync(extensionsFile, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      log(`${extensionsFile} does not exist yet; proceeding with the operator config alone`);
    } else {
      warn(`could not read ${extensionsFile} (${e.message}); proceeding with the operator config alone`);
    }
    return [];
  }
  if (!raw.trim()) {
    log(`${extensionsFile} is empty; proceeding with the operator config alone`);
    return [];
  }

  let parsed;
  try {
    parsed = YAML.parse(raw);
  } catch (e) {
    warn(`${extensionsFile} is not valid YAML (${e.message}); proceeding with the operator config alone`);
    return [];
  }
  const plugins = parsed && Array.isArray(parsed.plugins) ? parsed.plugins : [];
  if (plugins.length === 0) {
    log(`${extensionsFile} has no plugin selections; proceeding with the operator config alone`);
  }
  return plugins;
}

function main() {
  if (!process.env.DEVPORTAL_DB_PATH) {
    fatal(
      'DEVPORTAL_DB_PATH is not set; refusing to guess the output volume ' +
        '(the image fs is read-only — the merged config must land on the ' +
        'writable data volume the symlinked read path points at)'
    );
  }
  const OUT_FILE = path.join(process.env.DEVPORTAL_DB_PATH, OUT_BASENAME);
  const operator = loadOperatorConfig();
  const operatorPlugins = Array.isArray(operator.doc.plugins) ? operator.doc.plugins : [];
  const extensionsPlugins = loadExtensionsPlugins();

  const mergedExtras = [];
  for (const p of extensionsPlugins) {
    if (!p || typeof p.package !== 'string') {
      warn('extensions entry has no usable "package" key; skipping it');
      continue;
    }
    const operatorEntry = operatorPlugins.find(
      candidate =>
        candidate &&
        typeof candidate.package === 'string' &&
        samePlugin(candidate.package, p.package),
    );
    if (operatorEntry) {
      warn(`operator config wins for ${normalizePluginKey(operatorEntry.package)}`);
      continue;
    }
    mergedExtras.push(p);
  }

  const mergedDoc = { ...operator.doc, plugins: [...operatorPlugins, ...mergedExtras] };

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, YAML.stringify(mergedDoc));

  // The installer reads the FIXED path below (a baked symlink into the data
  // volume). If DEVPORTAL_DB_PATH points somewhere the symlink does not, the
  // installer would warn-and-skip an apparently-missing config and boot a
  // portal with zero level-1 plugins — fail loudly here instead.
  // DEVPORTAL_INSTALLER_CONFIG names that read path when the installer runs
  // from another CWD. charts/rhdh mounts its plugins ConfigMap with subPath at
  // /opt/app-root/src/dynamic-plugins.yaml; the kubelet follows the baked
  // symlink, so the read-only ConfigMap lands on the symlink target and the
  // merged file cannot be written there. Such a deploy writes to another
  // volume (DEVPORTAL_DB_PATH), runs the installer from that directory and
  // sets DEVPORTAL_INSTALLER_CONFIG to <that directory>/dynamic-plugins.yaml.
  // The default keeps the baked symlink contract of the VeeCode chart.
  const INSTALLER_READ_PATH =
    process.env.DEVPORTAL_INSTALLER_CONFIG || '/opt/app-root/src/dynamic-plugins.yaml';
  let resolved = null;
  try {
    resolved = fs.realpathSync(INSTALLER_READ_PATH);
  } catch (e) {
    resolved = null;
  }
  if (resolved !== fs.realpathSync(OUT_FILE)) {
    fatal(
      `wrote ${OUT_FILE}, but the installer's read path ${INSTALLER_READ_PATH} ` +
        `resolves to ${resolved ?? 'nothing'} — DEVPORTAL_DB_PATH disagrees ` +
        'with the baked symlink target (/devportal-data) or with ' +
        'DEVPORTAL_INSTALLER_CONFIG; the installer would silently skip the ' +
        'merged config',
    );
  }

  log(
    `wrote ${OUT_FILE}: ${operatorPlugins.length} operator plugin(s) + ${mergedExtras.length} marketplace plugin(s)` +
      (mergedExtras.length !== extensionsPlugins.length
        ? ` (${extensionsPlugins.length - mergedExtras.length} dropped as operator-owned)`
        : ''),
  );
}

if (require.main === module) {
  main();
}

// Exported for unit tests (require()'ing this file must not run main()).
module.exports = { loadOperatorConfig, loadExtensionsPlugins };
