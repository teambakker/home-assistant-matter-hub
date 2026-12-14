import { VacuumState } from "@home-assistant-matter-hub/common";
import type { Agent } from "@matter/main";
import { RvcOperationalState } from "@matter/main/clusters";
import { EntityStateProvider } from "../../../../../services/bridges/entity-state-provider.js";
import { HomeAssistantEntityBehavior } from "../../../../behaviors/home-assistant-entity-behavior.js";

type OperationalState = RvcOperationalState.OperationalState;
const { EmptyingDustBin, CleaningMop } = RvcOperationalState.OperationalState;

// What the robot is doing at its dock, by the Roborock status sensor value
// (the options list of sensor.<robot>_status, read from Home Assistant).
// Plain data so another integration only adds rows. Roborock has no tank refill
// or map saving value, so FillingWaterTank (0x45) has no source here, and
// UpdatingMaps (0x46) already comes from the readiness sensor.
const dockActivityByStatus: Readonly<Record<string, OperationalState>> = {
  emptying_the_bin: EmptyingDustBin,
  washing_the_mop: CleaningMop,
  back_to_dock_washing_duster: CleaningMop,
};

export function dockActivityFromStatus(
  status: string | undefined,
): OperationalState | undefined {
  return status === undefined ? undefined : dockActivityByStatus[status];
}

/** The dock states this setup can report, advertised only when a sensor is mapped. */
export function getVacuumDockActivityStates(agent: Agent): OperationalState[] {
  const id = agent.get(HomeAssistantEntityBehavior).state.mapping
    ?.dockActivityEntity;
  return id ? [...new Set(Object.values(dockActivityByStatus))] : [];
}

/**
 * Dock activity wins only while Home Assistant says docked: the sensor can lag
 * behind a robot that already left, and it must never hide a real cleaning,
 * paused, returning or error state.
 */
export function getVacuumDockActivity(
  entity: { state: string },
  agent: Agent,
): OperationalState | undefined {
  if (entity.state !== VacuumState.docked) return undefined;
  const id = agent.get(HomeAssistantEntityBehavior).state.mapping
    ?.dockActivityEntity;
  if (!id) return undefined;
  return dockActivityFromStatus(
    agent.env.get(EntityStateProvider).getState(id)?.state,
  );
}
