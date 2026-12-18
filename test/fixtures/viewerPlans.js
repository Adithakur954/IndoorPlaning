// Synthetic offline-viewer fixtures: no customer plans, identities or measurements.
import { initialPlan } from "../../src/models/plan.js";
import { dasPlan } from "./predictionPlans.js";

export function viewerFixture(network) {
  const floors = [
    { id: "f0", name: "Ground", elevation: 0 },
    { id: "f1", name: "First", elevation: 4 },
    { id: "f2", name: "Second", elevation: 8 },
  ];
  const plan = network === "cellular" ? dasPlan() : initialPlan();
  plan.projectType = network;
  plan.floors = floors;
  plan.rooms = floors.map((f) => ({
    id: `room-${f.id}`,
    floorId: f.id,
    name: f.name,
    shape: "rectangle",
    x: 0,
    z: 0,
    width: 6,
    depth: 4,
    height: 3,
    material: "drywall",
  }));
  if (network === "cellular") {
    plan.sources.push({id:"cp",kind:"das",dasType:"coupler",name:"CP1",partId:"c10",floorId:"f0",x:1,z:1,heightM:2.7},
      {id:"cb",kind:"das",dasType:"combiner",name:"CB1",partId:"cm21",floorId:"f0",x:5,z:1,heightM:2.7});
    plan.sources.push(...["f0","f2"].map((floorId,i)=>({id:`riser-${i}`,kind:"das",dasType:"riser",name:`R${i+1}`,floorId,x:2+i*.4,z:2+i*.1,shaftId:"shaft-a",shaftName:"Shaft A"})));
    const antenna = plan.sources.find((s) => s.id === "a1");
    antenna.floorId = "f2";
    antenna.x = 2;
    antenna.z = 2;
    const splitter = plan.sources.find((s) => s.id === "sp");
    splitter.x = 2;
    splitter.z = 2;
    for (const s of plan.sources) {
      if (s.x > 6) s.x = 4;
      if (s.z > 4) s.z = 2;
    }
  } else {
    plan.sources = [
      {
        id: "ap",
        kind: "wifi",
        name: "AP1",
        floorId: "f2",
        x: 2,
        z: 2,
        heightM: 2.7,
        band: "5",
        freqMHz: 5180,
        txPowerDbm: 18,
        antennaGainDbi: 3,
      },
    ];
    plan.cabling = {
      risers: [{id:"riser-a",name:"Riser A",x:2,z:2}],
      racks: [{ id: "rack", name: "Rack 1", floorId: "f0", x: 2, z: 2 }],
    };
  }
  const ranges =
    network === "wifi"
      ? [
          { min: null, max: -60, color: "#2445cf" },
          { min: -60, max: -40, color: "#35ce65" },
          { min: -40, max: null, color: "#e94444" },
        ]
      : [
          { min: null, max: -100, color: "#2445cf" },
          { min: -100, max: -80, color: "#35ce65" },
          { min: -80, max: null, color: "#e94444" },
        ];
  const heatmaps = [];
  const variants = network === "wifi" ? ["current", "optimised"] : ["current"];
  for (const variant of variants)
    for (const band of network === "wifi" ? ["2.4", "5"] : ["lte", "nr"])
      for (const metric of network === "wifi"
        ? ["rssi", "snr"]
        : ["rsrp", "sinr"])
        for (const floor of floors) {
          const key = `${variant}-${band}-${metric}`,
            power = metric === "rssi" || metric === "rsrp";
          const activeRanges = power
            ? ranges
            : [
                { min: null, max: 10, color: "#2445cf" },
                { min: 10, max: 20, color: "#35ce65" },
                { min: 20, max: null, color: "#e94444" },
              ];
          const values = power
            ? [
                network === "wifi" ? -70 : -110,
                network === "wifi" ? -55 : -95,
                null,
                network === "wifi" ? -35 : -75,
                network === "wifi" ? -45 : -85,
                network === "wifi" ? -60 : -100,
              ]
            : [5, 15, null, 25, 20, 10];
          heatmaps.push({
            key,
            label: key,
            band,
            metric,
            variant,
            floorId: floor.id,
            xCentersM: [1, 3, 5],
            zCentersM: [1, 3],
            cellSizeM: 2,
            values: [values.slice(0, 3), values.slice(3)],
            colorOf: (v) =>
              v < activeRanges[1].min
                ? [36, 69, 207]
                : v < activeRanges[2].min
                  ? [53, 206, 101]
                  : [233, 68, 68],
            grid: {
              nx: 3,
              values,
              weights: [16, 16, 16, 16, 16, 0],
              cellSizeM: 2,
            },
            mask: [true, true, true, true, true, false],
            ranges: activeRanges,
            ...(network === "cellular"
              ? {
                  carrierId: band,
                  carrierLabel:
                    band === "lte" ? "Operator A LTE B3" : "Operator B NR n78",
                  frequencyMHz: band === "lte" ? 1800 : 3500,
                }
              : {}),
            legend: activeRanges
              .map((r) => ({
                ...r,
                label: String(r.min ?? "below"),
                areaM2: 4,
              }))
              .reverse(),
            legendStats: {
              evaluatedAreaM2: 20,
              noSignalAreaM2: 4,
              unit: power ? "dBm" : "dB",
              cumulative: network === "cellular",
              smooth: true,
            },
          });
        }
  const wifiRoutes =
    network === "wifi"
      ? [
          {
            apId: "ap",
            apName: "AP1",
            floorId: "f2",
            rackId: "rack",
            riserId: "riser-a",
            permanentLinkM: 12,
            route3d: {
              points: [
                { x: 2, y: 1, z: 2, floorId: "f0" },
                { x: 2, y: 10.7, z: 2, floorId: "f2" },
              ],
              estimated: false,
            },
          },
        ]
      : [];
  const wifiDesigns =
    network === "wifi"
      ? ["2.4", "5"].map((band) => ({
          band,
          sources: [
            {
              ...plan.sources[0],
              id: `opt-${band}`,
              name: "AP2",
              band,
              x: 3,
              origin: "optimized",
            },
          ],
        }))
      : [];
  return {
    plan,
    options: {
      network,
      name: `${network === "wifi" ? "Wi-Fi" : "Cellular DAS"} synthetic viewer`,
      heatmaps,
      wifiRoutes,
      wifiDesigns,
      antennaPowers:network==="cellular"?new Map([
        ["a1",[{carrierId:"lte",carrier:"Operator A LTE B3",operator:"Operator A",sector:"S1",portDbm:3,eirpDbm:8},{carrierId:"nr",carrier:"Operator B NR n78",operator:"Operator B",sector:"S2",portDbm:13,eirpDbm:18}]],
        ["a2",[{carrierId:"lte",carrier:"Operator A LTE B3",operator:"Operator A",sector:"S1",portDbm:9,eirpDbm:12},{carrierId:"nr",carrier:"Operator B NR n78",operator:"Operator B",sector:"S2",portDbm:-3,eirpDbm:2}]],
        ["a3",[{carrierId:"lte",carrier:"Operator A LTE B3",operator:"Operator A",sector:"S1",portDbm:null,eirpDbm:null}]],
      ]):new Map(),
    },
  };
}
