#!/usr/bin/env node
/**
 * 產生網站用的索引檔（不需安裝任何套件，Node 18+ 即可執行）
 *
 *   node tools/build-index.mjs
 *
 * 產出：
 *   blog/posts.json                     日誌列表（標題、日期、標籤、摘要）
 *   projects/java-practice/files.json   Java 練習原始碼清單
 *
 * GitHub Actions（.github/workflows/build-index.yml）會在 push 後自動執行，
 * 所以在 GitHub 網頁上直接新增 .md 也會自動更新列表。
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');

// ---------- 日誌 ----------
function parseFrontMatter(text) {
  text = text.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  let lastKey = null;
  for (const line of m[1].split('\n')) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && lastKey) {
      if (!Array.isArray(meta[lastKey])) meta[lastKey] = meta[lastKey] ? [meta[lastKey]] : [];
      meta[lastKey].push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    lastKey = kv[1];
    const v = kv[2].trim();
    meta[lastKey] = /^\[.*\]$/.test(v)
      ? v.slice(1, -1).split(',').map(s => unquote(s.trim())).filter(Boolean)
      : unquote(v);
  }
  return { meta, body: text.slice(m[0].length) };
}
const unquote = s => s.replace(/^['"]|['"]$/g, '');

function toPlainText(md) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#>*_`|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildPosts() {
  const dir = join(root, 'blog', 'posts');
  const posts = readdirSync(dir).filter(f => f.endsWith('.md')).map(file => {
    const { meta, body } = parseFrontMatter(readFileSync(join(dir, file), 'utf8'));
    const slug = file.replace(/\.md$/, '');
    const head = body.split(/<!--\s*more\s*-->/)[0];
    let excerpt = toPlainText(head);
    if (excerpt.length > 120) excerpt = excerpt.slice(0, 120) + '…';
    const tags = Array.isArray(meta.tags) ? meta.tags : meta.tags ? [meta.tags] : [];
    return {
      slug,
      title: meta.title || slug,
      date: String(meta.date || ''),
      category: Array.isArray(meta.category) ? meta.category[0] : meta.category || meta.categories || '',
      tags,
      cover: meta.index_img || '',
      excerpt
    };
  });
  posts.sort((a, b) => b.date.localeCompare(a.date));
  writeFileSync(join(root, 'blog', 'posts.json'), JSON.stringify(posts, null, 2) + '\n');
  console.log(`blog/posts.json：${posts.length} 篇`);
}

// ---------- Java 練習 ----------
function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
function buildJavaFiles() {
  const base = join(root, 'projects', 'java-practice');
  const files = walk(join(base, 'src'))
    .filter(p => p.endsWith('.java'))
    .map(p => relative(base, p).split(sep).join('/'))
    .sort();
  writeFileSync(join(base, 'files.json'), JSON.stringify(files, null, 2) + '\n');
  console.log(`projects/java-practice/files.json：${files.length} 個檔案`);
}

buildPosts();
buildJavaFiles();
