// Dock activity (MHUB-23): Apple Home shows Emptying Dust Bin and Cleaning Mop
// Pad when the Operational State is 0x43 or 0x44 while the robot sits on its dock.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  EntityMappingConfig,
  HomeAssistantEntityInformation,
} from "@home-assistant-matter-hub/common";
import { Environment, VariableService } from "@matter/general";
import { Endpoint } from "@matter/main";
import { RvcOperationalState } from "@matter/main/clusters";
import { ServerNode } from "@matter/main/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BridgeDataProvider } from "../../../../../services/bridges/bridge-data-provider.js";
import { EntityStateProvider } from "../../../../../services/bridges/entity-state-provider.js";
import { HomeAssistantActions } from "../../../../../services/home-assistant/home-assistant-actions.js";
import { HomeAssistantConfig } from "../../../../../services/home-assistant/home-assistant-config.js";
import { HomeAssistantEntityBehavior } from "../../../../behaviors/home-assistant-entity-behavior.js";
import { AggregatorEndpoint } from "../../../aggregator-endpoint.js";
import { ServerModeVacuumDevice } from "../server-mode-vacuum-device.js";
import { dockActivityFromStatus } from "./vacuum-dock-activity.js";

const OperationalState = RvcOperationalState.OperationalState;
const VAC = "vacuum.robot";
const DOCK = "sensor.robot_status";

let env: Environment;
let dir: string;
let server: ServerNode | undefined;
let serial = 0;
let dockStatus: string;
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

function entity(state: string): HomeAssistantEntityInformation {
  return {
    entity_id: VAC,
    state: {
      entity_id: VAC,
      state,
      attributes: { supported_features: 0, battery_level: 50 },
      context: { id: "test" },
      last_changed: "2026-01-01T00:00:00Z",
      last_updated: new Date().toISOString(),
    },
  } as HomeAssistantEntityInformation;
}

beforeEach(() => {
  dockStatus = "charging";
  dir = mkdtempSync(join(tmpdir(), "hamh-dock-activity-"));
  env = new Environment("test", Environment.default);
  env.get(VariableService).set("storage.path", dir);
  env.set(HomeAssistantActions, { call: () => {} } as never);
  env.set(HomeAssistantConfig, { unitSystem: { temperature: "°C" } } as never);
  env.set(
    BridgeDataProvider,
    new BridgeDataProvider({
      id: "test",
      name: "test",
      port: 0,
      filter: { include: [], exclude: [], includeMode: "any" },
      basicInformation: {
        vendorId: 0xfff1,
        vendorName: "test",
        productName: "test",
        productLabel: "test",
        hardwareVersion: 1,
        softwareVersion: 1,
      },
    } as never),
  );
  env.set(EntityStateProvider, {
    getState: (id: string) => ({
      state: id === DOCK ? dockStatus : "unknown",
      attributes: {},
    }),
    getBatteryPercent: () => 50,
  } as never);
});

afterEach(async () => {
  await server?.close().catch(() => {});
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function mount(initial: string, mapped = true) {
  const mapping: EntityMappingConfig = {
    entityId: VAC,
    ...(mapped ? { dockActivityEntity: DOCK } : {}),
  };
  const base = ServerModeVacuumDevice({ entity: entity(initial), mapping })!;
  const endpoint = new Endpoint(base, { id: "vacuum" });
  server = await ServerNode.create({
    environment: env as never,
    id: `dock-${serial++}`,
    network: { port: 0 },
    commissioning: { passcode: 20202021, discriminator: 3840 },
    basicInformation: { vendorId: 0xfff1 as never, productId: 0x8000 },
  });
  const aggregator = new AggregatorEndpoint("aggregator");
  await server.add(aggregator);
  await aggregator.add(endpoint);
  await pause();
  return endpoint;
}

function rvc(endpoint: Endpoint) {
  // biome-ignore lint/suspicious/noExplicitAny: read concrete runtime cluster state
  return (endpoint.state as any).rvcOperationalState as {
    operationalState: number;
    operationalStateList: { operationalStateId: number }[];
  };
}

async function update(endpoint: Endpoint, raw: string, status: string) {
  dockStatus = status;
  await endpoint.setStateOf(HomeAssistantEntityBehavior, {
    entity: entity(raw),
  });
  await pause();
}

describe("dock status table", () => {
  it("maps the Roborock dock activities and nothing else", () => {
    expect(dockActivityFromStatus("emptying_the_bin")).toBe(
      OperationalState.EmptyingDustBin,
    );
    expect(dockActivityFromStatus("washing_the_mop")).toBe(
      OperationalState.CleaningMop,
    );
    expect(dockActivityFromStatus("back_to_dock_washing_duster")).toBe(
      OperationalState.CleaningMop,
    );
    for (const other of [
      "charging",
      "cleaning",
      "air_drying_stopping",
      "unknown",
      "unavailable",
      "",
    ]) {
      expect(dockActivityFromStatus(other)).toBeUndefined();
    }
  });
  it("uses the Matter 1.4 ids 0x43 and 0x44", () => {
    expect(OperationalState.EmptyingDustBin).toBe(0x43);
    expect(OperationalState.CleaningMop).toBe(0x44);
  });
});

describe("dock activity in the Operational State server", () => {
  it("reports EmptyingDustBin then CleaningMop then back to Charging while docked", async () => {
    const endpoint = await mount("docked");
    expect(rvc(endpoint).operationalState).toBe(OperationalState.Charging);
    await update(endpoint, "docked", "emptying_the_bin");
    expect(rvc(endpoint).operationalState).toBe(0x43);
    await update(endpoint, "docked", "washing_the_mop");
    expect(rvc(endpoint).operationalState).toBe(0x44);
    await update(endpoint, "docked", "charging");
    expect(rvc(endpoint).operationalState).toBe(OperationalState.Charging);
  });

  it("ignores a stale dock status while the robot is not docked", async () => {
    const endpoint = await mount("docked");
    await update(endpoint, "cleaning", "emptying_the_bin");
    expect(rvc(endpoint).operationalState).toBe(OperationalState.Running);
  });

  it("advertises 0x43 and 0x44 only when a dock activity sensor is mapped", async () => {
    const mapped = rvc(await mount("docked", true));
    const ids = mapped.operationalStateList.map((s) => s.operationalStateId);
    expect(ids).toEqual(expect.arrayContaining([0x43, 0x44]));
    await server?.close();
    server = undefined;
    const bare = rvc(await mount("docked", false));
    const bareIds = bare.operationalStateList.map((s) => s.operationalStateId);
    expect(bareIds).not.toContain(0x43);
    expect(bareIds).not.toContain(0x44);
  });
});
