#!/usr/bin/env node
/**
 * Fail when an internal Markdown link or anchor in the repo does not resolve,
 * or when a Markdown file contains unresolved merge-conflict markers.
 *
 * Adapted from nexestate/scripts/check-doc-links.mjs and
 * echo-gate/scripts/check_doc_links.py (zero-dependency Node ESM).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".repowise",
  ".next",
  "dist",
  "coverage",
  ".pnpm-store",
]);

const FENCE_RE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const LINK_RE = /!?\[[^\]]*\]\(\s*([^)\s]+)/g;
const HEADING_RE = /^#{1,6}\s+(.+?)\s*#*\s*$/gm;
const CONFLICT_START_END_RE = /^(?:<{7}|>{7})(?:\s|$)/;
const EXPLICIT_ANCHOR_RE = /<a\s+(?:id|name)=["']([^"']+)["']/gi;

function slugify(text) {
  const stripped = text
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .trim()
    .toLowerCase();
  let out = "";
  for (const ch of stripped) {
    if (/[\p{L}\p{N}_-]/u.test(ch)) {
      out += ch;
    } else if (/\s/.test(ch)) {
      out += "-";
    }
  }
  return out;
}

function listMarkdownFiles() {
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.md"],
      { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out
      .split("\0")
      .filter(Boolean)
      .filter((rel) => !rel.split("/").some((part) => SKIP_DIRS.has(part)))
      .map((rel) => path.join(ROOT, rel))
      .filter((p) => fs.existsSync(p) && !fs.lstatSync(p).isSymbolicLink());
  } catch {
    const found = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith(".md")) found.push(full);
      }
    }
    walk(ROOT);
    return found;
  }
}

function collectAnchors(filePath, cache) {
  if (cache.has(filePath)) return cache.get(filePath);
  const anchors = new Set();
  if (filePath.toLowerCase().endsWith(".md")) {
    const raw = fs.readFileSync(filePath, "utf8");
    const body = raw.replace(FENCE_RE, "").replace(INLINE_CODE_RE, "");
    const counts = new Map();
    for (const match of body.matchAll(HEADING_RE)) {
      const base = slugify(match[1]);
      if (!base) continue;
      const count = counts.get(base) ?? 0;
      counts.set(base, count + 1);
      anchors.add(count ? `${base}-${count}` : base);
    }
    for (const match of raw.matchAll(EXPLICIT_ANCHOR_RE)) {
      anchors.add(match[1]);
    }
  }
  cache.set(filePath, anchors);
  return anchors;
}

function displayPath(filePath) {
  const rel = path.relative(ROOT, filePath);
  return rel.startsWith("..") ? filePath : rel;
}

function main(argv) {
  const files =
    argv.length > 0
      ? argv.map((a) => path.resolve(ROOT, a))
      : listMarkdownFiles();
  const anchorCache = new Map();
  const errors = [];

  for (const filePath of files) {
    if (!fs.existsSync(filePath)) {
      errors.push(`${displayPath(filePath)}: file not found`);
      continue;
    }

    const raw = fs.readFileSync(filePath, "utf8");
    const stripped = raw.replace(FENCE_RE, (block) =>
      block
        .split("\n")
        .map(() => "")
        .join("\n"),
    );
    const lines = stripped.split("\n");

    const conflictLines = [];
    lines.forEach((line, idx) => {
      if (CONFLICT_START_END_RE.test(line.replace(INLINE_CODE_RE, ""))) {
        conflictLines.push(idx + 1);
      }
    });
    if (conflictLines.length > 0) {
      lines.forEach((line, idx) => {
        if (line === "=======") conflictLines.push(idx + 1);
      });
      for (const ln of [...new Set(conflictLines)].sort((a, b) => a - b)) {
        errors.push(
          `${displayPath(filePath)}:${ln}: unresolved merge conflict marker`,
        );
      }
    }

    lines.forEach((line, idx) => {
      const cleanLine = line.replace(INLINE_CODE_RE, "");
      for (const match of cleanLine.matchAll(LINK_RE)) {
        const link = match[1];
        if (/^(https?:|mailto:|tel:)/i.test(link)) continue;
        const hashIdx = link.indexOf("#");
        const targetPart = hashIdx === -1 ? link : link.slice(0, hashIdx);
        const fragment = hashIdx === -1 ? "" : link.slice(hashIdx + 1);
        const target = targetPart
          ? path.resolve(path.dirname(filePath), targetPart)
          : filePath;

        if (!fs.existsSync(target)) {
          errors.push(
            `${displayPath(filePath)}:${idx + 1}: missing ${targetPart || path.basename(filePath)}`,
          );
          continue;
        }
        if (fragment) {
          const anchors = collectAnchors(target, anchorCache);
          if (!anchors.has(fragment)) {
            errors.push(
              `${displayPath(filePath)}:${idx + 1}: no anchor #${fragment} in ${displayPath(target)}`,
            );
          }
        }
      }
    });
  }

  if (errors.length > 0) {
    console.error("Broken documentation links:");
    for (const err of errors) {
      console.error(`  ${err}`);
    }
    return 1;
  }

  console.log(
    `[docs:links] ${files.length} markdown files checked; links resolve and no conflict markers remain.`,
  );
  return 0;
}

process.exit(main(process.argv.slice(2)));
