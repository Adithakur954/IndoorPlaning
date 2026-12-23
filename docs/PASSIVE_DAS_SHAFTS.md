# Passive DAS shafts and feeders

Use **Riser options** in the Cellular editor toolbar to place a Standard Riser, place a Multi-Port Riser, or create a building shaft. Multi-Port Risers support 2 to 64 channels, with presets for 2, 4, 6, 8, 12, 16, 24 and 32. An existing riser can open **Riser settings** to add channels or become the first entry of a building shaft.

## Shaft configuration

Set the shaft's floor range, add floor entries, and set their coordinates and transition heights from the building drawings. A generated position starts as proposed. Coordinates use the editor's shared building frame. When floors have different registrations, review the proposed coordinates on each floor before marking them verified. The shaft dialog saves its draft as one undoable edit. Channel settings show cable connections and protect occupied channels from removal or disabling.

## Route and review a feeder

Connect the source output and destination input. Select the cross-floor cable and choose **Preview shaft route**, then select a shaft and a free channel. Review the entry positions, route length and physical connector quantity before applying. Shaft entries are required on all crossed floors of a configured shaft. A route can terminate on any served floor. Use passive equipment to branch a feeder or connect two shafts on a shared floor.

For an existing riser cable with modeled joints, use **Review legacy shaft connections** to preview conversion of the complete chain. Supply the actual connector quantity and confirm whether the risers are routing points. The converted route recalculates RF losses and cable lengths.

## Saved data and RF

The project stores shaft records under `cellular.physicalShafts`, with floor entry geometry in `sources`. Cables remain the source of endpoint occupancy. A physical feeder uses a stable `continuousFeederId` shared by ordered logical route segments. Standalone risers store their channel list on their equipment record. Each shaft owns its common channel list across its floor entries.

Standard Risers keep `in` and `out`. Additional ports derive from permanent channel IDs. A legacy shaft with an explicit shared ID acquires a proposed shaft record when the project opens. Legacy cables and their modeled losses are preserved until the engineer applies a conversion. Spatial suggestions require explicit acceptance.

The shared RF contract represents each independent channel as a paired pass-through. This lets JavaScript, Rust and Python evaluate opposing runs through the same shaft, with attenuation computed over the cable geometry and connector losses applied at the physical ends. The cable schedule lists physical feeders and their logical segments, while BOQ totals add actual cable metres and connectors.

Automatic floor design allocates free channels in verified shafts with a verified entry on every crossed floor. A plan without that continuity reports the condition for review. Cable substitutions and endpoint changes for a continuous feeder are reviewed from its cable inspector. Copying equipment to a new floor creates independent riser ports and leaves existing multi-floor feeder routes on their original floors.
