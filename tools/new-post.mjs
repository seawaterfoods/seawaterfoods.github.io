#!/usr/bin/env node
/**
 * 新增一篇日誌並更新索引
 *
 *   node tools/new-post.mjs <檔名> "<標題>" [標籤1,標籤2] [分類]
 *
 * 範例：
 *   node tools/new-post.mjs Spring-Security-1 "Spring Security 入門(一)" "Spring,Java" Spring
 *
 * 會建立 blog/posts/<檔名>.md，接著執行 build-index 更新 blog/posts.json。
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const [slug, title, tags = '', category = ''] = process.argv.slice(2);

if (!slug || !title) {
  console.error('用法：node tools/new-post.mjs <檔名> "<標題>" [標籤1,標籤2] [分類]');
  process.exit(1);
}
if (!/^[\w.-]+$/.test(slug)) {
  console.error('檔名只能使用英數字、底線、點與連字號（會出現在網址中）');
  process.exit(1);
}
const file = join(root, 'blog', 'posts', slug + '.md');
if (existsSync(file)) {
  console.error('檔案已存在：' + file);
  process.exit(1);
}

const pad = n => String(n).padStart(2, '0');
const d = new Date();
const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const tagList = tags.split(',').map(s => s.trim()).filter(Boolean);

writeFileSync(file, `---
title: ${title}
date: ${date}
${category ? `category: ${category}\n` : ''}tags: [${tagList.join(',')}]
---

這裡寫摘要，會顯示在日誌列表。

<!-- more -->

## 內容

圖片請放在 blog/img/，以 \`![](img/檔名.png)\` 引用。
`);
console.log('已建立 ' + file);
execFileSync(process.execPath, [join(root, 'tools', 'build-index.mjs')], { stdio: 'inherit' });
