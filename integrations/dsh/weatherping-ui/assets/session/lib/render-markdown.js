/**
 * Lightweight, zero-dependency, XSS-safe Markdown renderer tailored for
 * WeatherPing's compact DSH session drawer.
 * Supports: headings (h1-h4 scaled down), paragraphs, bold, italic, strikethrough,
 * inline code, links (http/https only), fenced code blocks, blockquotes,
 * unordered/ordered lists, horizontal rules, and compact tables.
 * Tolerant of unclosed streaming fences/emphasis.
 */

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(raw) {
  let s = escapeHtml(raw);
  const codeSlots = [];
  // Protect inline code spans first
  s = s.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Links [label](https://...)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // Bold, italic, strikethrough
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  s = s.replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s).,，。！？；：]|$)/g, "$1<em>$2</em>");

  // Restore inline code
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSlots[Number(i)]);
  return s;
}

function isTableSeparator(line) {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

export function renderMarkdown(markdown) {
  if (!markdown) return "";
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (tolerant of unclosed fence while streaming)
    const fenceMatch = line.match(/^\s*```([\w-]*)\s*$/);
    if (fenceMatch) {
      const lang = escapeHtml(fenceMatch[1] || "");
      const codeLines = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre class="wp-md-pre"><code${lang ? ` data-lang="${lang}"` : ""}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr class="wp-md-hr" />');
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length);
      out.push(`<h${level} class="wp-md-h wp-md-h${level}">${renderInline(headingMatch[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote class="wp-md-quote">${qLines.map(renderInline).join("<br />")}</blockquote>`);
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${headers.map((_, idx) => `<td>${renderInline(r[idx] || "")}</td>`).join("")}</tr>`).join("")}</tbody>`;
      out.push(`<div class="wp-md-table-wrap"><table class="wp-md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*•]\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ul class="wp-md-list">${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol class="wp-md-list wp-md-ol">${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(?:```|#{1,4}\s|>\s?|[-*•]\s|\d+\.\s|(?:---|\*\*\*|___)\s*$)/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i++;
    }
    // A line excluded by the paragraph lookahead but not recognized as a
    // complete block (for example ```c++ or an empty heading) is plain text.
    // Always consume it: leaving i unchanged would freeze the whole drawer.
    if (pLines.length === 0) {
      pLines.push(lines[i]);
      i++;
    }
    out.push(`<p class="wp-md-p">${pLines.map(renderInline).join("<br />")}</p>`);
  }

  return out.join("\n");
}
