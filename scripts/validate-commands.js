// Offline validation: loads every command and interaction module and checks
// Discord's name/description limits. Run: npm run validate

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const commandsRoot = path.join(root, 'src/commands');
const interactionsRoot = path.join(root, 'src/interactions');

const disabledRaw = process.env.LUCA_DISABLED_CATEGORIES ?? 'Economy';
const disabled = new Set(disabledRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

async function collect(dir, skipModules = false) {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (skipModules && entry.isDirectory() && entry.name === 'modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collect(full, skipModules));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

function validateOption(label, option, errors) {
  const where = `${label}/${option.name}`;
  if (!option.name || option.name.length > 32) errors.push(`${where}: option name invalid or longer than 32`);
  if (!option.description || option.description.length > 100) errors.push(`${where}: description invalid or longer than 100 (${option.description?.length})`);
  for (const choice of option.choices || []) {
    if (choice.name.length > 100) errors.push(`${where}: choice name longer than 100: ${choice.name}`);
    if (String(choice.value).length > 100) errors.push(`${where}: choice value longer than 100: ${choice.value}`);
  }
  for (const sub of option.options || []) {
    const subWhere = `${where}/${sub.name}`;
    if (!sub.name || sub.name.length > 32) errors.push(`${subWhere}: subcommand name invalid or longer than 32`);
    if (!sub.description || sub.description.length > 100) errors.push(`${subWhere}: description invalid or longer than 100 (${sub.description?.length})`);
    for (const choice of sub.choices || []) {
      if (choice.name.length > 100) errors.push(`${subWhere}: choice name longer than 100`);
      if (String(choice.value).length > 100) errors.push(`${subWhere}: choice value longer than 100`);
    }
    for (const nested of sub.options || []) {
      if (!nested.name || nested.name.length > 32) errors.push(`${subWhere}/${nested.name}: option name too long`);
      if (!nested.description || nested.description.length > 100) errors.push(`${subWhere}/${nested.name}: description too long (${nested.description?.length})`);
    }
  }
}

const errors = [];
const commandFiles = (await collect(commandsRoot, true)).sort();
let scopedCount = 0;
const seenNames = new Map();

for (const file of commandFiles) {
  const relative = path.relative(commandsRoot, file);
  const parts = relative.split(path.sep);
  if (parts.length > 1 && disabled.has(parts[0].toLowerCase())) continue;

  try {
    const module = await import(pathToFileURL(file).href);
    const command = module.default;
    if (!command?.data || typeof command.execute !== 'function') {
      errors.push(`${relative}: missing data or execute`);
      continue;
    }
    const json = command.data.toJSON();
    if (!json.name || json.name.length > 32) errors.push(`${relative}: command name invalid or longer than 32: ${json.name}`);
    if (!json.description || json.description.length > 100) errors.push(`${relative}: description invalid or longer than 100 (${json.description?.length}) ${json.name}`);
    for (const option of json.options || []) validateOption(json.name, option, errors);
    if (seenNames.has(json.name)) errors.push(`DUPLICATE command name "${json.name}" in ${relative} and ${seenNames.get(json.name)}`);
    else seenNames.set(json.name, relative);
    scopedCount += 1;
  } catch (error) {
    errors.push(`${relative}: failed to import: ${error.message}`);
  }
}

let interactionCount = 0;
const interactionFiles = (await collect(interactionsRoot)).sort();
for (const file of interactionFiles) {
  const relative = path.relative(interactionsRoot, file);
  try {
    const module = await import(pathToFileURL(file).href);
    const list = Array.isArray(module.default) ? module.default : [module.default];
    for (const item of list) {
      if (!item?.name || typeof item.execute !== 'function') errors.push(`${relative}: interaction missing name or execute`);
      else interactionCount += 1;
    }
  } catch (error) {
    errors.push(`${relative}: failed to import: ${error.message}`);
  }
}

console.log(`Commands in slash-command scope: ${scopedCount} (Discord limit 100)`);
console.log(`Skipped categories (LUCA_DISABLED_CATEGORIES): ${[...disabled].join(', ') || 'none'}`);
console.log(`Interaction handlers loaded: ${interactionCount} from ${interactionFiles.length} files`);
if (scopedCount > 100) errors.push(`Too many slash commands in scope: ${scopedCount} > 100`);
if (errors.length > 0) {
  console.error('VALIDATION ERRORS:');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log('VALIDATION PASSED');
