// Structure of a report export snapshot (createReportSnapshot). The JSON copy
// in contracts/report/report-snapshot.schema.json is checked against this
// object by test/reportSnapshot.test.js.

const nullableString = { type: ["string", "null"] };

export const REPORT_SNAPSHOT_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://s-tracer.local/contracts/report/1/report-snapshot.schema.json",
  title: "Report export snapshot",
  description:
    "One frozen project revision with the prediction runs and report configuration selected for an export. snapshotKey is the canonical-JSON content hash of everything except capturedAt.",
  type: "object",
  required: ["version", "capturedAt", "snapshotKey", "project", "predictions", "reportConfig"],
  additionalProperties: false,
  properties: {
    version: { const: 1 },
    capturedAt: { type: "string", minLength: 1 },
    snapshotKey: { type: "string", pattern: "^[0-9a-f]{14}$" },
    project: {
      type: "object",
      required: ["plan"],
      properties: {
        id: { type: ["string", "number", "null"] },
        name: nullableString,
        updatedAt: nullableString,
        plan: {
          type: "object",
          required: ["floors"],
          properties: {
            floors: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string", minLength: 1 } } } },
            rooms: { type: "array" },
            sources: { type: "array" },
          },
        },
      },
    },
    predictions: {
      type: "object",
      required: ["wifi", "wifiRun", "cellular", "optimizer"],
      additionalProperties: false,
      properties: {
        wifi: { $ref: "#/$defs/reference" },
        wifiRun: {
          type: ["object", "null"],
          required: ["jobId"],
          properties: { jobId: { type: "string", minLength: 1 }, finishedAt: nullableString, result: { type: ["object", "null"] } },
        },
        cellular: { type: "object", additionalProperties: { $ref: "#/$defs/reference" } },
        optimizer: { type: ["object", "null"] },
      },
    },
    reportConfig: { type: ["object", "null"] },
  },
  $defs: {
    reference: {
      type: ["object", "null"],
      required: ["jobId", "finishedAt", "inputKey", "modelVersion", "stamp", "carrierId"],
      additionalProperties: false,
      properties: {
        jobId: { type: "string", minLength: 1 },
        finishedAt: nullableString,
        inputKey: nullableString,
        modelVersion: nullableString,
        stamp: nullableString,
        carrierId: nullableString,
      },
    },
  },
});
