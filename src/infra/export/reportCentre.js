// Report Centre: one selection and document-control model for every export
// (Wi-Fi engineering DOCX, Wi-Fi cabling workbook / presentation, cellular
// PDFs, workbooks and presentation). It is stored on the project
// (plan.reportCentre) and travels inside the frozen report snapshot. The
// existing export entry points keep working: missing fields fall back to the
// legacy per-network report settings (plan.cellularReport).
//
// No customer branding is built in: company, logo and references are only
// what the user enters.

export const PAGE_SIZES = Object.freeze({
  A4: Object.freeze({ id: "A4", label: "A4 landscape", widthPt: 841.89, heightPt: 595.28 }),
  A3: Object.freeze({ id: "A3", label: "A3 landscape", widthPt: 1190.55, heightPt: 841.89 }),
});

export const CONFIDENTIALITY = Object.freeze({
  none: "",
  internal: "Internal use only.",
  confidential: "Confidential. Not to be copied or passed to third parties without written permission.",
  customer: "Prepared for the named customer only.",
});

/** Optional sections a document may include; documents ignore sections they do not have. */
export const REPORT_SECTIONS = Object.freeze([
  { id: "documentControl", label: "Document control page" },
  { id: "summary", label: "Project summary" },
  { id: "floorPlans", label: "Floor plans and equipment" },
  { id: "schematics", label: "Trunking diagram" },
  { id: "rfDistribution", label: "BTS to antenna RF distribution schematic" },
  { id: "designPredictionMaps", label: "2D prediction maps in design report" },
  { id: "coverageMaps", label: "Coverage maps per floor" },
  { id: "roomStatistics", label: "Room statistics" },
  { id: "buildingSummary", label: "Building summary, histogram and CDF" },
]);
const SECTION_IDS = REPORT_SECTIONS.map((s) => s.id);

/** Every document the Report Centre can produce, by network. */
export const REPORT_CENTRE_DOCUMENTS = Object.freeze([
  { id: "wifi-report", network: "wifi", label: "Wi-Fi engineering report (DOCX)", format: "docx" },
  { id: "wifi-cabling-workbook", network: "wifi", label: "Wi-Fi cabling workbook", format: "xlsx" },
  { id: "wifi-cabling-presentation", network: "wifi", label: "Wi-Fi cabling presentation", format: "pptx" },
  { id: "design", network: "cellular", label: "Design Report PDF", format: "pdf" },
  { id: "coverage", network: "cellular", label: "Cellular coverage PDFs (per carrier and metric)", format: "pdf" },
  { id: "coverageBook", network: "cellular", label: "Frequency-wise prediction PDF", format: "pdf" },
  { id: "comparison", network: "cellular", label: "Cellular coverage comparison PDF", format: "pdf" },
  { id: "boq", network: "cellular", label: "Bill of quantities workbook", format: "xlsx" },
  { id: "link", network: "cellular", label: "Link budget workbook", format: "xlsx" },
  { id: "cableSchedule", network: "cellular", label: "RF cable schedule workbook", format: "xlsx" },
  { id: "compliance", network: "cellular", label: "Compliance workbook", format: "xlsx" },
  { id: "costing", network: "cellular", label: "Costing workbook", format: "xlsx" },
  { id: "feasibility", network: "cellular", label: "Feasibility presentation", format: "pptx" },
]);

const text = (v) => (typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim());
const LOGO = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

/**
 * Document control metadata with defaults. `legacy` is the older per-network
 * settings object (company, designer, address), used when a field is empty.
 */
export function documentMetadata(raw = {}, legacy = {}, projectName = "") {
  const m = raw || {};
  const confidentiality = Object.hasOwn(CONFIDENTIALITY, m.confidentiality) || m.confidentiality === "custom" ? m.confidentiality : "none";
  const selected = Array.isArray(m.sections) ? m.sections.map((id) => id === "threeDOverview" ? "designPredictionMaps" : id) : SECTION_IDS;
  const sections = SECTION_IDS.filter((id) => selected.includes(id));
  return {
    projectName: text(m.projectName) || text(projectName),
    projectRef: text(m.projectRef),
    customer: text(m.customer),
    site: text(m.site) || text(legacy.address),
    company: text(m.company) || text(legacy.company),
    documentRef: text(m.documentRef),
    revision: text(m.revision) || "A",
    revisionDate: text(m.revisionDate),
    revisionNote: text(m.revisionNote),
    revisions: Array.isArray(m.revisions)
      ? m.revisions.map((r) => ({ revision: text(r.revision), date: text(r.date), note: text(r.note), by: text(r.by) })).filter((r) => r.revision)
      : [],
    preparedBy: text(m.preparedBy) || text(legacy.designer),
    preparedDate: text(m.preparedDate),
    checkedBy: text(m.checkedBy),
    checkedDate: text(m.checkedDate),
    approvedBy: text(m.approvedBy),
    approvedDate: text(m.approvedDate),
    confidentiality,
    confidentialityText: confidentiality === "custom" ? text(m.confidentialityText) : CONFIDENTIALITY[confidentiality],
    pageSize: PAGE_SIZES[m.pageSize] ? m.pageSize : "A4",
    logo: typeof m.logo === "string" && LOGO.test(m.logo) ? m.logo : null,
    sections,
  };
}

