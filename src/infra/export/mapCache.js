// Saved prediction results pinned for one export. Every job and map file is
// fetched at most once per export and kept (frozen) in memory before any
// document is written, so a run replaced or deleted on the service while the
// export is building cannot change or remove what the documents show.

const freeze = (value) => {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
};

export function createExportMapCache({ getSimulation, getMap }) {
  const jobs = new Map();
  const maps = new Map();
  const counts = { jobRequests: 0, mapRequests: 0, jobHits: 0, mapHits: 0 };
  return {
    job(jobId) {
      if (jobs.has(jobId)) counts.jobHits++;
      else {
        counts.jobRequests++;
        jobs.set(jobId, Promise.resolve(getSimulation(jobId)).then(freeze));
      }
      return jobs.get(jobId);
    },
    map(jobId, file) {
      const key = `${jobId}\u0000${file}`;
      if (maps.has(key)) counts.mapHits++;
      else {
        counts.mapRequests++;
        maps.set(key, Promise.resolve(getMap(jobId, file)).then(freeze));
      }
      return maps.get(key);
    },
    stats: () => ({ ...counts, jobs: jobs.size, maps: maps.size }),
    clear() {
      jobs.clear();
      maps.clear();
    },
  };
}
