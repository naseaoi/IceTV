#!/usr/bin/env node
// 文档检查：断链与失效锚点、已不存在的源码路径、未登记到索引的文档、超出体积上限的文档
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const INDEX = 'docs/README.md';
const MAX_BYTES = 30 * 1024;
// 构建时生成、不入库的文件
const GENERATED = new Set(['public/sw.js', 'public/manifest.json']);
const SOURCE_PATH =
  /`((?:src|scripts|patches|public|updater)\/[^`\s*<>{}…]+\.[a-z]+)`/g;

// 按 GitHub 规则生成标题锚点，跳过代码块
function parse(text) {
  const anchors = new Set();
  const seen = new Map();
  const lines = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    lines.push([index + 1, line]);
    const heading = /^#{1,6}\s+(.*?)\s*#*$/.exec(line);
    if (!heading) return;
    const slug = heading[1]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\- ]/gu, '')
      .replace(/ /g, '-');
    const count = seen.get(slug) || 0;
    seen.set(slug, count + 1);
    anchors.add(count ? `${slug}-${count}` : slug);
  });
  return { anchors, lines };
}

const files = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.md'],
  { cwd: root, encoding: 'utf8' },
)
  .split('\0')
  .filter((file) => file && fs.existsSync(path.join(root, file)));

const pages = new Map(
  files.map((file) => [
    file,
    parse(fs.readFileSync(path.join(root, file), 'utf8')),
  ]),
);
const failures = [];
const indexed = new Set([INDEX]);

for (const [file, { lines }] of pages) {
  for (const [number, raw] of lines) {
    if (file.startsWith('docs/') || file === 'AGENTS.md') {
      for (const [, source] of raw.matchAll(SOURCE_PATH)) {
        if (!GENERATED.has(source) && !fs.existsSync(path.join(root, source))) {
          failures.push(`${file}:${number} 源码路径不存在：${source}`);
        }
      }
    }
    const line = raw.replace(/`[^`]*`/g, '');
    for (const [, target] of line.matchAll(/\]\(<?([^)\s>]+)>?[^)]*\)/g)) {
      if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(target)) continue;
      const [rawPath, rawAnchor] = target.split('#');
      const resolved = rawPath
        ? path.posix.join(path.posix.dirname(file), decodeURI(rawPath))
        : file;
      const anchor = rawAnchor && decodeURIComponent(rawAnchor).toLowerCase();
      if (file === INDEX) indexed.add(resolved);
      if (!fs.existsSync(path.join(root, resolved))) {
        failures.push(`${file}:${number} 链接目标不存在：${target}`);
      } else if (
        anchor &&
        pages.has(resolved) &&
        !pages.get(resolved).anchors.has(anchor)
      ) {
        failures.push(`${file}:${number} 锚点不存在：${target}`);
      }
    }
  }
}

for (const file of files.filter((name) => name.startsWith('docs/'))) {
  if (!indexed.has(file)) failures.push(`${file} 未登记到 ${INDEX}`);
  const size = fs.statSync(path.join(root, file)).size;
  if (size > MAX_BYTES) {
    failures.push(
      `${file} 为 ${Math.ceil(size / 1024)} KB，超过 ${MAX_BYTES / 1024} KB，按主题拆分`,
    );
  }
}

if (failures.length > 0) {
  console.error('文档检查未通过：');
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log(`文档检查通过（${files.length} 个文件）`);
