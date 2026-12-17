import test from "node:test";
import assert from "node:assert/strict";
import { COMPARED_BANDS, planForBand, radioFor, switchWifiBand } from "../src/utils/bandVariants.js";

const plan = {
  floors: [],
  apProfiles: [
    {
      id: "p",
      name: "P",
      bands: {
        2.4: { txPowerDbm: 18, gainDbi: 4, channel: 6, widthMHz: 20 },
        5: { txPowerDbm: 20, gainDbi: 4.5, channel: 36, widthMHz: 40 },
      },
    },
  ],
  sources: [
    { id: "a", kind: "wifi", profileId: "p", x: 1, z: 2, heightM: 2.5, band: "5", freqMHz: 5180 },
    { id: "b", kind: "cellular", x: 3, z: 3 },
  ],
};

test("the same AP is placed on each band with that band's radio settings", () => {
  assert.deepEqual(COMPARED_BANDS, ["2.4", "5"]);
  const low = planForBand(plan, "2.4").sources;
  const high = planForBand(plan, "5").sources;
  assert.equal(low.length, 1); // only Wi-Fi sources take part
  assert.deepEqual([low[0].x, low[0].z, low[0].heightM], [1, 2, 2.5]);
  assert.deepEqual([low[0].freqMHz, low[0].channel, low[0].txPowerDbm, low[0].bandwidthMHz], [2437, 6, 18, 20]);
  assert.deepEqual([high[0].freqMHz, high[0].channel, high[0].bandwidthMHz], [5180, 36, 40]);
  assert.equal(low[0].band, "2.4");
  assert.equal("assumed" in low[0], false);
});

test("a profile without a radio on the band falls back to marked defaults", () => {
  const p = { ...plan, apProfiles: [{ id: "p", name: "P", bands: { 5: plan.apProfiles[0].bands[5] } }] };
  const r = radioFor(p, p.sources[0], "2.4");
  assert.equal(r.assumed, true);
  assert.equal(r.channel, 6);
});

test("switching every AP to another band and back gives the same plan stamp", async () => {
  const { switchWifiBand, wifiBandKey } = await import("../src/utils/bandVariants.js");
  const { planStamp } = await import("../src/utils/savedResults.js");
  // the AP has its own 5 GHz settings (not the profile's): they must come back exactly
  const own = { ...plan, sources: [{ ...plan.sources[0], txPowerDbm: 14, channel: 44, freqMHz: 5220 }, plan.sources[1]] };
  assert.equal(wifiBandKey(own), "5");
  const low = switchWifiBand(own, "2.4");
  assert.equal(wifiBandKey(low), "2.4");
  assert.deepEqual([low.sources[0].freqMHz, low.sources[0].txPowerDbm, low.sources[0].x], [2437, 18, 1]);
  assert.notEqual(planStamp(low), planStamp(own));
  const back = switchWifiBand(low, "5");
  assert.deepEqual([back.sources[0].freqMHz, back.sources[0].txPowerDbm, back.sources[0].channel], [5220, 14, 44]);
  assert.equal(planStamp(back), planStamp(own)); // its saved 5 GHz prediction is current again
  // and the 2.4 GHz settings are remembered too
  assert.equal(planStamp(switchWifiBand(back, "2.4")), planStamp(low));
  assert.equal(switchWifiBand(own, "5"), own); // already on the band: unchanged
});

test("an AP without a band field gets it back without one", async () => {
  const { switchWifiBand } = await import("../src/utils/bandVariants.js");
  const { planStamp } = await import("../src/utils/savedResults.js");
  const { band, ...noBand } = plan.sources[0]; // eslint-disable-line no-unused-vars
  const p0 = { ...plan, sources: [noBand] };
  const back = switchWifiBand(switchWifiBand(p0, "2.4"), "5");
  assert.equal("band" in back.sources[0], false);
  assert.equal(planStamp(back), planStamp(p0));
});

test("the legend shows the Wi-Fi band switch with the bands that need no run marked", async () => {
  await import("./helpers/jsx.js");
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const MapLegend = (await import("../src/components/planner/MapLegend.jsx")).default;
  const html = renderToStaticMarkup(React.createElement(MapLegend, {
    workspace: "wifi", provenance: "rt", heatmap: true, kpiOnMap: true, metric: "rssi",
    predictionRanges: [{ min: -70, max: Infinity, color: "#ff00ff" }],
    wifiBand: { current: "5", options: [{ band: "2.4", ready: true }, { band: "5", ready: false }], onSwitch: () => {} },
  }));
  assert.match(html, /2\.4 GHz \u2713/);
  assert.match(html, /aria-pressed="true"[^>]*>5 GHz</);
});

test("each band's optimisation starts from all your APs, moved to that band", async () => {
  const { bandPlan, reuseSettings } = await import("../src/hooks/useApOptimization.js");
  const { bandStamp } = await import("../src/utils/savedResults.js");
  // four APs, all set to 5 GHz (as in a 5 GHz design)
  const five = { ...plan, sources: [0, 1, 2, 3].map((i) => ({ ...plan.sources[0], id: `ap${i}`, x: i * 5 })) };
  const low = bandPlan(five, "2.4");
  const wifi = low.sources.filter((s) => s.kind === "wifi");
  assert.equal(wifi.length, 4); // none left out for being on "another band"
  assert.ok(wifi.every((s) => s.band === "2.4" && s.freqMHz < 3000));
  assert.deepEqual(wifi.map((s) => s.x), [0, 5, 10, 15]); // same places
  // the worker is told the band has APs of yours (not "plan it from nothing")
  assert.equal(reuseSettings(low, { bands: ["2.4"] }, "2.4").allowNewAps, false);
  // the 2.4 GHz result depends on these APs: moving one makes it out of date
  const moved = { ...five, sources: five.sources.map((s, i) => (i ? s : { ...s, x: 2 })) };
  assert.notEqual(bandStamp(bandPlan(moved, "2.4"), "2.4"), bandStamp(low, "2.4"));
});

test("switching to a band no profile has (6 GHz) uses marked defaults instead of failing", () => {
  const plan = { apProfiles: [], sources: [
    { id: "a", kind: "wifi", band: "5", freqMHz: 5180, channel: 36, txPowerDbm: 20 },
    { id: "b", kind: "wifi", band: "6", freqMHz: 6135, channel: 37, txPowerDbm: 20 },
  ] };
  const next = switchWifiBand(plan, "6");
  const a = next.sources.find((s) => s.id === "a");
  assert.equal(a.band, "6");
  assert.ok(a.freqMHz > 5925, "a 6 GHz frequency");
  assert.equal(radioFor(plan, plan.sources[0], "7").assumed, true, "an unknown band never throws");
});
