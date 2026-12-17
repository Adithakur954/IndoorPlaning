// The same plan with every Wi-Fi AP on one band, for the 2.4 GHz vs 5 GHz
// comparison. Positions, heights and walls stay the same; only the radio
// settings change (taken from the AP's own profile, else assumed defaults).
import { channelCenterMHz, getProfiles } from "../config/apProfiles.js";

export const COMPARED_BANDS = ["2.4", "5"];
const FALLBACK = {
  "2.4": { txPowerDbm: 20, gainDbi: 3, channel: 6, widthMHz: 20 },
  5: { txPowerDbm: 20, gainDbi: 3, channel: 36, widthMHz: 20 },
  // 6 GHz: channel 37 (a preferred scanning channel, 6135 MHz)
  6: { txPowerDbm: 20, gainDbi: 3, channel: 37, widthMHz: 20 },
};

export function radioFor(plan, source, band) {
  const profiles = getProfiles(plan);
  const profile = profiles.find((p) => p.id === source.profileId) || profiles[0];
  const cfg = profile?.bands?.[band];
  // a band with no default of its own (an unexpected value on an AP) takes the 5 GHz defaults, marked assumed,
  // so the band switch never fails on it
  const c = cfg || FALLBACK[band] || FALLBACK[5];
  return {
    profileId: profile?.id,
    band: String(band),
    technology: "Wi-Fi",
    antennaPattern: "omni",
    txPowerDbm: Number(c.txPowerDbm),
    antennaGainDbi: Number(c.gainDbi || 0),
    freqMHz: channelCenterMHz(band, c.channel),
    channel: Number(c.channel),
    bandwidthMHz: Number(c.widthMHz),
    assumed: !cfg, // the profile has no radio on this band: defaults were used
  };
}

export function planForBand(plan, band) {
  const sources = plan.sources
    .filter((s) => s.kind === "wifi")
    .map((s) => {
      const { assumed, ...fields } = radioFor(plan, s, band); // eslint-disable-line no-unused-vars
      return { ...s, ...fields };
    });
  return { ...plan, sources };
}

export const bandsAssumed = (plan, band) =>
  plan.sources.some((s) => s.kind === "wifi" && radioFor(plan, s, band).assumed);

// ---- Band switch (Wi-Fi prediction) ------------------------------------------------------------
// The band an AP is on: its own `band`, else its frequency.
export const bandOfSource = (s) =>
  s.band != null && s.band !== "" ? String(s.band)
    : Number(s.freqMHz) < 3000 ? "2.4" : Number(s.freqMHz) < 5925 ? "5" : "6";

// The bands the plan's Wi-Fi APs are on now, e.g. "5" or "2.4+5" (mixed); "" with no AP.
export const wifiBandKey = (plan) =>
  [...new Set((plan.sources || []).filter((s) => s.kind === "wifi").map(bandOfSource))]
    .sort((a, b) => Number(a) - Number(b))
    .join("+");

// The fields of an AP that change with its band. Position, height, model, pattern and name do not.
const RADIO_FIELDS = ["band", "freqMHz", "channel", "bandwidthMHz", "txPowerDbm", "antennaGainDbi"];
const radioOf = (s) => Object.fromEntries(RADIO_FIELDS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));

// Every Wi-Fi AP moved to `band`. The radio settings an AP had on the band it leaves are kept in
// `radios[thatBand]` and used again when it comes back, so switching 5 → 2.4 → 5 gives exactly the plan
// you started with (and its saved prediction is current again). An AP never on `band` before gets the
// band's radio from its AP profile (else the marked defaults, see radioFor).
export function switchWifiBand(plan, band) {
  const target = String(band);
  let changed = false;
  const sources = plan.sources.map((s) => {
    if (s.kind !== "wifi") return s;
    const from = bandOfSource(s);
    if (from === target) return s;
    changed = true;
    const kept = s.radios?.[target];
    const radio = kept || radioOf(radioFor(plan, s, target));
    const next = { ...s, radios: { ...(s.radios || {}), [from]: radioOf(s) } };
    // a field the AP did not have on that band is left out again (not carried over from this band)
    for (const k of RADIO_FIELDS) {
      if (k in radio) next[k] = radio[k];
      else delete next[k];
    }
    if (!kept) next.band = target;
    return next;
  });
  return changed ? { ...plan, sources } : plan;
}

// The plan one band is predicted or optimised on. An access point is a dual-band radio: the APs you placed on
// 5 GHz are the same APs on 2.4 GHz, at the same places. So every band starts from ALL your APs, each with its
// own settings on that band (remembered by the band switch, else its AP profile's radio for the band), and each
// marked with the band. (The optimiser used to count only the APs set to the band it planned, so a band your
// APs were not set to was planned from an empty building and asked for more APs than the other.)
export function bandPlan(plan, band) {
  const p = switchWifiBand(plan, band);
  return { ...p, sources: p.sources.map((s) => (s.kind === "wifi" ? { ...s, band: bandOfSource(s) } : s)) };
}
