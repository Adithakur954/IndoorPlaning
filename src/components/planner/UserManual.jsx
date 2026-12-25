// Export › User manual: the manual (content/userManual.js) in a window with its
// chapters on the left and a search, and "Download" as one HTML page that a
// browser can print or save as PDF.
import React, { useMemo, useRef, useState } from "react";
import { Button, Dialog } from "../ui/Controls.jsx";
import { MANUAL_TITLE, manualFor } from "../../content/userManual.js";

// ---- the manual's few marks -> blocks ---------------------------------------
export function manualBlocks(text) {
  const blocks = [];
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    if (!line) { blocks.push(null); continue; }
    const last = blocks[blocks.length - 1];
    const bullet = line.match(/^- (.*)$/), step = line.match(/^\d+\. (.*)$/), tip = line.match(/^> (.*)$/);
    const type = bullet ? "ul" : step ? "ol" : tip ? "tip" : "p";
    const content = (bullet || step || tip)?.[1] ?? line;
    if ((type === "ul" || type === "ol") && last?.type === type) last.items.push(content);
    else blocks.push({ type, items: [content] });
  }
  return blocks.filter(Boolean);
}

const INLINE = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
function Inline({ text }) {
  return String(text).split(INLINE).map((part, i) =>
    part.startsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong>
      : part.startsWith("*") && part.endsWith("*") && part.length > 2 ? <em key={i}>{part.slice(1, -1)}</em>
        : part);
}
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const inlineHtml = (s) => escapeHtml(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*]+)\*/g, "<em>$1</em>");

function Body({ text }) {
  return manualBlocks(text).map((block, i) => {
    if (block.type === "ul") return <ul key={i}>{block.items.map((item, j) => <li key={j}><Inline text={item} /></li>)}</ul>;
    if (block.type === "ol") return <ol key={i}>{block.items.map((item, j) => <li key={j}><Inline text={item} /></li>)}</ol>;
    if (block.type === "tip") return <p key={i} className="manual-tip"><Inline text={block.items[0]} /></p>;
    return <p key={i}><Inline text={block.items[0]} /></p>;
  });
}

/** The manual as one standalone HTML page (for Download). */
export function manualHtml(chapters, subtitle = "") {
  const body = chapters.map((chapter) => `<h2 id="${chapter.id}">${escapeHtml(chapter.title)}</h2>` + chapter.sections.map((section) =>
    `<h3>${escapeHtml(section.title)}</h3>` + manualBlocks(section.body).map((block) =>
      block.type === "ul" || block.type === "ol"
        ? `<${block.type}>${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join("")}</${block.type}>`
        : `<p${block.type === "tip" ? ' class="tip"' : ""}>${inlineHtml(block.items[0])}</p>`).join("")).join("")).join("");
  const toc = chapters.map((chapter) => `<li><a href="#${chapter.id}">${escapeHtml(chapter.title)}</a></li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(MANUAL_TITLE)}</title>
<style>body{font:15px/1.55 "Segoe UI",Arial,sans-serif;color:#1f2937;max-width:860px;margin:32px auto;padding:0 24px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:20px;margin:32px 0 8px;padding-top:8px;border-top:1px solid #dce7e2;color:#0f4f4a}
h3{font-size:16px;margin:18px 0 6px}li{margin:3px 0}.tip{background:#ecfdf5;border-left:3px solid #0f766e;padding:8px 12px}
.sub{color:#6b7280;margin:0 0 20px}nav ol{columns:2}@media print{nav{display:none}h2{break-before:page;border:0}}</style></head>
<body><h1>${escapeHtml(MANUAL_TITLE)}</h1><p class="sub">${escapeHtml(subtitle)}</p><nav><ol>${toc}</ol></nav>${body}</body></html>`;
}

const matches = (section, query) => !query || `${section.title}\n${section.body}`.toLowerCase().includes(query);

export default function UserManual({ workspace, onClose, version = "" }) {
  const [scope, setScope] = useState(workspace ? "project" : "all");
  const [query, setQuery] = useState("");
  const content = useRef(null);
  const chapters = useMemo(() => manualFor(scope === "project" ? workspace : null), [scope, workspace]);
  const q = query.trim().toLowerCase();
  const shown = chapters.map((chapter) => ({ ...chapter, sections: chapter.sections.filter((s) => matches(s, q) || chapter.title.toLowerCase().includes(q)) }))
    .filter((chapter) => chapter.sections.length);
  const label = workspace === "cellular" ? "Cellular" : workspace === "wifi" ? "Wi-Fi" : "";
  const download = () => {
    const subtitle = [scope === "project" && label ? `${label} projects` : "Wi-Fi and cellular projects", version && `version ${version}`].filter(Boolean).join(" · ");
    const blob = new Blob([manualHtml(chapters, subtitle)], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Indoor Planner user manual.html";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const go = (id) => content.current?.querySelector(`[data-chapter="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <Dialog open title="User manual" onClose={onClose} className="user-manual-dialog max-w-[1100px]! w-[94vw]!"
      footer={<>
        <Button onClick={download} className="mr-auto" data-manual-download>Download (HTML, printable)</Button>
        <Button onClick={onClose}>Close</Button>
      </>}>
      <div className="user-manual" data-user-manual>
        <aside className="user-manual-nav">
          <input type="search" placeholder="Search the manual" aria-label="Search the manual" value={query} onChange={(e) => setQuery(e.target.value)} />
          {workspace && (
            <div className="segmented user-manual-scope" role="group" aria-label="Chapters shown">
              <button type="button" className={scope === "project" ? "active" : ""} aria-pressed={scope === "project"} onClick={() => setScope("project")}>{label} project</button>
              <button type="button" className={scope === "all" ? "active" : ""} aria-pressed={scope === "all"} onClick={() => setScope("all")}>All chapters</button>
            </div>
          )}
          <nav aria-label="Chapters">
            {shown.map((chapter) => <button key={chapter.id} type="button" onClick={() => go(chapter.id)}>{chapter.title}</button>)}
          </nav>
        </aside>
        <div className="user-manual-content" ref={content}>
          {shown.length ? shown.map((chapter) => (
            <section key={chapter.id} data-chapter={chapter.id}>
              <h2>{chapter.title}</h2>
              {chapter.sections.map((section) => (
                <article key={section.title}>
                  <h3>{section.title}</h3>
                  <Body text={section.body} />
                </article>
              ))}
            </section>
          )) : <p className="hint">Nothing in the manual matches “{query}”.</p>}
        </div>
      </div>
    </Dialog>
  );
}
