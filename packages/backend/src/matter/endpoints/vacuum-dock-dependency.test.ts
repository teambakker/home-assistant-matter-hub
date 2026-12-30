import type {
  HomeAssistantEntityRegistry,
  HomeAssistantEntityState,
} from "@home-assistant-matter-hub/common";
import { describe, expect, it } from "vitest";
import { BridgeDataProvider } from "../../services/bridges/bridge-data-provider.js";
import { BridgeRegistry } from "../../services/bridges/bridge-registry.js";
import type { HomeAssistantRegistry } from "../../services/home-assistant/home-assistant-registry.js";
import { UserComposedEndpoint } from "./composed/user-composed-endpoint.js";
import { LegacyEndpoint } from "./legacy/legacy-endpoint.js";
import { ServerModeVacuumEndpoint } from "./server-mode-vacuum-endpoint.js";

const vacuum = "vacuum.robot";
const status = "sensor.renamed_status";
const light = "light.robot";

function registry(featureFlags = {}) {
  const entities = Object.fromEntries(
    [vacuum, status, light].map((id) => [
      id,
      {
        entity_id: id,
        device_id: "robot",
        platform: "roborock",
        translation_key: id === status ? "status" : undefined,
        unique_id: id,
        categories: {},
        has_entity_name: false,
        id,
        original_name: id,
      } as HomeAssistantEntityRegistry,
    ]),
  );
  const states = Object.fromEntries(
    [vacuum, status, light].map((id) => [
      id,
      {
        entity_id: id,
        state: id === status ? "charging" : "docked",
        context: { id },
        last_changed: "2026-01-01T00:00:00Z",
        last_updated: "2026-01-01T00:00:00Z",
        attributes:
          id === vacuum
            ? { supported_features: 15, rooms: { "1": "Room" } }
            : { supported_color_modes: ["onoff"] },
      } as unknown as HomeAssistantEntityState,
    ]),
  );
  return new BridgeRegistry(
    {
      entities,
      states,
      areas: new Map(),
      devices: { robot: { id: "robot", name: "Robot" } },
      labels: [],
    } as unknown as HomeAssistantRegistry,
    new BridgeDataProvider({
      id: "test",
      name: "test",
      port: 0,
      filter: {
        include: [{ type: "pattern", value: vacuum }],
        exclude: [],
        includeMode: "any",
      },
      featureFlags,
    } as unknown as ConstructorParameters<typeof BridgeDataProvider>[0]),
  );
}

describe.each([
  ["bridge", LegacyEndpoint],
  ["server", ServerModeVacuumEndpoint],
] as const)("%s mode Roborock dock dependency", (_name, Factory) => {
  it("auto-maps a renamed status sensor without exporting it", async () => {
    const reg = registry();
    expect(reg.entityIds).toEqual([vacuum]);
    expect(reg.initialState(status)).toBeUndefined();
    const endpoint = await Factory.create(reg, vacuum);
    const mapping = endpoint?.vacuumEffective?.mapping;
    expect(mapping?.dockActivityEntity).toBe(status);
    expect(endpoint?.mappedEntityIds).toContain(status);
    expect(reg.entityIds).toEqual([vacuum]);
  });
});

it("auto-maps the status sensor of a vacuum with grouped entities", async () => {
  const endpoint = await LegacyEndpoint.create(
    registry({ autoComposedDevices: true }),
    vacuum,
    { entityId: vacuum, composedEntities: [{ entityId: light }] },
  );
  expect(endpoint).toBeInstanceOf(UserComposedEndpoint);
  expect(endpoint?.vacuumEffective?.mapping?.dockActivityEntity).toBe(status);
});