/** Problems that stop an export (empty list = valid). */
export function metadataProblems(meta) {
  const out = [];
  if (meta.confidentiality === "custom" && !meta.confidentialityText) out.push("Enter the confidentiality notice text.");
  if (meta.checkedBy && !meta.preparedBy) out.push("A checked document needs a preparer.");
  if (meta.approvedBy && !meta.checkedBy) out.push("An approved document needs a checker.");
  for (const [field, label] of [["revisionDate", "revision"], ["preparedDate", "prepared"], ["checkedDate", "checked"], ["approvedDate", "approved"]])
    if (meta[field] && !/^\d{4}-\d{2}-\d{2}$/.test(meta[field])) out.push(`Enter the ${label} date as YYYY-MM-DD.`);
  if (meta.revision.length > 12) out.push("Keep the revision code to 12 characters.");
  return out;
}

export const sectionOn = (meta, id) => !meta?.sections || meta.sections.includes(id);

/** Rows of the document control table (label, value), only fields with content. */
export function documentControlRows(meta, { title = "", snapshotKey = null, generatedAt = null } = {}) {
  const sign = (by, date) => [by, date].filter(Boolean).join(", ");
  return [
    ["Document", title],
    ["Project", meta.projectName],
    ["Project reference", meta.projectRef],
    ["Customer", meta.customer],
    ["Site", meta.site],
    ["Prepared by (company)", meta.company],
    ["Document reference", meta.documentRef],
    ["Revision", [meta.revision, meta.revisionDate, meta.revisionNote].filter(Boolean).join(" | ")],
    ["Prepared", sign(meta.preparedBy, meta.preparedDate)],
    ["Checked", sign(meta.checkedBy, meta.checkedDate)],
    ["Approved", sign(meta.approvedBy, meta.approvedDate)],
    ["Export snapshot", snapshotKey || ""],
    ["Generated", generatedAt || ""],
    ["Confidentiality", meta.confidentialityText],
  ].filter(([, value]) => value);
}

/**
 * The unified selection of one export: documents across networks, carriers,
 * floors, metrics, document control and packaging. Legacy cellular and Wi-Fi
 * callers pass their own fields; this keeps one shape for the snapshot.
 */
export const reportDocumentIds = (ids) => [...new Set((ids ?? []).map((id) => id === "schematic" ? "design" : id))];

export function reportCentreSelection(raw = {}, plan = {}) {
  const known = new Set(REPORT_CENTRE_DOCUMENTS.map((d) => d.id));
  const documents = reportDocumentIds(raw.documents);
  const unknown = documents.filter((d) => !known.has(d));
  if (unknown.length) throw Error(`Unknown report document: ${unknown.join(", ")}.`);
  const floors = new Set((plan.floors || []).map((f) => f.id));
  const floorIds = [...new Set(raw.floorIds || [])];
  const missing = floorIds.filter((id) => !floors.has(id));
  if (missing.length) throw Error(`Selected floor is no longer in this project: ${missing.join(", ")}.`);
  return {
    documents,
    networks: [...new Set(documents.map((d) => REPORT_CENTRE_DOCUMENTS.find((x) => x.id === d).network))],
    cellular: documents.filter((d) => REPORT_CENTRE_DOCUMENTS.find((x) => x.id === d).network === "cellular"),
    wifi: documents.filter((d) => REPORT_CENTRE_DOCUMENTS.find((x) => x.id === d).network === "wifi"),
    floorIds,
    carrierIds: [...new Set(raw.carrierIds || [])],
    metrics: raw.metrics === undefined ? ["rsrp"] : [...new Set(raw.metrics)],
    profile: raw.profile === "internal" ? "internal" : "customer",
    bundle: Boolean(raw.bundle),
    allowPartial: Boolean(raw.allowPartial),
  };
}
