import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));
const forbidden = [
    /\bsaveChatConditional\b/,
    /\bsaveChat\s*\(/,
    /\bchat_metadata\b/,
    /\bchat\s*\.\s*(?:push|pop|shift|unshift|splice)\s*\(/,
    /\bchat\s*\.\s*length\s*=/,
];

async function sourceFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...await sourceFiles(path));
        else if (entry.isFile() && entry.name.endsWith('.js')) files.push(path);
    }
    return files;
}

test('production source contains no transcript save or mutation pathways', async () => {
    const files = await sourceFiles(sourceRoot);
    for (const path of files) {
        const source = await readFile(path, 'utf8');
        for (const pattern of forbidden) {
            assert.equal(pattern.test(source), false, `${path} contains forbidden transcript operation: ${pattern}`);
        }
    }
});
